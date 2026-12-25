//! The database on the device. Every list, thread and search the UI shows is answered from here.

use std::collections::{hash_map::Entry, BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{bail, Context, Result};
use rusqlite::types::Value;
use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::models::*;
use schema::{backup_before_migrating, migrate};
use serde::Serialize;

mod accounts;
mod ahead;
mod calendars;
mod drafts;
mod marks;
mod outbox;
mod people;
pub use people::{open_link, parse_open_link};
mod reading;
mod rules;
mod schema;
mod searching;
mod settings;
mod syncing;
mod threads;
pub use threads::ThreadUndo;
mod writing;

const SCHEMA_VERSION: i64 = 41;

/// What a mark is kept by: the message's Message-ID, or its row for mail without one.
const KEY: &str = "COALESCE(m.message_id, '#' || m.id)";
/// Seconds a draft rests after its last change before its server copy is replaced, and that a discarded one waits
/// (for Undo) before its server copy goes.
const DRAFT_REST: i64 = 30;
/// Messages with the same normalised subject and a participant in common within this many seconds of each other
/// join one conversation when nothing in their headers links them.
const SUBJECT_WINDOW: i64 = 7 * 86_400;
/// Tries before queued work stops retrying and waits for the person.
const MAX_ATTEMPTS: i64 = 5;

const ROW: &str =
    "m.id, m.account_id, m.folder_id, m.thread_id, m.subject, m.from_name, m.from_addr, m.date, \
                   m.snippet, m.seen, m.flagged, m.has_attachments";

fn row(r: &Row) -> rusqlite::Result<MessageRow> {
    Ok(MessageRow {
        id: r.get(0)?,
        account_id: r.get(1)?,
        folder_id: r.get(2)?,
        thread_id: r.get(3)?,
        subject: r.get(4)?,
        from_name: r.get(5)?,
        from_addr: r.get(6)?,
        date: r.get(7)?,
        snippet: r.get(8)?,
        seen: r.get(9)?,
        flagged: r.get(10)?,
        has_attachments: r.get(11)?,
    })
}

/// Fills in each conversation of a list page from all its messages: two queries for the page, not three per row.
fn conversations(conn: &Connection, latests: Vec<MessageRow>) -> Result<Vec<ThreadRow>> {
    let keys = serde_json::to_string(
        &latests.iter().map(|m| (m.account_id, m.thread_id.as_str())).collect::<Vec<_>>(),
    )?;
    let page = "(SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?1))";
    struct Sums {
        ids: HashSet<String>,
        unread: i64,
        flagged: bool,
        participants: Vec<String>,
        snoozed_until: Option<i64>,
    }
    let mut sums: HashMap<(i64, String), Sums> = HashMap::new();
    let listed: HashSet<i64> = latests.iter().map(|m| m.id).collect();
    let mut sent: HashMap<i64, String> = HashMap::new();
    let mut messages = conn.prepare_cached(&format!(
        "SELECT m.account_id, m.thread_id, m.id, m.message_id, m.seen, m.flagged, m.from_name, m.from_addr,
                {MINE_M}, m.to_addrs
         FROM messages m JOIN accounts a ON a.id = m.account_id
         WHERE (m.account_id, m.thread_id) IN {page}
         ORDER BY m.account_id, m.thread_id, m.date, m.id"
    ))?;
    let mut rows = messages.query([&keys])?;
    while let Some(r) = rows.next()? {
        let key = (r.get::<_, i64>(0)?, r.get::<_, String>(1)?);
        let s = sums.entry(key).or_insert_with(|| Sums {
            ids: HashSet::new(),
            unread: 0,
            flagged: false,
            participants: Vec::new(),
            snoozed_until: None,
        });
        // A message in several folders (or a copy in Sent) counts once.
        let id =
            r.get::<_, Option<String>>(3)?.unwrap_or_else(|| format!("#{}", r.get::<_, i64>(2).unwrap_or(0)));
        s.ids.insert(id);
        s.unread += i64::from(!r.get::<_, bool>(4)?);
        s.flagged |= r.get::<_, bool>(5)?;
        let (name, addr, mine): (String, String, bool) = (r.get(6)?, r.get(7)?, r.get(8)?);
        if mine && listed.contains(&r.get(2)?) {
            sent.insert(r.get(2)?, r.get(9)?);
        }
        let who = if mine {
            "me".to_string()
        } else if name.is_empty() {
            addr
        } else {
            name
        };
        if s.participants.len() < 4 && !s.participants.contains(&who) {
            s.participants.push(who);
        }
    }
    let mut labels: HashMap<(i64, String), Vec<String>> = HashMap::new();
    // Only Gmail has labels; a store without any skips the query.
    let any: bool =
        conn.prepare_cached("SELECT EXISTS (SELECT 1 FROM message_labels)")?.query_row([], |r| r.get(0))?;
    let mut named = conn.prepare_cached(&format!(
        "SELECT DISTINCT m.account_id, m.thread_id, f.name FROM messages m
         JOIN message_labels l ON l.message_id = m.message_id
         JOIN folders f ON f.id = l.folder_id AND f.account_id = m.account_id
         WHERE (m.account_id, m.thread_id) IN {page} ORDER BY f.name"
    ))?;
    let mut rows = named.query([if any { keys.as_str() } else { "[]" }])?;
    while let Some(r) = rows.next()? {
        labels.entry((r.get(0)?, r.get(1)?)).or_default().push(r.get(2)?);
    }
    let mut snoozes = conn.prepare_cached(&format!(
        "SELECT account_id, thread_id, due FROM reminders WHERE kind = 'snooze' AND (account_id, thread_id) IN {page}"
    ))?;
    let mut rows = snoozes.query([&keys])?;
    while let Some(r) = rows.next()? {
        if let Some(s) = sums.get_mut(&(r.get(0)?, r.get(1)?)) {
            s.snoozed_until = Some(r.get(2)?);
        }
    }
    let mut to: HashMap<i64, Vec<String>> = HashMap::new();
    if !sent.is_empty() {
        let mut own: HashMap<i64, Vec<String>> = HashMap::new();
        let mut names = conn.prepare_cached("SELECT name FROM contacts WHERE email = ?1 AND name <> ''")?;
        for m in &latests {
            let Some(addrs) = sent.remove(&m.id) else { continue };
            if let Entry::Vacant(e) = own.entry(m.account_id) {
                e.insert(own_addresses(conn, m.account_id)?);
            }
            let mut people = Vec::new();
            for email in addrs.split(',').map(str::trim).filter(|a| !a.is_empty()) {
                if !own[&m.account_id].contains(&email.to_lowercase()) {
                    let name: Option<String> = names.query_row([email], |r| r.get(0)).optional()?;
                    people.push(name.unwrap_or_else(|| email.to_string()));
                }
            }
            to.insert(m.id, people);
        }
    }
    Ok(latests
        .into_iter()
        .map(|latest| {
            let key = (latest.account_id, latest.thread_id.clone());
            // Copied, not taken: a search can hold several mails of one conversation.
            let labels = labels.get(&key).cloned().unwrap_or_default();
            let (count, unread, flagged, participants, snoozed_until) = match sums.get(&key) {
                Some(s) => (s.ids.len() as i64, s.unread, s.flagged, s.participants.clone(), s.snoozed_until),
                None => (1, i64::from(!latest.seen), latest.flagged, Vec::new(), None),
            };
            ThreadRow {
                sent_to: to.remove(&latest.id).unwrap_or_default(),
                latest,
                count,
                unread,
                flagged,
                participants,
                snoozed_until,
                follow_up: false,
                labels,
            }
        })
        .collect())
}

fn security(r: &Row, i: usize) -> rusqlite::Result<Security> {
    let text: String = r.get(i)?;
    Security::parse(&text).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            i,
            rusqlite::types::Type::Text,
            format!("security {text:?}").into(),
        )
    })
}

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Counts a message's people for autocomplete: mail this account sent counts for its recipients (three times
/// over, in `contacts`' ranking), mail it received for the sender. Automated senders (no-reply) are left out.
fn note_people(conn: &Connection, me: &[String], m: &NewMessage) -> Result<()> {
    let mut bump = conn.prepare_cached(
        "INSERT INTO contacts (email, name, sent_count, received_count, last_seen) VALUES (lower(?1), ?2, ?3, ?4, ?5)
         ON CONFLICT (email) DO UPDATE SET
             name = CASE WHEN excluded.name != '' THEN excluded.name ELSE contacts.name END,
             sent_count = contacts.sent_count + excluded.sent_count,
             received_count = contacts.received_count + excluded.received_count,
             last_seen = MAX(contacts.last_seen, excluded.last_seen)",
    )?;
    let automated = |a: &str| {
        let a = a.to_lowercase();
        ["noreply", "no-reply", "donotreply", "do-not-reply", "mailer-daemon", "notifications@"]
            .iter()
            .any(|n| a.contains(n))
    };
    let mine = |a: &str| me.iter().any(|x| x.eq_ignore_ascii_case(a));
    if mine(&m.from_addr) {
        for addr in m.to_addrs.split(',').chain(m.cc_addrs.split(',')).map(str::trim) {
            if addr.contains('@') && !mine(addr) {
                bump.execute(params![addr, "", 1, 0, m.date])?;
            }
        }
    } else if m.from_addr.contains('@') && !automated(&m.from_addr) {
        bump.execute(params![m.from_addr, m.from_name, 0, 1, m.date])?;
    }
    Ok(())
}

/// The account's addresses, lowercase: its own first, then its aliases.
fn own_addresses(conn: &Connection, account_id: i64) -> Result<Vec<String>> {
    let own: String =
        conn.query_row("SELECT lower(email) FROM accounts WHERE id = ?1", [account_id], |r| r.get(0))?;
    let mut stmt =
        conn.prepare_cached("SELECT email FROM account_aliases WHERE account_id = ?1 ORDER BY position")?;
    let aliases = stmt.query_map([account_id], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
    Ok([vec![own], aliases].concat())
}

/// What mail apps put before the subject of a reply or a forward, in the languages seen so far.
const REPLY_PREFIXES: &[&str] =
    &["re", "fw", "fwd", "aw", "wg", "sv", "vs", "antw", "tr", "rv", "ref", "odp", "odg"];

/// A subject as conversations compare it: lowercase, without reply and forward prefixes ("Re:", "Fwd:", "AW:",
/// "Re[2]:") or leading list tags ("[team]"). None when nothing is left, so empty subjects never join up.
pub fn subject_norm(subject: &str) -> Option<String> {
    let mut s = subject.trim().to_lowercase();
    loop {
        let before = s.len();
        if s.starts_with('[') {
            if let Some(end) = s.find(']') {
                s = s[end + 1..].trim_start().to_string();
            }
        }
        if let Some(colon) = s.find(':') {
            let head = s[..colon].trim();
            let word = head.split('[').next().unwrap_or(head).trim();
            if REPLY_PREFIXES.contains(&word) {
                s = s[colon + 1..].trim_start().to_string();
            }
        }
        if s.len() == before {
            break;
        }
    }
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    (!s.is_empty()).then_some(s)
}

/// The Starred split of the inbox, as a list target: `ListTarget::Role("starred")`.
pub const STARRED: &str = "starred";

/// The Important split of the inbox.
pub const IMPORTANT: &str = "important";
/// The Other split. Not "other": that is the role of every folder without a special one.
pub const OTHER: &str = "bulk";
/// The inbox's New people: first mail from people not known yet, while the screener is on.
pub const NEW_PEOPLE: &str = "new_people";
pub const SNOOZED: &str = "snoozed";
/// The Read later shelf.
pub const LATER: &str = "later";
/// Conversations with something marked in them, in any folder.
pub const MARKED: &str = "marked";

/// The account `a` sent message `m`: its sender is the account's own address or one of its aliases.
const MINE_M: &str = "(lower(m.from_addr) = lower(a.email)
                       OR lower(m.from_addr) IN (SELECT email FROM account_aliases WHERE account_id = a.id))";
/// What the person chose for the sender of message `m` (important, other, blocked), NULL if nothing: a choice for
/// the address wins over one for its whole domain (`@domain`). Key lookups, and the domain's only when a domain
/// was chosen at all (an uncorrelated check, run once per query): an `IN` with an ORDER BY doubled the Other split's
/// time. `@…` sorts between digits and letters, so `[@, A)` holds exactly the domains. A macro so IS_OTHER can be
/// built from it with `concat!`.
macro_rules! state_m {
    () => {
        "COALESCE((SELECT s.state FROM sender_state s WHERE s.account_id = m.account_id AND s.addr = lower(m.from_addr)),
                  CASE WHEN (SELECT 1 FROM sender_state WHERE addr >= '@' AND addr < 'A' LIMIT 1) THEN
                    (SELECT s.state FROM sender_state s WHERE s.account_id = m.account_id
                       AND s.addr = substr(lower(m.from_addr), instr(m.from_addr, '@'))) END)"
    };
}
const STATE_M: &str = state_m!();
/// The message waits in New people: it came from someone unknown while the screener was on (Settings → Senders,
/// an uncorrelated check run once per query), and nobody has decided about them since. `m.screen` first: it is 0
/// for nearly all mail. Turning the screener off shows what waited in Important again.
macro_rules! screened_m {
    () => {
        concat!(
            "(m.screen AND COALESCE((SELECT value FROM settings WHERE key = 'screener'), 'false') = 'true' AND ",
            state_m!(),
            " IS NULL)"
        )
    };
}
const SCREENED_M: &str = screened_m!();
/// The message goes to Other: its sender was moved there or blocked, or (with no choice made) it is bulk mail.
const IS_OTHER: &str = concat!("COALESCE(", state_m!(), " IN ('other', 'blocked'), m.bulk)");
/// The conversation a follow-up reminder `r` watches: the one its sent message is in, once that is here.
const FOLLOW_UP_THREAD: &str = "(SELECT f.thread_id FROM messages f
                                 WHERE f.account_id = r.account_id AND f.message_id = r.message_id LIMIT 1)";
/// Its conversation is snoozed.
const IS_SNOOZED: &str = "EXISTS (SELECT 1 FROM reminders r
                                 WHERE r.account_id = m.account_id AND r.thread_id = m.thread_id AND r.kind = 'snooze')";

/// Its conversation is on the Read later shelf, and nobody has written in it since it was put there: a reply from
/// someone else takes it off, back to the inbox.
const IS_LATER: &str = "EXISTS (SELECT 1 FROM read_later l
                               WHERE l.account_id = m.account_id AND l.thread_id = m.thread_id
                                 AND NOT EXISTS (SELECT 1 FROM messages x JOIN accounts a ON a.id = x.account_id
                                                 WHERE x.account_id = l.account_id AND x.thread_id = l.thread_id
                                                   AND x.date > l.added
                                                   AND lower(x.from_addr) <> lower(a.email)
                                                   AND lower(x.from_addr) NOT IN (SELECT email FROM account_aliases
                                                                                  WHERE account_id = a.id)))";

/// The message (any copy of it) has marks. Taken from the marks, so a few marks in a big mailbox stay quick.
const IS_MARKED: &str = "m.id IN (SELECT x.id FROM marks k JOIN messages x
                                  ON x.account_id = k.account_id AND COALESCE(x.message_id, '#' || x.id) = k.message_key)";

/// SQL keeping the messages `m` that are in `target`, and the value for its parameter, numbered `n`.
fn target_filter(target: &ListTarget, n: u8) -> (String, Value) {
    let inbox = format!("m.folder_id IN (SELECT id FROM folders WHERE role = ?{n})");
    let role = match target {
        ListTarget::Folder(id) => return (format!("m.folder_id = ?{n}"), Value::Integer(*id)),
        // A Gmail label: All Mail's copies of the messages the label folder holds.
        ListTarget::Label(id) => {
            return (
                format!(
                    "m.folder_id IN (SELECT a.id FROM folders a JOIN folders l ON l.account_id = a.account_id
                                     WHERE l.id = ?{n} AND a.role = 'all')
                     AND m.message_id IN (SELECT message_id FROM message_labels WHERE folder_id = ?{n})"
                ),
                Value::Integer(*id),
            )
        }
        ListTarget::Role(role) => role.as_str(),
    };
    // Snoozed and shelved conversations stay in the inbox folder (both are Tern's alone) but out of its lists.
    let filter = match role {
        "inbox" => format!("{inbox} AND NOT {IS_SNOOZED} AND NOT {IS_LATER}"),
        STARRED => format!("m.flagged AND {inbox} AND NOT {IS_SNOOZED} AND NOT {IS_LATER}"),
        IMPORTANT => {
            format!("{inbox} AND NOT {IS_SNOOZED} AND NOT {IS_LATER} AND NOT {IS_OTHER} AND NOT {SCREENED_M}")
        }
        NEW_PEOPLE => format!("{inbox} AND NOT {IS_SNOOZED} AND NOT {IS_LATER} AND {SCREENED_M}"),
        OTHER => format!("{inbox} AND NOT {IS_SNOOZED} AND NOT {IS_LATER} AND {IS_OTHER}"),
        SNOOZED => format!("{inbox} AND {IS_SNOOZED}"),
        // Wherever the conversation is: one shelved from Archive or a search stays there, and shows here too. Not
        // its drafts (a click would open compose) or the bin and spam.
        LATER => {
            return (
                format!(
                    "{IS_LATER} AND NOT {IS_SNOOZED}
                     AND m.folder_id NOT IN (SELECT id FROM folders WHERE role IN (?{n}, 'junk', 'drafts'))"
                ),
                Value::Text("trash".into()),
            )
        }
        // Wherever the conversation went, except the bin.
        MARKED => {
            return (
                format!("{IS_MARKED} AND m.folder_id NOT IN (SELECT id FROM folders WHERE role = ?{n})"),
                Value::Text("trash".into()),
            )
        }
        _ => return (inbox, Value::Text(role.into())),
    };
    (filter, Value::Text("inbox".into()))
}

/// Read-only connections beside the writer: the list, a conversation, the companion and the counts can all read at
/// once while a sync batch writes (package 17 B).
const READERS: usize = 3;
/// `PRAGMA optimize` at most this often while Tern runs (seconds); it also runs at quit.
const OPTIMIZE_EVERY: i64 = 7 * 86_400;

pub struct Store {
    conn: Mutex<Connection>,
    /// Read-only connections for what the window reads (lists, search, a conversation), so a sync batch writing on
    /// `conn` never makes a keypress wait. WAL lets them read while the writer writes. Empty in memory, where
    /// another connection would be a different database.
    readers: Vec<Mutex<Connection>>,
    /// Where the next read starts looking for a free reader.
    next_reader: std::sync::atomic::AtomicUsize,
    /// What the writer changed since the window last asked (`take_changes`).
    touched: std::sync::Arc<Mutex<Touched>>,
}

/// The writer's changes, as SQLite's update hook reports them: the messages written, and whether anything changed
/// that moves conversations in or out of lists in ways a message row doesn't show.
#[derive(Default)]
struct Touched {
    messages: HashSet<i64>,
    everything: bool,
}

/// What changed since the last ask: the conversations to read again, or None to read the whole list again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    /// `account_id:thread_id` of each conversation with a written message.
    pub threads: Option<Vec<String>>,
}

/// Past this many messages a batch reads the whole list again: one page is cheaper than finding them all.
const MAX_PATCH: usize = 200;
/// Tables whose rows move conversations between lists or change how a row looks, outside `messages`.
const LIST_TABLES: &[&str] =
    &["reminders", "read_later", "sender_state", "message_labels", "muted", "marks", "tasks", "accounts"];

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        let conn = Connection::open(path)?;
        backup_before_migrating(&conn, path)?;
        let mut store = Self::init(conn)?;
        // Opened after migrating, so they never see an older schema.
        for _ in 0..READERS {
            let reader = Connection::open_with_flags(
                path,
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )?;
            reader.execute_batch(
                "PRAGMA busy_timeout = 5000; PRAGMA temp_store = MEMORY; PRAGMA mmap_size = 268435456;",
            )?;
            store.readers.push(Mutex::new(reader));
        }
        Ok(store)
    }

    pub fn open_in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(mut conn: Connection) -> Result<Self> {
        conn.execute_batch(
            "PRAGMA busy_timeout = 5000;
             PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA temp_store = MEMORY;
             PRAGMA mmap_size = 268435456;",
        )?;
        migrate(&conn)?;
        // Work claimed by a run that did not finish is free to go again, except a send that had started: it may
        // have gone out, so it waits for the person (claimed = 2, see `outbox_sending`).
        conn.execute("UPDATE outbox SET claimed = 0 WHERE claimed = 1", [])?;
        conn.execute(
            "UPDATE outbox SET claimed = 0, maybe_sent = 1, gave_up_at = ?1, attempts = attempts + 1,
                               last_error = 'Tern stopped while sending this, so it may have been sent'
             WHERE claimed = 2",
            [now()],
        )?;
        // Every write on the writer says which row of which table it touched; that is how sync's changes reach the
        // window as conversations rather than as "something changed".
        let touched = std::sync::Arc::new(Mutex::new(Touched::default()));
        let hooked = touched.clone();
        conn.update_hook(Some(move |action: rusqlite::hooks::Action, _db: &str, table: &str, row: i64| {
            let mut t = hooked.lock().unwrap_or_else(|e| e.into_inner());
            if t.everything {
                return;
            }
            match (table, action) {
                // A deleted row can't be read back to find its conversation.
                ("messages", rusqlite::hooks::Action::SQLITE_DELETE) => t.everything = true,
                ("messages", _) => {
                    t.messages.insert(row);
                    if t.messages.len() > MAX_PATCH {
                        t.everything = true;
                    }
                }
                (table, _) if LIST_TABLES.contains(&table) => t.everything = true,
                _ => {}
            }
        }))?;
        Ok(Self { conn: Mutex::new(conn), readers: Vec::new(), next_reader: Default::default(), touched })
    }

    /// What the writer changed since the last call, and forgets it: the conversations of the messages written, or
    /// None when a list should be read again whole (a deletion, a big batch, a change outside messages).
    pub fn take_changes(&self) -> Result<Changes> {
        let taken = std::mem::take(&mut *self.touched.lock().unwrap_or_else(|e| e.into_inner()));
        if taken.everything {
            return Ok(Changes { threads: None });
        }
        let conn = self.reader();
        let mut stmt =
            conn.prepare_cached("SELECT account_id || ':' || thread_id FROM messages WHERE id = ?1")?;
        let mut threads = BTreeSet::new();
        for id in taken.messages {
            // Gone already (moved and claimed by another row): read everything again rather than miss it.
            match stmt.query_row([id], |r| r.get::<_, String>(0)).optional()? {
                Some(t) => {
                    threads.insert(t);
                }
                None => return Ok(Changes { threads: None }),
            }
        }
        Ok(Changes { threads: Some(threads.into_iter().collect()) })
    }

    /// `PRAGMA optimize` when a week has passed since it last ran: SQLite refreshes the query planner's statistics
    /// where they went stale. Cheap, and Tern may run for weeks without a quit.
    pub fn optimize_if_due(&self, now: i64) -> Result<bool> {
        let conn = self.conn();
        let last: i64 = conn
            .query_row("SELECT value FROM settings WHERE key = 'storeOptimizedAt'", [], |r| {
                r.get::<_, String>(0)
            })
            .optional()?
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        if now - last < OPTIMIZE_EVERY {
            return Ok(false);
        }
        conn.execute_batch("PRAGMA optimize;")?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('storeOptimizedAt', ?1)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            [now.to_string()],
        )?;
        Ok(true)
    }

    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// At quit: lets SQLite refresh the statistics its query planner uses (cheap; it only looks where they went
    /// stale) and folds the write-ahead log back into the database, so it doesn't stay large between runs.
    pub fn tidy_on_exit(&self) -> Result<()> {
        let conn = self.conn();
        conn.execute_batch("PRAGMA optimize;")?;
        conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
        Ok(())
    }

    /// A connection for reads the window waits on (see `readers`): the first free one, else the next in turn.
    fn reader(&self) -> std::sync::MutexGuard<'_, Connection> {
        if self.readers.is_empty() {
            return self.conn();
        }
        let start = self.next_reader.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        for i in 0..self.readers.len() {
            match self.readers[(start + i) % self.readers.len()].try_lock() {
                Ok(guard) => return guard,
                Err(std::sync::TryLockError::Poisoned(e)) => return e.into_inner(),
                Err(std::sync::TryLockError::WouldBlock) => {}
            }
        }
        self.readers[start % self.readers.len()].lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// A Message-ID without its angle brackets, as messages store them.
fn bare_id(id: &str) -> String {
    id.trim().trim_start_matches('<').trim_end_matches('>').to_string()
}

/// Puts a draft's current version in its account's Drafts folder as a message row (uid NULL until the server copy
/// is there), so lists and its conversation show it. No Drafts folder: nothing to show it in.
fn mirror_draft(tx: &Connection, account_id: i64, draft: &Draft) -> Result<()> {
    let folder: Option<i64> = tx
        .query_row("SELECT id FROM folders WHERE account_id = ?1 AND role = 'drafts'", [account_id], |r| {
            r.get(0)
        })
        .optional()?;
    let Some(folder_id) = folder else { return Ok(()) };
    let bare = bare_id(draft.message_id.as_deref().unwrap_or_default());
    let (email, name): (String, String) =
        tx.query_row("SELECT email, display_name FROM accounts WHERE id = ?1", [account_id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?;
    // From an alias, the row shows it, as the message will.
    let alias: Option<(String, String)> = match &draft.from {
        Some(from) => tx
            .query_row(
                "SELECT spelled, name FROM account_aliases WHERE account_id = ?1 AND email = lower(?2)",
                params![account_id, from.trim()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?,
        None => None,
    };
    let (email, name) = match alias {
        Some((spelled, alias_name)) => (spelled, if alias_name.is_empty() { name } else { alias_name }),
        None => (email, name),
    };
    let (body, out_html) = draft.outgoing();
    let snippet = crate::mime::snippet(body);
    let to = draft.to.join(", ");
    let existing: Option<i64> = tx
        .query_row(
            "SELECT id FROM messages WHERE account_id = ?1 AND folder_id = ?2 AND message_id = ?3",
            params![account_id, folder_id, bare],
            |r| r.get(0),
        )
        .optional()?;
    let id = match existing {
        Some(id) => {
            tx.execute(
                "UPDATE messages SET subject = ?2, to_addrs = ?3, snippet = ?4, date = ?5, subject_norm = ?6 WHERE id = ?1",
                params![id, draft.subject, to, snippet, now(), subject_norm(&draft.subject)],
            )?;
            id
        }
        None => {
            let m = NewMessage {
                message_id: Some(bare.clone()),
                in_reply_to: draft.in_reply_to.as_deref().map(bare_id),
                references: draft.references.iter().map(|r| bare_id(r)).collect(),
                subject: draft.subject.clone(),
                from_addr: email.clone(),
                to_addrs: to.clone(),
                date: now(),
                ..Default::default()
            };
            let thread_id = thread_for(tx, account_id, folder_id, &m)?;
            tx.execute(
                "INSERT INTO messages (account_id, folder_id, uid, message_id, thread_id, subject, from_name, from_addr,
                                       to_addrs, date, snippet, seen, body_state, subject_norm)
                 VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1, 'full', ?11)",
                params![
                    account_id, folder_id, bare, thread_id, draft.subject, name, email, to, now(), snippet,
                    subject_norm(&draft.subject)
                ],
            )?;
            tx.last_insert_rowid()
        }
    };
    // The editor's HTML is Tern's own, but it can hold pasted markup: cleaned like any mail before it is shown.
    let html = out_html.map(crate::mime::sanitize_html);
    tx.execute(
        "INSERT OR REPLACE INTO bodies (message_id, text, html) VALUES (?1, ?2, ?3)",
        params![id, body, html],
    )?;
    Ok(())
}

/// Takes a draft's row out of the Drafts folder (sent or discarded).
fn unmirror_draft(conn: &Connection, id: i64) -> Result<()> {
    conn.execute(
        "DELETE FROM messages WHERE id IN (
             SELECT m.id FROM drafts d
             JOIN messages m ON m.account_id = d.account_id AND m.message_id = d.message_id
             JOIN folders f ON f.id = m.folder_id AND f.role = 'drafts'
             WHERE d.id = ?1)",
        [id],
    )?;
    Ok(())
}

/// Every queued op of the account, in order.
fn queued(conn: &Connection, account_id: i64) -> Result<Vec<OutboxOp>> {
    let mut stmt = conn.prepare_cached("SELECT payload FROM outbox WHERE account_id = ?1 ORDER BY id")?;
    let payloads =
        stmt.query_map([account_id], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    payloads.iter().map(|p| Ok(serde_json::from_str(p)?)).collect()
}

/// Whether work queued after `id` waits on a message that `op` moves.
fn waited_on(conn: &Connection, id: i64, op: &OutboxOp) -> Result<bool> {
    Ok(!waiting_on(conn, id, op)?.is_empty())
}

/// The work queued after `id` that waits on a message `op` moves, with its op and whether it is being sent now.
fn waiting_on(conn: &Connection, id: i64, op: &OutboxOp) -> Result<Vec<(i64, OutboxOp, bool)>> {
    let OutboxOp::Move { revert, .. } = op else { return Ok(Vec::new()) };
    let moved: HashSet<i64> = revert.iter().map(|r| r.0).collect();
    let mut stmt = conn.prepare_cached(
        "SELECT id, payload, claimed != 0 FROM outbox
         WHERE id > ?1 AND account_id = (SELECT account_id FROM outbox WHERE id = ?1) ORDER BY id",
    )?;
    let later = stmt
        .query_map([id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, bool>(2)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = Vec::new();
    for (later_id, payload, claimed) in later {
        let later_op = serde_json::from_str::<OutboxOp>(&payload)?;
        let waits = match &later_op {
            OutboxOp::Flags { waiting, .. }
            | OutboxOp::Move { waiting, .. }
            | OutboxOp::Delete { waiting, .. } => waiting.iter().any(|w| moved.contains(w)),
            _ => false,
        };
        if waits {
            out.push((later_id, later_op, claimed));
        }
    }
    Ok(out)
}

/// Reverts `op` (queued as `id`) and drops it with what only it needed.
fn forget_op(tx: &Connection, id: i64, op: &OutboxOp) -> Result<()> {
    revert(tx, op)?;
    // A message that never went out gets no answer to wait for.
    if let OutboxOp::Send(draft) = op {
        tx.execute(
            "DELETE FROM reminders WHERE kind = 'followup' AND message_id = ?2
             AND account_id = (SELECT account_id FROM outbox WHERE id = ?1)",
            params![id, bare_id(draft.message_id.as_deref().unwrap_or_default())],
        )?;
    }
    tx.execute("DELETE FROM outbox WHERE id = ?1", [id])?;
    Ok(())
}

/// Reverts queued work that has not reached the server and drops it. `tried`: also work that failed a try (the
/// failure was definite: an uncertain send is a problem, not waiting work). Work being sent now, or that later work
/// depends on, stays.
fn take_back(tx: &Connection, id: i64, tried: bool) -> Result<bool> {
    let payload: Option<String> = tx
        .query_row(
            "SELECT payload FROM outbox
             WHERE id = ?1 AND claimed = 0 AND gave_up_at IS NULL AND (attempts = 0 OR ?2)",
            params![id, tried],
            |r| r.get(0),
        )
        .optional()?;
    let Some(payload) = payload else { return Ok(false) };
    let op: OutboxOp = serde_json::from_str(&payload)?;
    // Later work on the same messages counts on this move happening; taking it back would strand that.
    if waited_on(tx, id, &op)? {
        return Ok(false);
    }
    // An unsent message that was a draft is a draft again, back in Drafts.
    if let OutboxOp::Send(draft) = &op {
        let account_id: i64 =
            tx.query_row("SELECT account_id FROM outbox WHERE id = ?1", [id], |r| r.get(0))?;
        let bare = bare_id(draft.message_id.as_deref().unwrap_or_default());
        let restored = tx.execute(
            "UPDATE drafts SET sent_at = NULL WHERE account_id = ?1 AND message_id = ?2 AND sent_at IS NOT NULL",
            params![account_id, bare],
        )?;
        if restored > 0 {
            mirror_draft(tx, account_id, draft)?;
        }
    }
    forget_op(tx, id, &op)?;
    Ok(true)
}

/// Puts the local store back as it was before `op`.
fn revert(conn: &Connection, op: &OutboxOp) -> Result<()> {
    match op {
        OutboxOp::Label { label_folder, add, message_ids, .. } => {
            let sql = if *add {
                "DELETE FROM message_labels WHERE folder_id = ?1 AND message_id = ?2"
            } else {
                "INSERT OR IGNORE INTO message_labels (folder_id, message_id) VALUES (?1, ?2)"
            };
            for id in message_ids {
                conn.execute(sql, params![label_folder, id])?;
            }
        }
        OutboxOp::Flags { revert, .. } => {
            for (mid, seen, flagged) in revert {
                conn.execute(
                    "UPDATE messages SET seen = ?2, flagged = ?3 WHERE id = ?1",
                    params![mid, seen, flagged],
                )?;
            }
        }
        OutboxOp::Move { revert, .. } => {
            for (mid, folder_id, uid) in revert {
                conn.execute(
                    "UPDATE messages SET folder_id = ?2, uid = ?3 WHERE id = ?1",
                    params![mid, folder_id, uid],
                )?;
            }
        }
        // The task was only ever here: it goes from the conversation's list.
        OutboxOp::Task { local, .. } => {
            conn.execute("DELETE FROM tasks WHERE id = ?1", [local])?;
        }
        OutboxOp::TaskDone { local, done, .. } => {
            conn.execute("UPDATE tasks SET done = ?2 WHERE id = ?1", params![local, !done])?;
        }
        OutboxOp::Import { import, .. } => forget_import(conn, *import)?,
        OutboxOp::Delete { .. }
        | OutboxOp::Send(_)
        | OutboxOp::Append { .. }
        | OutboxOp::Unsubscribe { .. } => {}
    }
    Ok(())
}

/// Drops an import's row and Tern's copy of its file. The file may be gone already; that is fine.
fn forget_import(conn: &Connection, import: i64) -> Result<()> {
    let path: Option<String> =
        conn.query_row("SELECT path FROM imports WHERE id = ?1", [import], |r| r.get(0)).optional()?;
    if let Some(path) = path {
        let _ = std::fs::remove_file(path);
    }
    conn.execute("DELETE FROM imports WHERE id = ?1", [import])?;
    Ok(())
}

/// The attachments listed in a row's `parts`. A row whose parts do not parse shows none rather than failing.
fn attachments_of(parts: Option<&str>) -> Vec<Attachment> {
    let parts: Vec<Part> = parts.and_then(|p| serde_json::from_str(p).ok()).unwrap_or_default();
    parts
        .into_iter()
        .filter(|p| p.attachment)
        .map(|p| Attachment { name: p.name.unwrap_or_else(|| "Untitled".into()), mime: p.mime, size: p.size })
        .collect()
}

/// A few words on what queued work does, for the problems list.
fn describe(op: &OutboxOp) -> String {
    let count = |n: usize| if n == 1 { "1 message".to_string() } else { format!("{n} messages") };
    match op {
        OutboxOp::Send(draft) => format!("Send “{}”", draft.subject),
        OutboxOp::Append { subject, folder, .. } => format!("Save “{subject}” to {folder}"),
        OutboxOp::Move { dest, uids, .. } => format!("Move {} to {dest}", count(uids.len())),
        OutboxOp::Delete { uids, message_ids, .. } => {
            format!("Delete {} permanently", count(uids.len().max(message_ids.len())))
        }
        OutboxOp::Label { label, add: true, uids, .. } => format!("Label {} {label}", count(uids.len())),
        OutboxOp::Label { label, add: false, uids, .. } => {
            format!("Remove the label {label} from {}", count(uids.len()))
        }
        OutboxOp::Unsubscribe { sender, .. } => format!("Unsubscribe from {sender}"),
        OutboxOp::Task { task, .. } => format!("Add “{}” to Todoist", task.content),
        OutboxOp::TaskDone { done: true, .. } => "Tick off a Todoist task".to_string(),
        OutboxOp::TaskDone { done: false, .. } => "Open a Todoist task again".to_string(),
        OutboxOp::Import { folder, total, .. } => format!("Import {} into {folder}", count(*total)),
        OutboxOp::Flags { flag, add, uids, .. } => {
            let verb = match (flag.as_str(), add) {
                ("\\Seen", true) => "Mark read",
                ("\\Seen", false) => "Mark unread",
                ("\\Flagged", true) => "Star",
                ("\\Flagged", false) => "Unstar",
                _ => "Change flags on",
            };
            format!("{verb} {}", count(uids.len()))
        }
    }
}

fn enqueue(conn: &Connection, account_id: i64, op: &OutboxOp, delay: i64) -> Result<i64> {
    conn.execute(
        "INSERT INTO outbox (account_id, payload, not_before) VALUES (?1, ?2, ?3)",
        params![account_id, serde_json::to_string(op)?, now() + delay],
    )?;
    Ok(conn.last_insert_rowid())
}

/// The conversation a message belongs to: the one any message it answers is in, or else the first message it
/// names, so a reply that arrives before its parent still lands with it.
fn thread_for(conn: &Connection, account_id: i64, folder_id: i64, m: &NewMessage) -> Result<String> {
    let mut related: Vec<&str> = m.references.iter().map(String::as_str).collect();
    if let Some(parent) = &m.in_reply_to {
        related.push(parent);
    }
    // A conversation the person split or joined (idea 110) keeps that shape: the message itself, else the nearest
    // message it answers, was put somewhere by hand.
    let mut moved =
        conn.prepare_cached("SELECT thread_id FROM thread_moves WHERE account_id = ?1 AND message_id = ?2")?;
    for id in m.message_id.iter().map(String::as_str).chain(related.iter().rev().copied()) {
        if let Some(thread) =
            moved.query_row(params![account_id, id], |r| r.get::<_, String>(0)).optional()?
        {
            return Ok(thread);
        }
    }
    let mut stmt = conn
        .prepare_cached("SELECT thread_id FROM messages WHERE account_id = ?1 AND message_id = ?2 LIMIT 1")?;
    for id in &related {
        if let Some(thread) = stmt.query_row(params![account_id, id], |r| r.get::<_, String>(0)).optional()? {
            return Ok(thread);
        }
    }
    if let Some(first) = related.first() {
        // Its parent has not arrived: the first message it names stands for the conversation until it does.
        return Ok(first.to_string());
    }
    // Nothing in its headers links it. A reply that came first may already have named it.
    if let Some(id) = &m.message_id {
        let named: bool = conn
            .prepare_cached(
                "SELECT EXISTS (SELECT 1 FROM messages WHERE account_id = ?1 AND thread_id = ?2)",
            )?
            .query_row(params![account_id, id], |r| r.get(0))?;
        if named {
            return Ok(id.clone());
        }
    }
    // Only a reply ("Re: …") that lost its headers is joined by subject: a new mail with a subject used before (a
    // second "Order", the next invoice, another build alert) is a new conversation. Lists and bulk senders repeat
    // one subject on purpose too: those stay apart.
    let bulk = m.list_id.is_some() || m.precedence_bulk;
    if !bulk && is_reply_subject(&m.subject) {
        if let Some(thread) = thread_by_subject(conn, account_id, m)? {
            return Ok(thread);
        }
    }
    Ok(m.message_id.clone().unwrap_or_else(|| format!("uid:{folder_id}:{}", m.uid)))
}

/// Whether a subject starts like a reply or a forward ("Re:", "AW:", "Fwd[2]:", "Odg:").
pub(crate) fn is_reply_subject(subject: &str) -> bool {
    let s = subject.trim_start();
    let Some((head, _)) = s.split_once(':') else { return false };
    let word = head.split('[').next().unwrap_or(head).trim().to_lowercase();
    REPLY_PREFIXES.contains(&word.as_str())
}

/// The conversation of a message with the same normalised subject, within SUBJECT_WINDOW, that shares someone
/// other than the account itself (its address or an alias: those are on nearly every message), nearest in time
/// first.
fn thread_by_subject(conn: &Connection, account_id: i64, m: &NewMessage) -> Result<Option<String>> {
    let Some(norm) = subject_norm(&m.subject) else { return Ok(None) };
    let me = own_addresses(conn, account_id)?;
    let people = |from: &str, to: &str| -> HashSet<String> {
        std::iter::once(from)
            .chain(to.split(','))
            .map(|a| a.trim().to_lowercase())
            .filter(|a| !a.is_empty() && !me.contains(a))
            .collect()
    };
    let ours = people(&m.from_addr, &m.to_addrs);
    if ours.is_empty() {
        return Ok(None);
    }
    let mut stmt = conn.prepare_cached(
        "SELECT thread_id, from_addr, to_addrs FROM messages
         WHERE account_id = ?1 AND subject_norm = ?2 AND date BETWEEN ?3 - ?4 AND ?3 + ?4
         ORDER BY abs(date - ?3) LIMIT 20",
    )?;
    let candidates = stmt
        .query_map(params![account_id, norm, m.date, SUBJECT_WINDOW], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(candidates.into_iter().find(|(_, from, to)| !people(from, to).is_disjoint(&ours)).map(|(t, _, _)| t))
}

#[cfg(test)]
mod tests;
