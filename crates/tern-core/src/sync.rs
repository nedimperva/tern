//! Keeps one account's folders in the store in step with its IMAP server, and sends the outbox.
//!
//! Each pass: send what the person did (outbox), then per folder drop what the server no longer has, take its flags,
//! and fetch what is new, newest first, a few hundred at a time so the inbox fills before the backlog.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use tokio::sync::Notify;

use crate::certificate::{bad_certificate, BadCertificate};
use crate::imap::{self, Idled, Imap, TlsImap};
use crate::models::{Account, AccountConfig, DraftSync, Failure, FolderState, NewMessage, OutboxOp};
use crate::secrets::{Credential, Login};
use crate::store::{now, Store};
use crate::{mime, oauth, presets, smtp};

pub type Session = TlsImap;

/// What an IMAP session can run over: TLS in the app, a scripted stream in tests.
pub trait Stream: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send> Stream for T {}

/// How often every folder is checked. The inbox does not wait for this when the server has IDLE: `watch_inbox`
/// wakes the worker the moment something changes there.
const POLL: Duration = Duration::from_secs(60);
/// How long one IDLE lasts before it is ended and started again. Servers may drop a connection that has been idle
/// for 30 minutes (RFC 2177), and middleboxes sooner.
const IDLE_REFRESH: Duration = Duration::from_secs(25 * 60);
/// How long one pass spends fetching mail that is already on the server before new mail and the outbox get
/// another look.
const BACKFILL_BUDGET: Duration = Duration::from_secs(15);
/// How often folders other than the inbox are checked. The inbox is checked every pass (and IDLE wakes it); a
/// folder someone opens is checked at once (`want_folder`).
const FOLDER_INTERVAL: Duration = Duration::from_secs(5 * 60);
/// Flags read per FETCH on a server that cannot say which changed.
const FLAG_BATCH: usize = 5_000;
/// Most messages per outbox IMAP mutation (MOVE / STORE / EXPUNGE), so bulk deletes don't hit server limits.
const OP_CHUNK: usize = 100;
/// Most messages per FETCH.
const FETCH_CHUNK: usize = 50;
/// Most bytes per FETCH, so one batch of big attachments doesn't become a single long wait.
const FETCH_BYTES: u64 = 4_000_000;
/// The slowest line we still wait for when fetching mail bodies or uploading a copy.
const MIN_BYTES_PER_SECOND: u64 = 100_000;
/// New messages per folder per pass; the rest come on later passes, newest first. Headers only, so this is cheap.
const PER_PASS: usize = 2_000;
/// Messages per header FETCH.
const HEADER_CHUNK: usize = 500;
/// Bodies are fetched ahead of time for mail this recent; older mail gets its body when it is opened.
const BODY_DAYS: i64 = 90;
/// Snippets read per round, and bytes read from each text part for one.
const SNIPPET_ROUND: i64 = 200;
const SNIPPET_BYTES: u32 = 2_048;
/// Rows looked at per round of body fetching.
const BODY_ROUND: i64 = 200;
/// Longest one IMAP command may take. Without a limit, a reply the parser never finishes leaves the worker waiting
/// forever, and with it new mail and the outbox.
const COMMAND_TIMEOUT: Duration = Duration::from_secs(60);
/// Longest one whole-message fetch may take when its size is not known first (forwarding, opening attachments).
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(10 * 60);

pub async fn connect(config: &AccountConfig, login: &Login) -> Result<Session> {
    let credential = login.credential().await?;
    let signed_in = connect_as(config, &credential).await;
    match signed_in {
        // Google can end an access token before its time; one refresh and one more try before calling it refused.
        Err(e) if imap::sign_in_refused(&e) && matches!(credential, Credential::Token(_)) => {
            login.token_refused();
            connect_as(config, &login.credential().await?).await
        }
        other => other,
    }
}

async fn connect_as(config: &AccountConfig, credential: &Credential) -> Result<Session> {
    imap::connect_with(
        &config.imap_host,
        config.imap_port,
        config.imap_security,
        &config.username,
        credential,
    )
    .await
}

/// Signs in and out, to check settings before an account is saved.
pub async fn check_login(config: &AccountConfig, credential: &Credential) -> Result<()> {
    let session = connect_as(config, credential).await?;
    session.logout().await?;
    Ok(())
}

/// Folders someone opened since they were last checked; the next pass checks them whatever their schedule.
static WANTED: std::sync::Mutex<Vec<i64>> = std::sync::Mutex::new(Vec::new());

/// Asks for `folder_id` to be checked on the next pass (the person opened it). Wake the account's worker after.
pub fn want_folder(folder_id: i64) {
    let mut wanted = WANTED.lock().unwrap_or_else(|e| e.into_inner());
    if !wanted.contains(&folder_id) {
        wanted.push(folder_id);
    }
}

/// Which folders a pass checks: the inbox always; others every FOLDER_INTERVAL, when someone opened them, or while
/// their backfill is unfinished.
#[derive(Default)]
pub struct Schedule {
    checked: HashMap<i64, Instant>,
    unfinished: HashSet<i64>,
}

impl Schedule {
    fn due(&self, folder_id: i64, name: &str) -> bool {
        let wanted = WANTED.lock().unwrap_or_else(|e| e.into_inner()).contains(&folder_id);
        name.eq_ignore_ascii_case("INBOX")
            || wanted
            || self.unfinished.contains(&folder_id)
            || self.checked.get(&folder_id).is_none_or(|t| t.elapsed() >= FOLDER_INTERVAL)
    }

    fn done(&mut self, folder_id: i64, unfinished: bool) {
        WANTED.lock().unwrap_or_else(|e| e.into_inner()).retain(|f| *f != folder_id);
        self.checked.insert(folder_id, Instant::now());
        if unfinished {
            self.unfinished.insert(folder_id);
        } else {
            self.unfinished.remove(&folder_id);
        }
    }
}

/// Where an account's sync stands, for the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SyncState {
    /// Opening a connection (first start, or after one was lost).
    Connecting,
    /// Connected and working through a pass.
    Syncing,
    /// Connected and up to date; waiting for IDLE, the next poll, or queued work.
    Idle,
    /// The server cannot be reached; trying again with backoff.
    Offline,
    /// The server is there, but its certificate was refused (expired, for another name…). Tried again as when offline;
    /// what is wrong with it comes along with the state.
    Certificate,
    /// The server refused the password, or Google no longer accepts the sign-in. Tried again only every
    /// `AUTH_RETRY` or when woken (window focus), so a wrong password does not lock the account.
    AuthFailed,
    /// Sync is paused: signed out, nothing fetched or sent until it resumes. Changes wait in the outbox.
    Paused,
}

/// How long a refused sign-in waits before the next try, unless woken sooner.
const AUTH_RETRY: Duration = Duration::from_secs(30 * 60);
/// How often the wall clock is compared with the time that passed, to notice the computer slept.
const CLOCK_TICK: Duration = Duration::from_secs(10);
/// More time than this unaccounted for between ticks means the computer was asleep: connections are likely dead
/// without knowing it, so they are dropped and opened again.
const SLEPT: Duration = Duration::from_secs(30);

/// Runs for as long as the app does. `wake` cuts a wait short (new work in the outbox, the window got focus);
/// `on_change` is called whenever the store changed, `on_state` whenever the account's `SyncState` changes.
pub async fn run_account(
    store: Arc<Store>,
    account: Account,
    login: Login,
    wake: Arc<Notify>,
    mut paused: tokio::sync::watch::Receiver<bool>,
    on_change: Arc<dyn Fn() + Send + Sync>,
    on_state: Arc<dyn Fn(SyncState, Option<BadCertificate>) + Send + Sync>,
) {
    let mut resumed = watch_clock();
    let watcher = tokio::spawn(watch_inbox(
        account.clone(),
        login.clone(),
        wake.clone(),
        resumed.clone(),
        paused.clone(),
    ));
    let mut session: Option<Session> = None;
    let mut schedule = Schedule::default();
    let mut failures: u32 = 0;
    let mut last: Option<(SyncState, Option<BadCertificate>)> = None;
    let mut report = |state: SyncState, bad: Option<BadCertificate>| {
        let now = Some((state, bad));
        if last != now {
            log::debug!("account {}: {state:?}", account.id);
            last = now;
            on_state(state, last.as_ref().and_then(|(_, bad)| bad.clone()));
        }
    };
    loop {
        // The account was removed (its waker fires once more so this is seen): the worker and its watch end.
        if matches!(store.account(account.id), Ok(None)) {
            log::info!("an account was removed; its sync stops");
            watcher.abort();
            if let Some(s) = session.take() {
                let _ = within(s.logout()).await;
            }
            return;
        }
        if *paused.borrow_and_update() {
            if let Some(s) = session.take() {
                let _ = within(s.logout()).await;
            }
            report(SyncState::Paused, None);
            // Paused means paused: neither a wake nor the network coming back starts a pass, only resuming.
            if paused.wait_for(|p| !*p).await.is_err() {
                watcher.abort();
                return;
            }
            failures = 0;
            continue;
        }
        if resumed.has_changed().unwrap_or(false) {
            resumed.mark_unchanged();
            log::info!("account {}: woke from sleep or the network came back; reconnecting", account.id);
            session = None;
            failures = 0;
        }
        let mut connected = session.is_some();
        // While offline or refused, a retry says nothing until it gets through, so the label does not flicker.
        let quiet = failures > 0;
        let result = async {
            if session.is_none() {
                if !quiet {
                    report(SyncState::Connecting, None);
                }
                session = Some(open(&store, &account, &login, &*on_change).await?);
                connected = true;
            }
            report(SyncState::Syncing, None);
            // The name on sent mail can change in settings while this runs: each pass reads it again.
            let current = store.account(account.id)?.unwrap_or_else(|| account.clone());
            pass(&store, &current, &login, &mut session, &mut schedule, &*on_change).await
        }
        .await;
        let wait = match result {
            Ok(more) => {
                failures = 0;
                // Still syncing while a backfill has more to fetch, so the window keeps showing its progress.
                report(if more { SyncState::Syncing } else { SyncState::Idle }, None);
                match store.next_due(account.id) {
                    _ if more => Duration::ZERO,
                    Ok(Some(due)) => Duration::from_secs((due - now()).max(0) as u64).min(POLL),
                    _ => POLL,
                }
            }
            Err(e) => {
                log::warn!("account {}: {e:#}", account.id);
                session = None;
                failures += 1;
                if imap::sign_in_refused(&e) || oauth::is_revoked(&e) {
                    report(SyncState::AuthFailed, None);
                    AUTH_RETRY
                } else if let Some(bad) = bad_certificate(&e) {
                    report(SyncState::Certificate, Some(bad.clone()));
                    backoff(failures)
                } else {
                    // A server that answered and then refused one command is not offline; the pass is tried
                    // again on a fresh connection all the same.
                    let reachable = connected && !connection_broke(&e);
                    report(if reachable { SyncState::Idle } else { SyncState::Offline }, None);
                    backoff(failures)
                }
            }
        };
        tokio::select! {
            _ = wake.notified() => {}
            _ = tokio::time::sleep(wait) => {}
            _ = resumed.changed() => {}
            _ = paused.changed() => {}
        }
    }
}

/// Bumped when the system says the network is back (see `network_back`).
static NETWORK: std::sync::LazyLock<tokio::sync::watch::Sender<u64>> =
    std::sync::LazyLock::new(|| tokio::sync::watch::channel(0).0);

/// The network came back (the window's `online` event). Connections opened before are likely dead without either
/// side knowing, and a worker waiting out its backoff should not wait a minute more: every account reconnects now,
/// as after sleep.
pub fn network_back() {
    NETWORK.send_modify(|n| *n += 1);
}

/// Counts the times connections should start over: the computer woke from sleep, noticed as wall-clock time that
/// passed while the process did not run (the same everywhere, without each system's power events), or the
/// network came back.
fn watch_clock() -> tokio::sync::watch::Receiver<u64> {
    let (tx, rx) = tokio::sync::watch::channel(0);
    let mut network = NETWORK.subscribe();
    tokio::spawn(async move {
        let mut before = std::time::SystemTime::now();
        while !tx.is_closed() {
            tokio::select! {
                _ = tokio::time::sleep(CLOCK_TICK) => {
                    let after = std::time::SystemTime::now();
                    if after.duration_since(before).unwrap_or_default() > CLOCK_TICK + SLEPT {
                        tx.send_modify(|n| *n += 1);
                    }
                    before = after;
                }
                // The sender is a static, so this never ends in an error.
                _ = network.changed() => tx.send_modify(|n| *n += 1),
            }
        }
    });
    rx
}

/// Keeps a second connection in IDLE on the inbox and wakes the sync worker as soon as the server reports a change
/// there. It only ever selects the inbox and idles, so it never competes with the worker's commands. Without IDLE
/// on the server it stops, and the worker's poll is what finds new mail.
async fn watch_inbox(
    account: Account,
    login: Login,
    wake: Arc<Notify>,
    mut resumed: tokio::sync::watch::Receiver<u64>,
    mut paused: tokio::sync::watch::Receiver<bool>,
) {
    let id = account.id;
    let mut failures: u32 = 0;
    loop {
        if paused.wait_for(|p| !*p).await.is_err() {
            return;
        }
        let mut s = match within(connect(&account.config, &login)).await {
            Ok(s) => s,
            Err(e) => {
                failures += 1;
                log::warn!("account {id}: inbox watch could not connect: {e:#}");
                let wait = if imap::sign_in_refused(&e) || oauth::is_revoked(&e) {
                    AUTH_RETRY
                } else {
                    backoff(failures)
                };
                tokio::select! {
                    _ = tokio::time::sleep(wait) => {}
                    _ = resumed.changed() => {}
                }
                continue;
            }
        };
        if !s.has("IDLE") {
            log::info!(
                "account {id}: the server has no IDLE; new mail is found by polling every {}s",
                POLL.as_secs()
            );
            let _ = s.logout().await;
            return;
        }
        let started = Instant::now();
        let pause = tokio::select! {
            stopped = keep_idling(&mut s, &wake) => {
                if let Err(e) = stopped {
                    failures = if started.elapsed() >= Duration::from_secs(30) { 1 } else { failures + 1 };
                    log::warn!("account {id}: inbox watch stopped: {e:#}");
                    tokio::time::sleep(backoff(failures)).await;
                }
                false
            }
            // After sleep the connection is most likely dead without either side knowing; start a new one.
            _ = resumed.changed() => {
                failures = 0;
                false
            }
            // The guard `wait_for` returns is not Send; drop it inside.
            _ = async { paused.wait_for(|p| *p).await.map(|_| ()) } => true,
        };
        if pause {
            // Mid-IDLE the server ignores LOGOUT until DONE; dropping the connection is enough.
            drop(s);
        }
    }
}

async fn keep_idling(s: &mut Session, wake: &Notify) -> Result<()> {
    within(s.select("INBOX")).await?;
    loop {
        // idle() keeps its own deadline; the outer limit only catches a server that never answers DONE.
        if within_for(IDLE_REFRESH + COMMAND_TIMEOUT, s.idle(IDLE_REFRESH)).await? == Idled::Changed {
            wake.notify_one();
        }
    }
}

/// Wait before trying again after `failures` failures in a row: about 1 s, 2 s, 4 s, … up to a minute, each
/// between half and all of that at random so many clients do not come back in step after an outage.
fn backoff(failures: u32) -> Duration {
    let cap = Duration::from_secs(1u64 << failures.saturating_sub(1).min(6)).min(Duration::from_secs(60));
    cap / 2 + cap.mul_f64(fastrand::f64() / 2.0)
}

/// Whether queued work is due, so a long pass stops to send it rather than finishing the backfill first.
fn outbox_due(store: &Store, account_id: i64) -> Result<bool> {
    Ok(store.next_due(account_id)?.is_some_and(|due| due <= now()))
}

async fn pass(
    store: &Store,
    account: &Account,
    login: &Login,
    session: &mut Option<Session>,
    schedule: &mut Schedule,
    on_change: &(dyn Fn() + Send + Sync),
) -> Result<bool> {
    if session.is_none() {
        *session = Some(open(store, account, login, on_change).await?);
    }
    let s = session.as_mut().expect("connected above");

    if drain_outbox(s, store, account, login).await? {
        // A move into a Gmail label leaves its row in the label folder, which keeps none: All Mail has the message.
        if store.is_gmail(account.id)? {
            store.retire_label_rows(account.id)?;
        }
        on_change();
    }
    if sync_drafts(s, store, account).await? {
        on_change();
    }
    // Messages someone opened before their body came: those first, whatever folder they are in.
    for (folder_id, name) in store.folders_with_wanted_bodies(account.id)? {
        // A folder the server refuses (gone, or not selectable) cannot give the bodies, and must not stop the pass.
        if let Err(e) = within(s.select(&name)).await.with_context(|| format!("Could not open {name}")) {
            if connection_broke(&e) {
                return Err(e);
            }
            log::warn!("account {}: {e:#}", account.id);
            store.unwant_bodies(folder_id, None)?;
            continue;
        }
        let opened_only = i64::MAX;
        fetch_bodies(
            s,
            store,
            account.id,
            (folder_id, &name),
            opened_only,
            Instant::now() + BACKFILL_BUDGET,
            on_change,
        )
        .await?;
    }
    // Every folder gets its new mail looked for, but old mail only comes down until the deadline; the next pass
    // starts at once and carries on, after the outbox and inbox have had their turn.
    let deadline = Instant::now() + BACKFILL_BUDGET;
    let mut more = false;
    let mut refused = false;
    for (folder_id, name) in store.folders_to_sync(account.id)? {
        if !schedule.due(folder_id, &name) {
            continue;
        }
        if outbox_due(store, account.id)? && drain_outbox(s, store, account, login).await? {
            on_change();
        }
        let (changed, unfinished) =
            match sync_folder(s, store, account.id, folder_id, &name, deadline, on_change).await {
                Ok(done) => done,
                Err(e) if connection_broke(&e) => return Err(e),
                // The server refused this folder (most often: deleted elsewhere). The others still get checked,
                // and the folder list is read again after them.
                Err(e) => {
                    log::warn!("account {}: {e:#}", account.id);
                    refused = true;
                    (false, false)
                }
            };
        schedule.done(folder_id, unfinished);
        // A message archived here moved into All Mail, which also had it; once sent, that copy goes.
        if store.drop_moved_duplicates(folder_id)? > 0 {
            on_change();
        }
        if changed {
            on_change();
        }
        more |= unfinished;
    }
    for (folder_id, name) in store.label_folders(account.id)? {
        // A label change still queued would vanish from the screen until it is sent.
        if !schedule.due(folder_id, &name) || store.label_pending(account.id, folder_id)? {
            continue;
        }
        match sync_label(s, store, folder_id, &name).await {
            Ok(changed) => {
                schedule.done(folder_id, false);
                if changed {
                    on_change();
                }
            }
            Err(e) if connection_broke(&e) => return Err(e),
            Err(e) => {
                log::warn!("account {}: {e:#}", account.id);
                refused = true;
            }
        }
    }
    if refused {
        discover_folders(s, store, account.id).await?;
        on_change();
    }
    Ok(more)
}

/// Signs in, turns on QRESYNC, and brings the folder list up to date.
async fn open(
    store: &Store,
    account: &Account,
    login: &Login,
    on_change: &(dyn Fn() + Send + Sync),
) -> Result<Session> {
    let mut fresh = tokio::time::timeout(COMMAND_TIMEOUT, connect(&account.config, login))
        .await
        .with_context(|| format!("No answer from {}", account.config.imap_host))??;
    // Folders then report their changes as part of SELECT (sync_folder).
    within(fresh.enable_qresync()).await?;
    // Without QRESYNC, CONDSTORE still lets a check read only the flags that changed.
    within(fresh.enable_condstore()).await?;
    discover_folders(&mut fresh, store, account.id).await?;
    on_change();
    Ok(fresh)
}

/// Brings the stored folder list in line with the server's: new folders are added, deleted or renamed ones go.
async fn discover_folders<S: Stream>(s: &mut Imap<S>, store: &Store, account_id: i64) -> Result<()> {
    let folders = within(s.folders()).await.context("Could not list folders")?;
    let selectable: Vec<_> = folders
        .iter()
        .filter(|f| !f.attributes.iter().any(|a| a == "noselect" || a == "nonexistent"))
        .collect();
    // A role the server marks (SPECIAL-USE) belongs to that folder alone. Without this, a leftover "Sent Messages"
    // next to the server's \Sent "Sent Items" could get the sent copies.
    let marked: HashSet<&str> =
        selectable.iter().flat_map(|f| f.attributes.iter()).filter_map(|a| special_use(a)).collect();
    let gmail = store.is_gmail(account_id)?;
    for folder in &selectable {
        let mut role = role(&folder.name, &folder.attributes);
        if marked.contains(role) && !folder.attributes.iter().any(|a| special_use(a) == Some(role)) {
            role = "other";
        }
        if gmail {
            role = gmail_role(&folder.name, &folder.attributes, role);
        }
        store.upsert_folder(account_id, &folder.name, role)?;
    }
    if gmail {
        let gone = store.retire_label_rows(account_id)?;
        if gone > 0 {
            log::info!(
                "account {account_id}: dropped {gone} copies kept in Gmail label folders; All Mail holds them"
            );
        }
    }
    // An empty answer (or one without the inbox) is more likely a server hiccup than every folder gone.
    if selectable.iter().any(|f| f.name.eq_ignore_ascii_case("INBOX")) {
        let listed = selectable.iter().map(|f| f.name.clone()).collect();
        for name in store.forget_folders(account_id, &listed)? {
            log::info!("{name} is no longer on the server; removed it here");
        }
    }
    Ok(())
}

/// On Gmail, every folder that isn't a special one is a label, read for its members only (All Mail holds the
/// messages). Gmail's own Important and Starred are not synced: stars are `\Flagged`, and Important is Gmail's guess.
fn gmail_role(name: &str, attrs: &[String], role: &'static str) -> &'static str {
    if role != "other" {
        role
    } else if attrs.iter().any(|a| a == "important" || a == "flagged") || name.starts_with("[Gmail]/") {
        "hidden"
    } else {
        "label"
    }
}

/// The role a SPECIAL-USE attribute stands for.
fn special_use(attr: &str) -> Option<&'static str> {
    Some(match attr {
        "all" => "all",
        "sent" => "sent",
        "drafts" => "drafts",
        "junk" => "junk",
        "trash" => "trash",
        "archive" => "archive",
        _ => return None,
    })
}

/// The folder's role from its SPECIAL-USE attribute (RFC 6154), or else from its name.
fn role(name: &str, attrs: &[String]) -> &'static str {
    let has = |k: &str| attrs.iter().any(|a| a == k);
    let lower = name.to_lowercase();
    let named = |options: &[&str]| options.iter().any(|o| lower == *o || lower.ends_with(&format!("/{o}")));
    if lower == "inbox" {
        "inbox"
    } else if has("all") || named(&["all mail"]) {
        "all"
    } else if has("sent") || named(&["sent", "sent mail", "sent items", "sent messages"]) {
        "sent"
    } else if has("drafts") || named(&["drafts"]) {
        "drafts"
    } else if has("junk") || named(&["junk", "spam", "junk email", "junk e-mail"]) {
        "junk"
    } else if has("trash") || named(&["trash", "bin", "deleted items", "deleted messages"]) {
        "trash"
    } else if has("archive") || named(&["archive", "archives"]) {
        "archive"
    } else {
        "other"
    }
}

/// (uid, seen, flagged) as the server has it.
type FlagUpdate = (u32, bool, bool);

/// Returns (the store changed, mail is left to fetch on a later pass).
async fn sync_folder<S: Stream>(
    s: &mut Imap<S>,
    store: &Store,
    account_id: i64,
    folder_id: i64,
    name: &str,
    deadline: Instant,
    on_change: &(dyn Fn() + Send + Sync),
) -> Result<(bool, bool)> {
    let known = store.folder_state(folder_id)?;
    // With QRESYNC and a folder synced before, the server says what changed since then as part of the SELECT.
    let since = match (s.qresync(), known.uid_validity, known.highest_modseq) {
        (true, Some(validity), Some(modseq)) if modseq > 0 => Some((validity, modseq as u64)),
        _ => None,
    };
    let (mailbox, delta) = match since {
        Some((validity, modseq)) => {
            let r = within(s.select_since(name, validity, modseq))
                .await
                .with_context(|| format!("Could not open {name}"))?;
            (r.selected, Some((r.vanished, r.changed)))
        }
        None => (within(s.select(name)).await.with_context(|| format!("Could not open {name}"))?, None),
    };
    store.set_server_count(folder_id, mailbox.exists)?;
    let mut changed = false;

    let renumbered = known.uid_validity.is_some() && known.uid_validity != mailbox.uid_validity;
    if renumbered {
        store.reset_folder(folder_id)?;
        changed = true;
    }
    let local = store.local_uids(folder_id)?;
    let pending = store.pending_uids(account_id, name)?;
    let keep = |uid: &u32| local.contains(uid) && !pending.contains(uid);

    let (gone, flag_updates, server): (Vec<u32>, Vec<FlagUpdate>, HashSet<u32>) = match delta {
        // A change report is only good for the numbering it was made against.
        Some((vanished, changes)) if !renumbered => {
            let gone: Vec<u32> = vanished.into_iter().filter(|u| keep(u)).collect();
            let updates: Vec<_> =
                changes.iter().filter(|f| keep(&f.uid)).map(|f| (f.uid, f.seen, f.flagged)).collect();
            // New mail moves UIDNEXT. Only then is a UID SEARCH worth its round trip; known.uid_next is None
            // while an earlier pass left new mail unfetched.
            let look_for_new = known.uid_next.is_none() || known.uid_next != mailbox.uid_next;
            let server =
                if look_for_new && mailbox.exists > 0 { within(s.uids()).await? } else { HashSet::new() };
            log::debug!(
                "{name}: QRESYNC, {} gone, {} flag changes, new mail check: {look_for_new}",
                gone.len(),
                updates.len()
            );
            (gone, updates, server)
        }
        // Without QRESYNC (or the first time): every UID, to find new and deleted mail, and the flags: only those
        // that changed where CONDSTORE can say so, otherwise all of them, a batch at a time.
        _ => {
            let server: HashSet<u32> =
                if mailbox.exists == 0 { HashSet::new() } else { within(s.uids()).await? };
            let gone: Vec<u32> = local.iter().filter(|u| !server.contains(u) && keep(u)).copied().collect();
            let changed_since = match (known.highest_modseq, s.enable_condstore().await?) {
                (Some(modseq), true) if modseq > 0 && !renumbered && known.uid_validity.is_some() => {
                    Some(modseq as u64)
                }
                _ => None,
            };
            let mut fetches = Vec::new();
            if !local.is_empty() && mailbox.exists > 0 {
                let context = || format!("Could not read flags in {name}");
                match changed_since {
                    Some(modseq) => {
                        fetches = within(s.flags_changed_since("1:*", modseq)).await.with_context(context)?;
                    }
                    None => {
                        let mut all: Vec<u32> = server.iter().copied().collect();
                        all.sort_unstable();
                        for batch in all.chunks(FLAG_BATCH) {
                            let range = format!("{}:{}", batch[0], batch[batch.len() - 1]);
                            fetches.extend(within(s.flags(&range)).await.with_context(context)?);
                        }
                    }
                }
            }
            log::debug!(
                "{name}: {} flags read{}",
                fetches.len(),
                if changed_since.is_some() { " (CONDSTORE, changed only)" } else { "" }
            );
            let updates =
                fetches.iter().filter(|f| keep(&f.uid)).map(|f| (f.uid, f.seen, f.flagged)).collect();
            (gone, updates, server)
        }
    };
    if !gone.is_empty() {
        store.remove_uids(folder_id, &gone)?;
        changed = true;
    }
    if store.update_flags(folder_id, &flag_updates)? > 0 {
        changed = true;
    }

    let unknown: Vec<u32> = server.iter().filter(|u| !local.contains(u)).copied().collect();
    let mut new: Vec<u32> = unknown.iter().filter(|u| !pending.contains(u)).copied().collect();
    new.sort_unstable_by(|a, b| b.cmp(a));
    let mut more = new.len() > PER_PASS;
    // Uids held back for queued work (a move still to go out, or stale uids after a renumbering) are looked at
    // again on the next pass, so one that turns out to be new mail is not skipped for good.
    let mut all_new_fetched = !more && new.len() == unknown.len();
    new.truncate(PER_PASS);
    // Headers first: a few hundred bytes a message, so the list fills in a round trip or two. Bodies follow.
    for chunk in new.chunks(HEADER_CHUNK) {
        let set = uid_set(chunk);
        let fetched =
            within(s.headers(&set)).await.with_context(|| format!("Could not fetch headers in {name}"))?;
        // io-imap drops a response it cannot parse without an error; say so, or the message silently never shows.
        if fetched.len() < chunk.len() {
            all_new_fetched = false;
            log::warn!(
                "{name}: the server's answer for {} of {} messages could not be read",
                chunk.len() - fetched.len(),
                chunk.len()
            );
        }
        let batch: Vec<NewMessage> = fetched
            .iter()
            .filter_map(|f| {
                let mut m = mime::parse_headers(
                    f.uid,
                    f.header.as_deref()?,
                    f.seen,
                    f.flagged,
                    f.size,
                    f.structure.clone(),
                )?;
                m.date = mime::sort_date(m.date, f.received, now());
                Some(m)
            })
            .collect();
        let new = store.insert_messages(account_id, folder_id, &batch)?;
        // New replies in muted conversations go straight to the archive.
        store.archive_muted(folder_id)?;
        // So does mail from blocked senders, read.
        store.archive_blocked(folder_id)?;
        // Then the person's own rules, on what is still in the inbox.
        store.run_rules(account_id, folder_id, &new)?;
        on_change();
    }
    // Phase B: a snippet for headers-only rows from the start of their text part, so the list reads well before
    // the bodies come (and mail older than BODY_DAYS, which gets its body only when opened, has one at all).
    if fetch_snippets(s, store, account_id, (folder_id, name), deadline, on_change).await? {
        more = true;
    }
    if fetch_bodies(s, store, account_id, (folder_id, name), now() - BODY_DAYS * 86_400, deadline, on_change)
        .await?
    {
        more = true;
    }

    let state = FolderState {
        uid_validity: mailbox.uid_validity,
        // Kept back while new mail is still to fetch, so the next pass searches for it again.
        uid_next: if all_new_fetched { mailbox.uid_next } else { None },
        highest_modseq: mailbox.highest_modseq.map(|m| m as i64),
    };
    store.set_folder_state(folder_id, &state)?;
    Ok((changed, more))
}

/// A Gmail label folder: which messages carry the label, by Message-ID, read again only when the folder changed.
/// Returns whether it did.
async fn sync_label<S: Stream>(s: &mut Imap<S>, store: &Store, folder_id: i64, name: &str) -> Result<bool> {
    let known = store.folder_state(folder_id)?;
    let mailbox = within(s.select(name)).await.with_context(|| format!("Could not open {name}"))?;
    let same = known.uid_validity.is_some()
        && known.uid_validity == mailbox.uid_validity
        && known.uid_next == mailbox.uid_next
        && known.highest_modseq.is_some()
        && known.highest_modseq == mailbox.highest_modseq.map(|m| m as i64);
    if same {
        return Ok(false);
    }
    let members: Vec<String> = if mailbox.exists == 0 {
        Vec::new()
    } else {
        within(s.message_ids("1:*"))
            .await
            .with_context(|| format!("Could not read {name}"))?
            .into_iter()
            .map(|(_, id)| id)
            .collect()
    };
    store.set_label_members(folder_id, &members)?;
    store.set_server_count(folder_id, mailbox.exists)?;
    let state = FolderState {
        uid_validity: mailbox.uid_validity,
        uid_next: mailbox.uid_next,
        highest_modseq: mailbox.highest_modseq.map(|m| m as i64),
    };
    store.set_folder_state(folder_id, &state)?;
    Ok(true)
}

/// Reads snippets for headers-only rows from the first bytes of their text part, newest first, until `deadline`,
/// queued work, or an opened message without a body needs the connection. Returns true when some are left.
async fn fetch_snippets<S: Stream>(
    s: &mut Imap<S>,
    store: &Store,
    account_id: i64,
    (folder_id, name): (i64, &str),
    deadline: Instant,
    on_change: &(dyn Fn() + Send + Sync),
) -> Result<bool> {
    loop {
        let needed = store.snippets_needed(folder_id, SNIPPET_ROUND)?;
        if needed.is_empty() {
            return Ok(false);
        }
        if Instant::now() >= deadline
            || outbox_due(store, account_id)?
            || !store.folders_with_wanted_bodies(account_id)?.is_empty()
        {
            return Ok(true);
        }
        // One FETCH per section number: most messages share "1" or "1.1".
        let mut by_section: HashMap<&str, Vec<u32>> = HashMap::new();
        for (uid, part) in &needed {
            by_section.entry(part.section.as_str()).or_default().push(*uid);
        }
        let parts: HashMap<u32, &crate::models::Part> = needed.iter().map(|(uid, p)| (*uid, p)).collect();
        let mut snippets: HashMap<u32, String> =
            needed.iter().map(|(uid, _)| (*uid, String::new())).collect();
        for (section, uids) in by_section {
            let fetched = match within(s.part_start(&uid_set(&uids), section, SNIPPET_BYTES))
                .await
                .with_context(|| format!("Could not read snippets in {name}"))
            {
                Ok(fetched) => fetched,
                Err(e) if connection_broke(&e) => return Err(e),
                // Refused: these keep an empty snippet rather than fail the folder (and its bodies) every pass.
                Err(e) => {
                    log::warn!("{e:#}");
                    continue;
                }
            };
            for f in fetched {
                if let (Some(bytes), Some(part)) = (f.part.as_deref(), parts.get(&f.uid)) {
                    snippets.insert(f.uid, mime::part_snippet(part, bytes));
                }
            }
        }
        // Rows the server sent nothing for get an empty snippet, so they are not asked for again and again.
        store.set_snippets(folder_id, &snippets.into_iter().collect::<Vec<_>>())?;
        on_change();
    }
}

/// Fills in bodies for rows that have only headers: opened ones first, then the newest received since `since`,
/// until `deadline` or until queued work is due. Returns true when some are left for a later pass.
async fn fetch_bodies<S: Stream>(
    s: &mut Imap<S>,
    store: &Store,
    account_id: i64,
    (folder_id, name): (i64, &str),
    since: i64,
    deadline: Instant,
    on_change: &(dyn Fn() + Send + Sync),
) -> Result<bool> {
    // Asked for in this call and not given: not asked for again until a later pass, so the mail after them
    // still comes.
    let mut missing: HashSet<u32> = HashSet::new();
    loop {
        let needed: Vec<(u32, Option<u32>)> = store
            .bodies_needed(folder_id, since, BODY_ROUND + missing.len() as i64)?
            .into_iter()
            .filter(|(uid, _)| !missing.contains(uid))
            .collect();
        if needed.is_empty() {
            return Ok(false);
        }
        let uids: Vec<u32> = needed.iter().map(|(uid, _)| *uid).collect();
        let sizes: HashMap<u32, u32> =
            needed.iter().filter_map(|(uid, size)| Some((*uid, (*size)?))).collect();
        for chunk in by_size(&uids, &sizes) {
            // Out of time, or something the person did is waiting: leave the rest for later. Prefetch also stops
            // for a message someone opened that has no body yet.
            let prefetching = since != i64::MAX;
            if Instant::now() >= deadline
                || outbox_due(store, account_id)?
                || (prefetching && !store.folders_with_wanted_bodies(account_id)?.is_empty())
            {
                return Ok(true);
            }
            let set = uid_set(chunk);
            let bytes: u64 = chunk.iter().map(|u| sizes.get(u).copied().unwrap_or(0) as u64).sum();
            log::debug!("fetching {name} bodies {set} ({} kB)", bytes / 1000);
            // Big mail takes longer to come down, so the limit grows with the batch.
            let limit = COMMAND_TIMEOUT + Duration::from_secs(bytes / MIN_BYTES_PER_SECOND);
            let fetched = match within_for(limit, s.bodies(&set))
                .await
                .with_context(|| format!("Could not fetch {name} bodies {set}"))
            {
                Ok(fetched) => fetched,
                Err(e) if connection_broke(&e) => return Err(e),
                // The server refused the batch, likely over one message in it: ask for each on its own, so the
                // rest still come down and only the one it will not give is left out.
                Err(e) if chunk.len() > 1 => {
                    log::warn!("{e:#}; asking one by one");
                    let mut fetched = Vec::new();
                    for uid in chunk {
                        match within_for(limit, s.bodies(&uid.to_string())).await {
                            Ok(one) => fetched.extend(one),
                            Err(e) if connection_broke(&e) => return Err(e),
                            Err(e) => log::warn!("{name}: the server would not give message {uid}: {e:#}"),
                        }
                    }
                    fetched
                }
                Err(e) => {
                    log::warn!("{e:#}");
                    Vec::new()
                }
            };
            // Only bodies asked for count. The answer also carries any FETCH the server sends on its own (a flag
            // changed elsewhere, for any message in the folder): taken as a body, that stored an empty one for
            // good, and the message showed its subject and nothing else.
            let fetched: Vec<_> =
                fetched.into_iter().filter(|f| f.body.is_some() && chunk.contains(&f.uid)).collect();
            let came: HashSet<u32> = fetched.iter().map(|f| f.uid).collect();
            let lost: Vec<u32> = chunk.iter().copied().filter(|u| !came.contains(u)).collect();
            if !lost.is_empty() {
                log::warn!(
                    "{name}: no body came back for {} of {} messages ({})",
                    lost.len(),
                    chunk.len(),
                    uid_set(&lost)
                );
                store.unwant_bodies(folder_id, Some(&lost))?;
                missing.extend(lost);
            }
            // A body that does not parse is stored empty rather than fetched again and again.
            let batch: Vec<NewMessage> = fetched
                .iter()
                .map(|f| {
                    f.body
                        .as_deref()
                        .and_then(|raw| mime::parse(f.uid, raw, f.seen, f.flagged))
                        .unwrap_or_else(|| NewMessage { uid: f.uid, ..Default::default() })
                })
                .collect();
            store.fill_bodies(folder_id, &batch)?;
            on_change();
        }
    }
}

/// Sends everything due. Returns true when there was anything.
///
/// Work the server refuses is recorded and the rest goes on, and so does the pass: one bad message must not hold
/// up new mail. Only a connection that broke ends the pass, so it can reconnect; what was claimed and not tried
/// goes back in the queue.
async fn drain_outbox<S: Stream>(
    s: &mut Imap<S>,
    store: &Store,
    account: &Account,
    login: &Login,
) -> Result<bool> {
    let due = store.claim_due(account.id)?;
    let any = !due.is_empty();
    let result = async {
        for (id, _) in due {
            let Some(op) = store.outbox_op(id)? else { continue };
            if matches!(op, OutboxOp::Send(_)) {
                store.outbox_sending(id)?;
            }
            let sent = match run_op(s, store, account, login, &op).await {
                Ok(sent) => sent,
                Err(e) => {
                    let failure = failure(&e);
                    store.outbox_failed(id, &format!("{e:#}"), failure)?;
                    // The outbox id is enough to find it; CodeQL counts an account value in a log line as sensitive.
                    log::warn!("queued work {id} failed ({failure:?}): {e:#}");
                    // A Send uses its own SMTP connection; only an IMAP failure (a forward fetching its original) can leave
                    // this session broken.
                    let uses_imap = !matches!(&op, OutboxOp::Send(d) if d.forward_of.is_none());
                    if connection_broke(&e) && (uses_imap || imap::connection_lost(&e)) {
                        return Err(e);
                    }
                    continue;
                }
            };
            let OutboxOp::Send(draft) = &op else {
                store.outbox_done(id)?;
                continue;
            };
            let sent_folders = sent_folders(store, account.id)?;
            let copy = match (sent_folders.first(), presets::server_files_sent(&account.config.imap_host)) {
                (Some(folder), false) => Some(OutboxOp::Append {
                    folder: folder.name.clone(),
                    subject: draft.subject.clone(),
                    message: String::from_utf8_lossy(&sent).into_owned(),
                }),
                _ => None,
            };
            store.outbox_sent(id, copy)?;
            // The copy shows in Sent on the next check of it: make that the next pass, not five minutes away.
            for f in &sent_folders {
                want_folder(f.id);
            }
        }
        Ok(any)
    }
    .await;
    if result.is_err() {
        let _ = store.release_claims(account.id);
    }
    result
}

/// Gmail's Trash, where a draft copy goes to be deleted for good; None for other servers.
fn gmail_trash(store: &Store, account_id: i64) -> Result<Option<String>> {
    if !store.is_gmail(account_id)? {
        return Ok(None);
    }
    Ok(store.folders()?.into_iter().find(|f| f.account_id == account_id && f.role == "trash").map(|f| f.name))
}

/// The account's Sent folders as the store has them; after `discover_folders` there is at most one.
fn sent_folders(store: &Store, account_id: i64) -> Result<Vec<crate::models::Folder>> {
    Ok(store.folders()?.into_iter().filter(|f| f.account_id == account_id && f.role == "sent").collect())
}

/// Keeps the server's Drafts folder in step with drafts written in Tern: each draft has one copy there, replaced
/// when it has rested (or compose closed), and removed once the draft is sent or discarded. Returns whether
/// anything changed. A draft the server refuses is logged and tried again next pass; only a lost connection ends
/// the pass.
async fn sync_drafts<S: Stream>(s: &mut Imap<S>, store: &Store, account: &Account) -> Result<bool> {
    let due = store.drafts_due(account.id)?;
    let any = !due.is_empty();
    let trash = if any { gmail_trash(store, account.id)? } else { None };
    let trash = trash.as_deref();
    for job in due {
        let result = match job {
            DraftSync::Upload { id, draft, version, folder, previous } => {
                upload_draft(s, store, account, id, &draft, version, &folder, previous, trash).await
            }
            DraftSync::Remove { id, folder, copy } => {
                async {
                    if let (Some(folder), Some(copy)) = (folder, copy) {
                        delete_copy(s, &folder, copy, trash).await?;
                    }
                    store.draft_removed(id)
                }
                .await
            }
        };
        if let Err(e) = result {
            log::warn!("account {}: draft not synced: {e:#}", account.id);
            if connection_broke(&e) {
                return Err(e);
            }
        }
    }
    Ok(any)
}

#[allow(clippy::too_many_arguments)]
async fn upload_draft<S: Stream>(
    s: &mut Imap<S>,
    store: &Store,
    account: &Account,
    id: i64,
    draft: &crate::models::Draft,
    version: i64,
    folder: &str,
    previous: Option<(u32, u32)>,
    trash: Option<&str>,
) -> Result<()> {
    let raw = smtp::draft_bytes(&account.config, draft)?;
    let mut copy = within_for(upload_limit(raw.len()), s.append(folder, &raw, true)).await?;
    if copy.is_none() {
        // No APPENDUID: find the copy just added by its Message-ID, so the next version can replace it.
        let selected = within(s.select(folder)).await?;
        let bare = draft
            .message_id
            .as_deref()
            .unwrap_or_default()
            .trim_matches(|c| c == '<' || c == '>')
            .to_string();
        let mut uids = within(s.find_message_id(&bare)).await?;
        if uids.is_empty() {
            uids = within(s.message_ids("1:*"))
                .await?
                .into_iter()
                .filter(|(_, m)| *m == bare)
                .map(|(uid, _)| uid)
                .collect();
        }
        let newest = uids.into_iter().filter(|u| Some(*u) != previous.map(|p| p.1)).max();
        copy = selected.uid_validity.zip(newest);
    }
    if let Some(old) = previous {
        if Some(old) != copy {
            delete_copy(s, folder, old, trash).await?;
        }
    }
    store.draft_uploaded(id, folder, version, copy)
}

/// Deletes one copy (validity, uid) from `folder`, unless the folder was renumbered since: then the uid may be
/// another message, and the stale copy is left for the person rather than risk that. On Gmail, deleting from Drafts
/// only takes the label off and the copy stays in All Mail as mail; it is moved to `trash` and deleted there.
async fn delete_copy<S: Stream>(
    s: &mut Imap<S>,
    folder: &str,
    (validity, uid): (u32, u32),
    trash: Option<&str>,
) -> Result<()> {
    let selected = within(s.select(folder)).await?;
    if selected.uid_validity != Some(validity) {
        log::warn!("{folder} was renumbered; an old draft copy may be left there");
        return Ok(());
    }
    match trash {
        Some(trash) => {
            // Without COPYUID the copy waits in Trash, which Gmail empties after 30 days.
            let moved = within(s.move_to(&uid.to_string(), trash)).await?;
            if let Some((_, there)) = moved.first() {
                within(s.select(trash)).await?;
                within(s.delete(&there.to_string())).await?;
            }
        }
        None => within(s.delete(&uid.to_string())).await?,
    }
    Ok(())
}

/// Work that cannot succeed however often it is tried (its messages are no longer on the server).
#[derive(Debug)]
struct Unworkable(String);

impl std::fmt::Display for Unworkable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Unworkable {}

fn failure(e: &anyhow::Error) -> Failure {
    if smtp::maybe_sent(e) {
        Failure::MaybeSent
    } else if smtp::is_permanent(e)
        || e.chain().any(|c| {
            c.is::<Unworkable>() || c.is::<crate::unsubscribe::Refused>() || c.is::<crate::todoist::Refused>()
        })
    {
        Failure::Permanent
    } else {
        Failure::Retry
    }
}

/// Whether an error means the connection is gone (I/O error or no answer), not that the server said no.
fn connection_broke(e: &anyhow::Error) -> bool {
    imap::connection_lost(e) || e.chain().any(|c| c.is::<tokio::time::error::Elapsed>())
}

async fn run_op<S: Stream>(
    s: &mut Imap<S>,
    store: &Store,
    account: &Account,
    login: &Login,
    op: &OutboxOp,
) -> Result<Vec<u8>> {
    match op {
        OutboxOp::Flags { folder, uids, flag, add, revert, validity, waiting } => {
            let ids: Vec<i64> = revert.iter().map(|r| r.0).collect();
            let found = locate(s, store, folder, uids, *validity, waiting, &ids).await?;
            if found.is_empty() {
                return Ok(Vec::new());
            }
            let mut all: Vec<u32> = found.keys().copied().collect();
            all.sort_unstable();
            for chunk in all.chunks(OP_CHUNK) {
                within(s.store_flag(&uid_set(chunk), flag, *add)).await?;
            }
        }
        OutboxOp::Move { folder, dest, uids, revert, validity, waiting } => {
            let ids: Vec<i64> = revert.iter().map(|r| r.0).collect();
            let mut found = locate(s, store, folder, uids, *validity, waiting, &ids).await?;
            // Uids that were known when the work was queued: which message each one is. (After a renumbering
            // every entry already names its message, so a stale uid cannot claim one.)
            for (id, _, uid) in revert {
                if let Some(entry) = uid.and_then(|u| found.get_mut(&u)) {
                    entry.get_or_insert(*id);
                }
            }
            if found.is_empty() {
                return Ok(Vec::new());
            }
            let mut all: Vec<u32> = found.keys().copied().collect();
            all.sort_unstable();
            for chunk in all.chunks(OP_CHUNK) {
                let set = uid_set(chunk);
                let placed: Vec<(i64, u32)> = within(s.move_to(&set, dest))
                    .await?
                    .into_iter()
                    .filter_map(|(from, to)| Some((found.get(&from).copied().flatten()?, to)))
                    .collect();
                // Later work on these messages may be waiting to learn where they went.
                store.moved(account.id, dest, &placed)?;
            }
        }
        OutboxOp::Delete { folder, uids, validity, waiting, message_ids } => {
            let selected = within(s.select(folder)).await?;
            let renumbered = validity.is_some() && selected.uid_validity != *validity;
            let mut target: Vec<u32> = if renumbered { Vec::new() } else { uids.clone() };
            if (renumbered || !waiting.is_empty() || target.is_empty()) && !message_ids.is_empty() {
                let mut missing = Vec::new();
                for mid in message_ids {
                    let found = within(s.find_message_id(mid)).await?;
                    if found.is_empty() {
                        missing.push(mid.as_str());
                    } else {
                        target.extend(found);
                    }
                }
                if !missing.is_empty() && selected.exists > 0 {
                    for (uid, mid) in within(s.message_ids("1:*")).await? {
                        if missing.contains(&mid.as_str()) {
                            target.push(uid);
                        }
                    }
                }
            }
            target.sort_unstable();
            target.dedup();
            // Already expunged elsewhere: nothing left to delete.
            for chunk in target.chunks(OP_CHUNK) {
                within(s.delete(&uid_set(chunk))).await?;
            }
        }
        OutboxOp::Label { folder, uids, label, add: true, ids, validity, .. } => {
            let found = locate(s, store, folder, uids, *validity, &[], ids).await?;
            if !found.is_empty() {
                let set = uid_set(&found.keys().copied().collect::<Vec<_>>());
                within(s.copy_to(&set, label)).await?;
            }
        }
        // Deleting from a label's folder takes only that label off in Gmail; All Mail keeps the message.
        OutboxOp::Label { label, add: false, message_ids, .. } => {
            within(s.select(label)).await?;
            let mut uids = Vec::new();
            for id in message_ids {
                uids.extend(within(s.find_message_id(id)).await?);
            }
            if !uids.is_empty() {
                within(s.delete(&uid_set(&uids))).await?;
            }
        }
        OutboxOp::Send(draft) => {
            let extra = match &draft.forward_of {
                Some(original) => forwarded_files(s, original).await?,
                None => Vec::new(),
            };
            let cred = login.credential().await?;
            let sent = smtp::send(&account.config, &cred, draft, &extra).await;
            return match sent {
                Err(e) if smtp::sign_in_refused(&e) && matches!(cred, Credential::Token(_)) => {
                    login.token_refused();
                    smtp::send(&account.config, &login.credential().await?, draft, &extra).await
                }
                other => other,
            };
        }
        OutboxOp::Unsubscribe { url, .. } => {
            let url = url.clone();
            tokio::task::spawn_blocking(move || crate::unsubscribe::post(&url)).await??;
        }
        // Not the mail server's work, but it waits out the undo window and retries like the rest.
        OutboxOp::Task { local, task } => {
            let token = crate::secrets::password(crate::todoist::KEY).map_err(|_| {
                Unworkable("Todoist isn't connected. Connect it in Settings → Todoist".into())
            })?;
            let task = task.clone();
            let id = tokio::task::spawn_blocking(move || crate::todoist::create(&token, &task)).await??;
            store.task_created(*local, &id)?;
        }
        OutboxOp::TaskDone { todoist_id, done, .. } => {
            let token = crate::secrets::password(crate::todoist::KEY).map_err(|_| {
                Unworkable("Todoist isn't connected. Connect it in Settings → Todoist".into())
            })?;
            let (id, done) = (todoist_id.clone(), *done);
            tokio::task::spawn_blocking(move || crate::todoist::set_done(&token, &id, done)).await??;
        }
        OutboxOp::Import { import, folder, .. } => {
            let Some((path, mut done)) = store.import_state(*import)? else { return Ok(Vec::new()) };
            let file =
                std::fs::File::open(&path).map_err(|e| Unworkable(format!("The mbox file is gone: {e}")))?;
            within(s.create_folder(folder)).await?;
            // Read one message at a time: a big file never sits in memory whole. Counted after each message, so a
            // break part way carries on from the next one rather than twice.
            for message in crate::mbox::Reader::new(std::io::BufReader::new(file)).skip(done) {
                let message = message?;
                within_for(upload_limit(message.len()), s.append(folder, &message, false)).await?;
                done += 1;
                store.import_done(*import, done)?;
            }
            store.import_finished(*import)?;
            // The new folder shows at once rather than at the next connect, and syncs its messages down.
            discover_folders(s, store, account.id).await?;
        }
        OutboxOp::Append { folder, message, .. } => {
            // Sent may have changed since the copy was queued (a duplicate removed, a folder renamed).
            let sent = sent_folders(store, account.id)?;
            let folder = sent.first().map_or(folder.as_str(), |f| f.name.as_str());
            within_for(upload_limit(message.len()), s.append(folder, message.as_bytes(), false)).await?;
        }
    }
    Ok(Vec::new())
}

/// The attachments of a forwarded message, fetched from the server. Gone from the server: the forward waits for the
/// person rather than going out without them.
async fn forwarded_files<S: Stream>(
    s: &mut Imap<S>,
    original: &crate::models::ForwardOf,
) -> Result<Vec<smtp::FileBytes>> {
    let raw = message_source(s, original).await.map_err(|e| match e.downcast::<Gone>() {
        Ok(_) => Unworkable(
            "The forwarded message is no longer on the server, so its attachments cannot go along".into(),
        )
        .into(),
        Err(e) => e,
    })?;
    Ok(mime::attachment_files(&raw))
}

/// A message is no longer where the store last saw it, nor anywhere in that folder.
#[derive(Debug)]
pub struct Gone;

impl std::fmt::Display for Gone {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("The message is no longer on the server")
    }
}

impl std::error::Error for Gone {}

/// A message's whole source: by its uid while the folder keeps its numbering, else by Message-ID.
async fn message_source<S: Stream>(s: &mut Imap<S>, at: &crate::models::ForwardOf) -> Result<Vec<u8>> {
    let selected = within(s.select(&at.folder)).await?;
    let uid = if at.validity.is_none() || selected.uid_validity == at.validity {
        Some(at.uid)
    } else if let Some(id) = &at.message_id {
        within(s.find_message_id(id)).await?.into_iter().max()
    } else {
        None
    };
    let uid = uid.ok_or(Gone)?;
    // The size is not known before the fetch; allow for a big message on a slow line.
    let raw = within_for(DOWNLOAD_TIMEOUT, s.bodies(&uid.to_string()))
        .await?
        .into_iter()
        .find_map(|f| (f.uid == uid).then_some(f.body).flatten());
    Ok(raw.ok_or(Gone)?)
}

/// Fetches a message's source on a connection of its own, so opening an attachment neither waits behind the sync
/// worker nor holds it up. The one read the UI starts on the network: the bytes are not kept in the store.
pub async fn download(
    config: &AccountConfig,
    login: &Login,
    at: &crate::models::ForwardOf,
) -> Result<Vec<u8>> {
    let mut s = within(connect(config, login)).await?;
    let raw = message_source(&mut s, at).await;
    let _ = within(s.logout()).await;
    raw
}

/// The sources of many messages of one account, one after another on a connection of its own (an mbox export,
/// package 17 I). `each` gets every message's place in `places` and its source (None when it's gone from the server)
/// and returns false to stop. A read: nothing changes on the server.
pub async fn sources(
    config: &AccountConfig,
    login: &Login,
    places: &[crate::models::ForwardOf],
    each: &mut (dyn FnMut(usize, Option<Vec<u8>>) -> bool + Send),
) -> Result<()> {
    let mut s = within(connect(config, login)).await?;
    let mut result = Ok(());
    for (i, at) in places.iter().enumerate() {
        let raw = match message_source(&mut s, at).await {
            Ok(raw) => Some(raw),
            Err(e) if e.is::<Gone>() => None,
            Err(e) => {
                result = Err(e);
                break;
            }
        };
        if !each(i, raw) {
            break;
        }
    }
    let _ = within(s.logout()).await;
    result
}

/// How long one folder's server search may take: a large folder's TEXT search reads every message there.
const SEARCH_TIMEOUT: Duration = Duration::from_secs(90);

/// Searches the account's server for `query`'s words in the folders whose mail isn't all here (package 17 E), on a
/// connection of its own like `download`. Returns the local messages it found; their bodies are marked wanted, so
/// sync fetches them first and the next local search finds them too. Headers are all here already (sync fetches
/// them first), so a uid not here is mail sync hasn't reached yet, and is left for it. A read, nothing changes on
/// the server.
pub async fn search_server(
    store: &Store,
    account_id: i64,
    config: &AccountConfig,
    login: &Login,
    query: &str,
) -> Result<Vec<i64>> {
    let words = crate::query::parse(query, now()).words;
    let folders = store.bodyless_folders(account_id)?;
    if words.is_empty() || folders.is_empty() {
        return Ok(Vec::new());
    }
    let mut s = within(connect(config, login)).await?;
    let ids = search_folders(&mut s, store, &folders, &words).await;
    let _ = within(s.logout()).await;
    let ids = ids?;
    store.want_bodies(&ids)?;
    Ok(ids)
}

/// `search_server` on an open session: each folder's SEARCH TEXT, as local message ids. A folder the server won't
/// open is skipped.
async fn search_folders<S: Stream>(
    s: &mut Imap<S>,
    store: &Store,
    folders: &[(i64, String)],
    words: &[String],
) -> Result<Vec<i64>> {
    let mut ids = Vec::new();
    for (folder_id, name) in folders {
        if let Err(e) = within(s.select(name)).await {
            if connection_broke(&e) {
                return Err(e);
            }
            continue;
        }
        let uids = match within_for(SEARCH_TIMEOUT, s.search_text(words)).await {
            Ok(uids) => uids,
            Err(e) if connection_broke(&e) => return Err(e),
            Err(e) => {
                log::warn!("server search in {name}: {e:#}");
                continue;
            }
        };
        ids.extend(store.ids_for_uids(*folder_id, &uids)?);
    }
    Ok(ids)
}

/// Opens `folder` and works out which uids queued work should act on, as uid → message id (when known).
///
/// The uids it was queued with hold while the folder keeps its UIDVALIDITY. If the server renumbered the folder
/// since, every message is looked up again by Message-ID; so are `waiting` messages, whose uid here was never
/// learned. A message that cannot be found is skipped; when none can be, the work is unworkable.
async fn locate<S: Stream>(
    s: &mut Imap<S>,
    store: &Store,
    folder: &str,
    uids: &[u32],
    validity: Option<u32>,
    waiting: &[i64],
    ids: &[i64],
) -> Result<HashMap<u32, Option<i64>>> {
    let selected = within(s.select(folder)).await?;
    let renumbered = validity.is_some() && selected.uid_validity != validity;
    let mut found: HashMap<u32, Option<i64>> =
        if renumbered { HashMap::new() } else { uids.iter().map(|u| (*u, None)).collect() };
    let lookup = if renumbered { ids } else { waiting };
    if lookup.is_empty() {
        return Ok(found);
    }
    if renumbered {
        log::info!("{folder} was renumbered on the server; finding queued messages by Message-ID");
    }
    let mut missing = Vec::new();
    for (id, message_id) in store.message_ids(lookup)? {
        let uids = within(s.find_message_id(&message_id)).await?;
        if uids.is_empty() {
            missing.push((id, message_id));
        }
        found.extend(uids.into_iter().map(|uid| (uid, Some(id))));
    }
    // The server found nothing by header search, which some cannot do (Stalwart): read every Message-ID in the
    // folder once and match here. A renumbering or a server without COPYUID is rare enough to afford it.
    if !missing.is_empty() && selected.exists > 0 {
        for (uid, message_id) in within(s.message_ids("1:*")).await? {
            if let Some((id, _)) = missing.iter().find(|(_, m)| *m == message_id) {
                found.insert(uid, Some(*id));
            }
        }
    }
    if found.is_empty() {
        return Err(Unworkable(format!("The messages are no longer in {folder} on the server")).into());
    }
    Ok(found)
}

/// Runs one IMAP command, giving up after COMMAND_TIMEOUT.
async fn within<T>(command: impl Future<Output = Result<T>>) -> Result<T> {
    within_for(COMMAND_TIMEOUT, command).await
}

async fn within_for<T>(limit: Duration, command: impl Future<Output = Result<T>>) -> Result<T> {
    tokio::time::timeout(limit, command).await.context("The server stopped answering")?
}

/// How long an APPEND of `bytes` may take: big attachments go up slowly on a slow line.
fn upload_limit(bytes: usize) -> Duration {
    COMMAND_TIMEOUT + Duration::from_secs(bytes as u64 / MIN_BYTES_PER_SECOND)
}

/// Splits UIDs into batches of at most FETCH_CHUNK messages and FETCH_BYTES bytes; a message bigger than that
/// goes alone.
fn by_size<'a>(uids: &'a [u32], sizes: &HashMap<u32, u32>) -> Vec<&'a [u32]> {
    let mut batches = Vec::new();
    let (mut start, mut bytes) = (0, 0u64);
    for (i, uid) in uids.iter().enumerate() {
        let size = sizes.get(uid).copied().unwrap_or(0) as u64;
        if i > start && (i - start == FETCH_CHUNK || bytes + size > FETCH_BYTES) {
            batches.push(&uids[start..i]);
            (start, bytes) = (i, 0);
        }
        bytes += size;
    }
    if start < uids.len() {
        batches.push(&uids[start..]);
    }
    batches
}

fn uid_set(uids: &[u32]) -> String {
    let mut sorted = uids.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    sorted.iter().map(u32::to_string).collect::<Vec<_>>().join(",")
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::{by_size, role, FETCH_BYTES, FETCH_CHUNK};

    #[test]
    fn batches_by_count_and_size() {
        let uids: Vec<u32> = (1..=120).collect();
        let small: HashMap<u32, u32> = uids.iter().map(|&u| (u, 1_000)).collect();
        let lens: Vec<usize> = by_size(&uids, &small).iter().map(|b| b.len()).collect();
        assert_eq!(lens, [FETCH_CHUNK, FETCH_CHUNK, 20]);

        let big = FETCH_BYTES as u32;
        let sizes: HashMap<u32, u32> = [(1, 1_000), (2, big), (3, 1_000), (4, 1_000)].into();
        let batches = by_size(&[1, 2, 3, 4], &sizes);
        assert_eq!(batches, [&[1][..], &[2][..], &[3, 4][..]]);
    }

    /// Pausing holds an account before it connects, resuming lets it try, and pausing again stops its retries.
    #[tokio::test]
    async fn paused_sync_waits_for_resume() {
        use std::sync::Arc;
        use std::time::Duration;

        use crate::models::{AccountConfig, Security};
        use crate::Store;

        use super::SyncState;

        let store = Arc::new(Store::open_in_memory().unwrap());
        let account = store
            .add_account(&AccountConfig {
                email: "ada@example.com".into(),
                display_name: String::new(),
                username: "ada".into(),
                // Nothing listens on port 1, so an unpaused pass fails at once and goes offline.
                imap_host: "127.0.0.1".into(),
                imap_port: 1,
                imap_security: Security::Tls,
                smtp_host: "127.0.0.1".into(),
                smtp_port: 1,
                smtp_security: Security::Tls,
                auth: Default::default(),
                label: String::new(),
                aliases: Vec::new(),
            })
            .unwrap();
        let (pause, paused) = tokio::sync::watch::channel(true);
        let (tx, mut states) = tokio::sync::mpsc::unbounded_channel();
        let wake = Arc::new(tokio::sync::Notify::new());
        tokio::spawn(super::run_account(
            store,
            account,
            crate::secrets::Login::Password(String::new()),
            wake.clone(),
            paused,
            Arc::new(|| {}),
            Arc::new(move |s, _| {
                let _ = tx.send(s);
            }),
        ));
        async fn next(states: &mut tokio::sync::mpsc::UnboundedReceiver<SyncState>) -> SyncState {
            tokio::time::timeout(Duration::from_secs(5), states.recv())
                .await
                .expect("a state in time")
                .unwrap()
        }
        assert_eq!(next(&mut states).await, SyncState::Paused);
        wake.notify_one();
        let woken = tokio::time::timeout(Duration::from_millis(200), states.recv()).await;
        assert!(woken.is_err(), "a wake does not start a pass while paused");

        pause.send(false).unwrap();
        assert_eq!(next(&mut states).await, SyncState::Connecting);
        assert_eq!(next(&mut states).await, SyncState::Offline);
        // In the retry wait: pausing takes effect without waiting for the next try. A retry may report first
        // (another test's `network_back` restarts every worker), so look for Paused within the time limit.
        pause.send(true).unwrap();
        while next(&mut states).await != SyncState::Paused {}
    }

    #[tokio::test]
    async fn the_network_coming_back_restarts_connections() {
        let mut restart = super::watch_clock();
        // Let the watcher subscribe and start waiting.
        tokio::task::yield_now().await;
        super::network_back();
        tokio::time::timeout(std::time::Duration::from_secs(1), restart.changed())
            .await
            .expect("signalled at once, not on the next clock tick")
            .unwrap();
    }

    #[test]
    fn reconnect_waits_grow_to_a_minute_with_jitter() {
        use std::time::Duration;
        for _ in 0..100 {
            let first = super::backoff(1);
            assert!(first >= Duration::from_millis(500) && first <= Duration::from_secs(1), "{first:?}");
            let late = super::backoff(20);
            assert!(late >= Duration::from_secs(30) && late <= Duration::from_secs(60), "{late:?}");
        }
        let spread: std::collections::HashSet<_> = (0..20).map(|_| super::backoff(6)).collect();
        assert!(spread.len() > 1, "jittered");
    }

    #[test]
    fn roles_from_attributes_and_names() {
        let attrs = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(role("INBOX", &[]), "inbox");
        assert_eq!(role("[Gmail]/All Mail", &attrs(&["hasnochildren", "all"])), "all");
        assert_eq!(role("Whatever", &attrs(&["sent"])), "sent");
        assert_eq!(role("[Gmail]/Spam", &[]), "junk");
        assert_eq!(role("Deleted Items", &[]), "trash");
        assert_eq!(role("Receipts", &[]), "other");
    }

    /// Queued work run against a scripted server: the cases a real server rarely produces on demand.
    mod gmail {
        use super::super::{discover_folders, gmail_role, sync_label};
        use crate::imap::Imap;
        use crate::models::{AccountConfig, ListTarget, NewMessage, Security};
        use crate::scripted::signed_in;
        use crate::store::Store;

        const SIGNED_IN: &str = "{tag} OK [CAPABILITY IMAP4rev1 MOVE UIDPLUS CONDSTORE] in\r\n";
        const SELECT_WORK: &str = "* 2 EXISTS\r\n* OK [UIDVALIDITY 5] v\r\n* OK [UIDNEXT 3] n\r\n\
                                   * OK [HIGHESTMODSEQ 9] m\r\n{tag} OK [READ-WRITE] s\r\n";

        fn gmail() -> (Store, i64) {
            let store = Store::open_in_memory().unwrap();
            let account = store
                .add_account(&AccountConfig {
                    email: "ada@gmail.com".into(),
                    display_name: String::new(),
                    username: "ada@gmail.com".into(),
                    imap_host: "imap.gmail.com".into(),
                    imap_port: 993,
                    imap_security: Security::Tls,
                    smtp_host: "smtp.gmail.com".into(),
                    smtp_port: 465,
                    smtp_security: Security::Tls,
                    auth: Default::default(),
                    label: String::new(),
                    aliases: Vec::new(),
                })
                .unwrap();
            (store, account.id)
        }

        #[test]
        fn gmail_folders_are_labels_unless_special() {
            let attrs = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
            assert_eq!(gmail_role("Work", &attrs(&["hasnochildren"]), "other"), "label");
            assert_eq!(gmail_role("Parent/Child", &[], "other"), "label");
            assert_eq!(gmail_role("[Notion]", &[], "other"), "label", "a user label may have brackets");
            assert_eq!(gmail_role("[Gmail]/Important", &attrs(&["important"]), "other"), "hidden");
            assert_eq!(gmail_role("[Gmail]/Starred", &attrs(&["flagged"]), "other"), "hidden");
            assert_eq!(gmail_role("[Gmail]/All Mail", &attrs(&["all"]), "all"), "all");
            assert_eq!(gmail_role("[Gmail]/Sent Mail", &attrs(&["sent"]), "sent"), "sent");
        }

        #[tokio::test]
        async fn labels_are_read_for_membership_and_listed_from_all_mail() {
            let (store, account) = gmail();
            // From before labels: a copy kept in the label folder itself.
            let work = store.upsert_folder(account, "Work", "other").unwrap();
            let copy = NewMessage {
                uid: 1,
                message_id: Some("a@x".into()),
                subject: "plan".into(),
                date: 1,
                ..Default::default()
            };
            store.insert_messages(account, work, &[copy]).unwrap();
            let (stream, _) = signed_in(
                SIGNED_IN,
                vec![(
                    "LIST",
                    "* LIST (\\HasNoChildren) \"/\" INBOX\r\n\
                     * LIST (\\HasNoChildren \\All) \"/\" \"[Gmail]/All Mail\"\r\n\
                     * LIST (\\HasNoChildren \\Important) \"/\" \"[Gmail]/Important\"\r\n\
                     * LIST (\\HasNoChildren \\Flagged) \"/\" \"[Gmail]/Starred\"\r\n\
                     * LIST (\\HasNoChildren) \"/\" Work\r\n{tag} OK done\r\n",
                )],
            );
            let mut s = Imap::open(stream, "ada", "x").await.unwrap();
            discover_folders(&mut s, &store, account).await.unwrap();
            let roles: Vec<(String, String)> =
                store.folders().unwrap().into_iter().map(|f| (f.name, f.role)).collect();
            assert!(roles.contains(&("Work".into(), "label".into())));
            assert!(
                !roles.iter().any(|(n, _)| n.contains("Important") || n.contains("Starred")),
                "hidden: {roles:?}"
            );
            assert!(
                store.list(&ListTarget::Folder(work), None, 10).unwrap().is_empty(),
                "the old copy is gone"
            );
            let synced: Vec<String> =
                store.folders_to_sync(account).unwrap().into_iter().map(|(_, n)| n).collect();
            assert_eq!(
                synced,
                ["INBOX", "[Gmail]/All Mail"],
                "All Mail syncs on Gmail; labels and hidden don't"
            );

            // The label's members, by Message-ID.
            let (stream, _) = signed_in(
                SIGNED_IN,
                vec![
                    ("SELECT Work", SELECT_WORK),
                    (
                        "UID FETCH 1:* (UID BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])",
                        "* 1 FETCH (UID 1 BODY[HEADER.FIELDS (MESSAGE-ID)] {21}\r\nMessage-ID: <a@x>\r\n\r\n)\r\n\
                         * 2 FETCH (UID 2 BODY[HEADER.FIELDS (MESSAGE-ID)] {21}\r\nMessage-ID: <b@x>\r\n\r\n)\r\n\
                         {tag} OK done\r\n",
                    ),
                    // Unchanged on the next look: no FETCH.
                    ("SELECT Work", SELECT_WORK),
                ],
            );
            let mut s = Imap::open(stream, "ada", "x").await.unwrap();
            assert!(sync_label(&mut s, &store, work, "Work").await.unwrap());
            assert!(
                !sync_label(&mut s, &store, work, "Work").await.unwrap(),
                "read again only when it changed"
            );

            let all = store.folders().unwrap().into_iter().find(|f| f.role == "all").unwrap().id;
            let inbox = store.folders().unwrap().into_iter().find(|f| f.role == "inbox").unwrap().id;
            let mail = |uid, id: &str, subject: &str| NewMessage {
                uid,
                message_id: Some(id.into()),
                subject: subject.into(),
                date: uid as i64,
                ..Default::default()
            };
            store
                .insert_messages(
                    account,
                    all,
                    &[mail(1, "a@x", "plan"), mail(2, "b@x", "budget"), mail(3, "c@x", "other")],
                )
                .unwrap();
            store.insert_messages(account, inbox, &[mail(9, "a@x", "plan")]).unwrap();
            let listed = store.list_threads(&ListTarget::Label(work), None, 10).unwrap();
            let subjects: Vec<&str> = listed.iter().map(|t| t.latest.subject.as_str()).collect();
            assert_eq!(subjects, ["budget", "plan"]);
            assert!(listed.iter().all(|t| t.labels == ["Work"]));
            let inbox_row = &store.list_threads(&ListTarget::Role("inbox".into()), None, 10).unwrap()[0];
            assert_eq!(inbox_row.labels, ["Work"], "the inbox shows the label too");
            let unread = store.folders().unwrap().into_iter().find(|f| f.name == "Work").unwrap().unread;
            assert_eq!(unread, 2, "a label counts All Mail's unread members");
            // Download progress counts All Mail, not labels (which keep no rows) or hidden folders.
            store.set_server_count(all, 3).unwrap();
            store.set_server_count(inbox, 1).unwrap();
            let p = &store.sync_progress().unwrap()[0];
            assert_eq!((p.have, p.total, p.unchecked), (4, 4, 0), "{p:?}");
        }
    }

    mod labels {
        use super::super::drain_outbox;
        use crate::imap::Imap;
        use crate::models::{Account, AccountConfig, ListTarget, NewMessage, Security};
        use crate::scripted::signed_in;
        use crate::store::Store;

        const SIGNED_IN: &str = "{tag} OK [CAPABILITY IMAP4rev1 MOVE UIDPLUS] in\r\n";

        /// A Gmail account whose All Mail holds "plan" (uid 4, validity 7) and a label folder Work.
        fn mailbox() -> (Store, Account, i64, i64) {
            let store = Store::open_in_memory().unwrap();
            let account = store
                .add_account(&AccountConfig {
                    email: "ada@gmail.com".into(),
                    display_name: String::new(),
                    username: "ada@gmail.com".into(),
                    imap_host: "imap.gmail.com".into(),
                    imap_port: 993,
                    imap_security: Security::Tls,
                    smtp_host: "smtp.gmail.com".into(),
                    smtp_port: 465,
                    smtp_security: Security::Tls,
                    auth: Default::default(),
                    label: String::new(),
                    aliases: Vec::new(),
                })
                .unwrap();
            let all = store.upsert_folder(account.id, "[Gmail]/All Mail", "all").unwrap();
            let work = store.upsert_folder(account.id, "Work", "label").unwrap();
            let state =
                crate::models::FolderState { uid_validity: Some(7), uid_next: Some(5), highest_modseq: None };
            store.set_folder_state(all, &state).unwrap();
            let m = NewMessage {
                uid: 4,
                message_id: Some("plan@x".into()),
                subject: "plan".into(),
                date: 1,
                ..Default::default()
            };
            store.insert_messages(account.id, all, &[m]).unwrap();
            let id = store.list(&ListTarget::Folder(all), None, 1).unwrap()[0].id;
            (store, account, work, id)
        }

        async fn drain(store: &Store, account: &Account, script: crate::scripted::Script) -> Vec<String> {
            let (stream, sent) = signed_in(SIGNED_IN, script);
            let mut s = Imap::open(stream, "ada", "x").await.unwrap();
            drain_outbox(&mut s, store, account, &crate::secrets::Login::Password(String::new()))
                .await
                .unwrap();
            let sent = sent.lock().unwrap()[2..].to_vec();
            sent
        }

        #[tokio::test]
        async fn a_label_goes_on_by_copy_and_comes_off_by_delete_from_its_folder() {
            let (store, account, work, id) = mailbox();
            let labels = |store: &Store| store.list_threads(&ListTarget::Label(work), None, 5).unwrap().len();

            let applied = store.label(&[id], work, true, 0).unwrap();
            assert_eq!(labels(&store), 1, "on at once here");
            assert!(store.label_pending(account.id, work).unwrap(), "the label folder waits for it");
            assert!(store.label(&[id], work, true, 0).unwrap().token.is_empty(), "already labelled");
            let sent = drain(
                &store,
                &account,
                vec![
                    (
                        "SELECT \"[Gmail]/All Mail\"",
                        "* 1 EXISTS\r\n* OK [UIDVALIDITY 7] v\r\n{tag} OK [READ-WRITE] s\r\n",
                    ),
                    ("UID COPY 4 Work", "{tag} OK done\r\n"),
                ],
            )
            .await;
            assert!(sent.iter().any(|c| c.starts_with("UID COPY 4 Work")), "{sent:?}");
            assert!(!store.label_pending(account.id, work).unwrap());
            assert!(!applied.token.is_empty());

            store.label(&[id], work, false, 0).unwrap();
            assert_eq!(labels(&store), 0, "off at once here");
            let sent = drain(
                &store,
                &account,
                vec![
                    ("SELECT Work", "* 1 EXISTS\r\n* OK [UIDVALIDITY 3] v\r\n{tag} OK [READ-WRITE] s\r\n"),
                    ("UID SEARCH HEADER Message-ID", "* SEARCH 12\r\n{tag} OK done\r\n"),
                    ("UID STORE 12 +FLAGS (\\Deleted)", "{tag} OK done\r\n"),
                    ("UID EXPUNGE 12", "* 1 EXPUNGE\r\n{tag} OK done\r\n"),
                ],
            )
            .await;
            assert!(sent.iter().any(|c| c.starts_with("UID EXPUNGE 12")), "{sent:?}");
        }

        #[tokio::test]
        async fn a_gmail_draft_copy_is_deleted_through_trash_not_archived() {
            let (store, account, _, _) = mailbox();
            store.upsert_folder(account.id, "[Gmail]/Drafts", "drafts").unwrap();
            store.upsert_folder(account.id, "[Gmail]/Trash", "trash").unwrap();
            let draft =
                crate::models::Draft { to: vec!["b@x".into()], subject: "hi".into(), ..Default::default() };
            let id = store.save_draft(None, account.id, draft, true).unwrap();
            store.draft_uploaded(id, "[Gmail]/Drafts", 1, Some((9, 3))).unwrap();
            store.draft_sent(id).unwrap();
            let (stream, sent) = signed_in(
                SIGNED_IN,
                vec![
                    (
                        "SELECT [Gmail]/Drafts",
                        "* 1 EXISTS\r\n* OK [UIDVALIDITY 9] v\r\n{tag} OK [READ-WRITE] s\r\n",
                    ),
                    (
                        "UID MOVE 3 [Gmail]/Trash",
                        "* OK [COPYUID 4 3 12] moved\r\n* 1 EXPUNGE\r\n{tag} OK done\r\n",
                    ),
                    (
                        "SELECT [Gmail]/Trash",
                        "* 1 EXISTS\r\n* OK [UIDVALIDITY 4] v\r\n{tag} OK [READ-WRITE] s\r\n",
                    ),
                    ("UID STORE 12 +FLAGS (\\Deleted)", "{tag} OK done\r\n"),
                    ("UID EXPUNGE 12", "* 1 EXPUNGE\r\n{tag} OK done\r\n"),
                ],
            );
            let mut s = Imap::open(stream, "ada", "x").await.unwrap();
            assert!(super::super::sync_drafts(&mut s, &store, &account).await.unwrap());
            let sent = sent.lock().unwrap().clone();
            assert!(sent.iter().any(|c| c.starts_with("UID EXPUNGE 12")), "deleted from Trash: {sent:?}");
            assert!(store.drafts_due(account.id).unwrap().is_empty(), "the draft is forgotten");
        }

        #[test]
        fn undo_puts_a_label_back_as_it_was() {
            let (store, _, work, id) = mailbox();
            let applied = store.label(&[id], work, true, 5).unwrap();
            assert_eq!(
                store.list_threads(&ListTarget::Role("all".into()), None, 5).unwrap()[0].labels,
                ["Work"]
            );
            let waiting = store.outbox_waiting().unwrap();
            assert_eq!(waiting[0].what, "Label 1 message Work");
            assert!(store.undo(&applied.token).unwrap());
            assert!(store.list_threads(&ListTarget::Role("all".into()), None, 5).unwrap()[0]
                .labels
                .is_empty());

            store.set_label_members(work, &["plan@x".into()]).unwrap();
            let applied = store.label(&[id], work, false, 5).unwrap();
            assert!(store.list_threads(&ListTarget::Label(work), None, 5).unwrap().is_empty());
            assert!(store.undo(&applied.token).unwrap());
            assert_eq!(store.list_threads(&ListTarget::Label(work), None, 5).unwrap().len(), 1);
        }
    }

    mod outbox {
        use super::super::{discover_folders, drain_outbox};
        use crate::imap::Imap;
        use crate::models::{
            Account, AccountConfig, Action, DraftSync, FolderState, ListTarget, NewMessage, Security,
        };
        use crate::scripted::{signed_in, Script};
        use crate::store::Store;

        const SIGNED_IN: &str = "{tag} OK [CAPABILITY IMAP4rev1 MOVE UIDPLUS] in\r\n";
        const SELECT_INBOX: &str = "* 1 EXISTS\r\n* OK [UIDVALIDITY 7] v\r\n{tag} OK [READ-WRITE] s\r\n";
        const SELECT_ARCHIVE: &str = "* 1 EXISTS\r\n* OK [UIDVALIDITY 3] v\r\n{tag} OK [READ-WRITE] s\r\n";

        struct Mailbox {
            store: Store,
            account: Account,
            inbox: i64,
            archive: i64,
            trash: i64,
            /// One message, uid 4 in INBOX (UIDVALIDITY 7), Message-ID a1@example.com.
            message: i64,
        }

        fn mailbox() -> Mailbox {
            let store = Store::open_in_memory().unwrap();
            let account = store
                .add_account(&AccountConfig {
                    email: "ada@example.com".into(),
                    display_name: String::new(),
                    username: "ada".into(),
                    imap_host: "imap.example.com".into(),
                    imap_port: 993,
                    imap_security: Security::Tls,
                    smtp_host: "smtp.example.com".into(),
                    smtp_port: 465,
                    smtp_security: Security::Tls,
                    auth: Default::default(),
                    label: String::new(),
                    aliases: Vec::new(),
                })
                .unwrap();
            let inbox = store.upsert_folder(account.id, "INBOX", "inbox").unwrap();
            let archive = store.upsert_folder(account.id, "Archive", "archive").unwrap();
            let trash = store.upsert_folder(account.id, "Trash", "trash").unwrap();
            let state = FolderState { uid_validity: Some(7), uid_next: Some(5), highest_modseq: None };
            store.set_folder_state(inbox, &state).unwrap();
            let m = NewMessage {
                uid: 4,
                message_id: Some("a1@example.com".into()),
                subject: "hi".into(),
                date: 1,
                ..Default::default()
            };
            store.insert_messages(account.id, inbox, &[m]).unwrap();
            let message = store.list(&ListTarget::Folder(inbox), None, 10).unwrap()[0].id;
            Mailbox { store, account, inbox, archive, trash, message }
        }

        /// Runs the due outbox against `script`; returns the result and the commands sent after signing in.
        async fn drain(m: &Mailbox, script: Script) -> (anyhow::Result<bool>, Vec<String>) {
            let (stream, sent) = signed_in(SIGNED_IN, script);
            let mut s = Imap::open(stream, "ada", "x").await.unwrap();
            let result =
                drain_outbox(&mut s, &m.store, &m.account, &crate::secrets::Login::Password(String::new()))
                    .await;
            let sent = sent.lock().unwrap()[2..].to_vec();
            (result, sent)
        }

        fn draft() -> crate::models::Draft {
            crate::models::Draft {
                from: None,
                html: None,
                to: vec!["b@example.com".into()],
                cc: vec![],
                subject: "hi".into(),
                body: "hello".into(),
                bcc: vec![],
                in_reply_to: None,
                references: vec![],
                attachments: vec![],
                forward_of: None,
                message_id: None,
                html_signature: None,
                out_body: None,
                out_html: None,
                calendar: None,
            }
        }

        fn queue_empty(m: &Mailbox) -> bool {
            m.store.next_due(m.account.id).unwrap().is_none() && m.store.outbox_problems().unwrap().is_empty()
        }

        #[tokio::test]
        async fn a_renumbered_folder_is_searched_by_message_id() {
            let m = mailbox();
            m.store.apply(&[m.message], Action::Star, 0).unwrap();
            let (result, sent) = drain(
                &m,
                vec![
                    ("SELECT INBOX", "* 1 EXISTS\r\n* OK [UIDVALIDITY 8] v\r\n{tag} OK [READ-WRITE] s\r\n"),
                    ("UID SEARCH HEADER Message-ID", "* SEARCH 15\r\n{tag} OK done\r\n"),
                    ("UID STORE 15 +FLAGS (\\Flagged)", "{tag} OK done\r\n"),
                ],
            )
            .await;
            result.unwrap();
            // Never the old uid 4, which now may be any message.
            assert!(!sent.iter().any(|c| c.contains("STORE 4 ")), "{sent:?}");
            assert!(queue_empty(&m));
        }

        #[tokio::test]
        async fn without_header_search_the_folder_message_ids_are_read() {
            let m = mailbox();
            m.store.apply(&[m.message], Action::Star, 0).unwrap();
            let (result, _) = drain(
                &m,
                vec![
                    ("SELECT INBOX", "* 2 EXISTS\r\n* OK [UIDVALIDITY 8] v\r\n{tag} OK [READ-WRITE] s\r\n"),
                    ("UID SEARCH HEADER Message-ID", "* SEARCH\r\n{tag} OK done\r\n"),
                    (
                        "UID FETCH 1:* (UID BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])",
                        "* 1 FETCH (UID 15 BODY[HEADER.FIELDS (MESSAGE-ID)] {32}\r\nMessage-ID: <z9@example.com>\r\n\r\n)\r\n\
                         * 2 FETCH (UID 16 BODY[HEADER.FIELDS (MESSAGE-ID)] {32}\r\nMessage-ID: <a1@example.com>\r\n\r\n)\r\n\
                         {tag} OK done\r\n",
                    ),
                    ("UID STORE 16 +FLAGS (\\Flagged)", "{tag} OK done\r\n"),
                ],
            )
            .await;
            result.unwrap();
            assert!(queue_empty(&m));
        }

        #[tokio::test]
        async fn a_message_gone_after_renumbering_waits_for_the_person() {
            let m = mailbox();
            m.store.apply(&[m.message], Action::Star, 0).unwrap();
            let (result, _) = drain(
                &m,
                vec![
                    ("SELECT INBOX", "* 0 EXISTS\r\n* OK [UIDVALIDITY 8] v\r\n{tag} OK [READ-WRITE] s\r\n"),
                    ("UID SEARCH HEADER Message-ID", "* SEARCH\r\n{tag} OK done\r\n"),
                ],
            )
            .await;
            result.unwrap();
            let problems = m.store.outbox_problems().unwrap();
            assert_eq!(problems.len(), 1, "given up at once, not retried against the wrong messages");
            assert!(problems[0].last_error.contains("no longer in INBOX"));
        }

        #[tokio::test]
        async fn a_star_made_before_the_archive_went_out_follows_the_message() {
            let m = mailbox();
            m.store.apply(&[m.message], Action::Archive, 0).unwrap();
            // The row is in Archive now, its uid there not known until the move goes out.
            m.store.apply(&[m.message], Action::Star, 0).unwrap();
            let (result, sent) = drain(
                &m,
                vec![
                    ("SELECT INBOX", SELECT_INBOX),
                    ("UID MOVE 4 Archive", "* OK [COPYUID 3 4 9] moved\r\n* 1 EXPUNGE\r\n{tag} OK done\r\n"),
                    ("SELECT Archive", SELECT_ARCHIVE),
                    ("UID STORE 9 +FLAGS (\\Flagged)", "{tag} OK done\r\n"),
                ],
            )
            .await;
            result.unwrap();
            assert!(!sent.iter().any(|c| c.contains("SEARCH")), "COPYUID said where it went: {sent:?}");
            assert!(m.store.local_uids(m.archive).unwrap().contains(&9));
            assert!(queue_empty(&m));
        }

        #[tokio::test]
        async fn archive_then_trash_before_either_went_out() {
            let m = mailbox();
            m.store.apply(&[m.message], Action::Archive, 0).unwrap();
            m.store.apply(&[m.message], Action::Trash, 0).unwrap();
            let (result, _) = drain(
                &m,
                vec![
                    ("SELECT INBOX", SELECT_INBOX),
                    ("UID MOVE 4 Archive", "* OK [COPYUID 3 4 9] moved\r\n* 1 EXPUNGE\r\n{tag} OK done\r\n"),
                    ("SELECT Archive", SELECT_ARCHIVE),
                    ("UID MOVE 9 Trash", "* OK [COPYUID 5 9 20] moved\r\n* 1 EXPUNGE\r\n{tag} OK done\r\n"),
                ],
            )
            .await;
            result.unwrap();
            assert_eq!(m.store.local_uids(m.trash).unwrap(), [20].into());
            assert!(m.store.local_uids(m.archive).unwrap().is_empty());
            assert!(queue_empty(&m));
        }

        #[tokio::test]
        async fn without_copyuid_waiting_work_finds_the_message_by_message_id() {
            let m = mailbox();
            m.store.apply(&[m.message], Action::Archive, 0).unwrap();
            m.store.apply(&[m.message], Action::Star, 0).unwrap();
            let (result, _) = drain(
                &m,
                vec![
                    ("SELECT INBOX", SELECT_INBOX),
                    ("UID MOVE 4 Archive", "* 1 EXPUNGE\r\n{tag} OK done\r\n"),
                    ("SELECT Archive", SELECT_ARCHIVE),
                    ("UID SEARCH HEADER Message-ID", "* SEARCH 9\r\n{tag} OK done\r\n"),
                    ("UID STORE 9 +FLAGS (\\Flagged)", "{tag} OK done\r\n"),
                ],
            )
            .await;
            result.unwrap();
            assert!(queue_empty(&m));
        }

        #[tokio::test]
        async fn a_sent_copy_is_appended_read() {
            let m = mailbox();
            let copy = crate::models::OutboxOp::Append {
                folder: "Sent".into(),
                subject: "hi".into(),
                message: "hello".into(),
            };
            m.store.outbox_sent(m.store.queue_send(m.account.id, draft(), 0).unwrap(), Some(copy)).unwrap();
            let (result, sent) = drain(
                &m,
                vec![("APPEND Sent (\\Seen) {5}", "+ go\r\n"), ("", "{tag} OK [APPENDUID 3 7] done\r\n")],
            )
            .await;
            result.unwrap();
            assert_eq!(sent.len(), 2, "{sent:?}");
            assert!(queue_empty(&m));
        }

        #[tokio::test]
        async fn an_import_carries_on_after_what_is_up_already() {
            let m = mailbox();
            let path = std::env::temp_dir().join(format!("tern-import-{}.mbox", std::process::id()));
            std::fs::write(&path, "From a\nSubject: one\n\nfirst\n\nFrom b\nSubject: two\n\nsecond\n")
                .unwrap();
            let path = path.display().to_string();
            m.store.queue_import(m.account.id, "Old mail", &path, 2, 0).unwrap();
            // The first one went up before a break.
            m.store.import_done(1, 1).unwrap();
            let (result, sent) = drain(
                &m,
                vec![
                    ("CREATE \"Old mail\"", "{tag} NO [ALREADYEXISTS] it is there\r\n"),
                    ("LIST", "* LIST (\\HasNoChildren) \"/\" \"Old mail\"\r\n{tag} OK done\r\n"),
                    ("APPEND \"Old mail\" (\\Seen) {", "+ go\r\n"),
                    ("", "{tag} OK done\r\n"),
                    ("LIST", "* LIST (\\HasNoChildren) \"/\" \"Old mail\"\r\n{tag} OK done\r\n"),
                ],
            )
            .await;
            result.unwrap();
            assert!(queue_empty(&m), "{sent:?} {:?}", m.store.outbox_problems().unwrap());
            // Only the second message, 24 bytes with CRLF line ends, goes up.
            assert!(sent.iter().any(|l| l.ends_with("{24}")), "{sent:?}");
            assert!(!std::path::Path::new(&path).exists(), "the copy goes once it is done");
            assert_eq!(m.store.import_state(1).unwrap(), None);
        }

        #[tokio::test]
        async fn a_sent_copy_goes_to_the_sent_folder_of_now() {
            let m = mailbox();
            m.store.upsert_folder(m.account.id, "Sent Items", "sent").unwrap();
            let copy = crate::models::OutboxOp::Append {
                folder: "Sent Messages".into(),
                subject: "hi".into(),
                message: "hello".into(),
            };
            m.store.outbox_sent(m.store.queue_send(m.account.id, draft(), 0).unwrap(), Some(copy)).unwrap();
            let (result, sent) = drain(
                &m,
                vec![("APPEND \"Sent Items\" (\\Seen) {5}", "+ go\r\n"), ("", "{tag} OK done\r\n")],
            )
            .await;
            result.unwrap();
            assert!(queue_empty(&m), "{sent:?}");
        }

        #[tokio::test]
        async fn the_folder_list_follows_the_server() {
            let m = mailbox();
            m.store.upsert_folder(m.account.id, "Sent Items", "sent").unwrap();
            m.store.upsert_folder(m.account.id, "Sent Messages", "sent").unwrap();
            // Queued work moving the message to Archive keeps that folder until the work is done.
            m.store.apply(&[m.message], Action::Archive, 60).unwrap();
            let (stream, _) = signed_in(
                SIGNED_IN,
                vec![(
                    "LIST",
                    "* LIST (\\HasNoChildren) \"/\" INBOX\r\n\
                     * LIST (\\Sent \\HasNoChildren) \"/\" \"Sent Items\"\r\n\
                     * LIST (\\HasNoChildren) \"/\" \"Sent Messages\"\r\n{tag} OK done\r\n",
                )],
            );
            let mut s = Imap::open(stream, "ada", "x").await.unwrap();
            discover_folders(&mut s, &m.store, m.account.id).await.unwrap();
            let folders: std::collections::HashMap<String, String> =
                m.store.folders().unwrap().into_iter().map(|f| (f.name, f.role)).collect();
            assert_eq!(folders.get("Sent Items").map(String::as_str), Some("sent"));
            assert_eq!(
                folders.get("Sent Messages").map(String::as_str),
                Some("other"),
                "the server's \\Sent wins"
            );
            assert!(!folders.contains_key("Trash"), "deleted on the server: {folders:?}");
            assert!(folders.contains_key("Archive"), "queued work still goes there: {folders:?}");
        }

        #[tokio::test]
        async fn a_dropped_connection_puts_the_work_back() {
            let m = mailbox();
            m.store.apply(&[m.message], Action::Archive, 0).unwrap();
            // The server hangs up instead of answering the move.
            let (result, _) =
                drain(&m, vec![("SELECT INBOX", SELECT_INBOX), ("UID MOVE 4 Archive", "")]).await;
            assert!(result.is_err());
            assert!(m.store.outbox_problems().unwrap().is_empty());
            assert!(m.store.next_due(m.account.id).unwrap().is_some(), "still queued, to try again");
            assert!(m.store.local_uids(m.inbox).unwrap().is_empty(), "and still archived here");
        }

        /// Runs one folder check against `script` on a server with `capabilities`; returns the commands sent.
        async fn check(m: &Mailbox, capabilities: &'static str, script: Script) -> Vec<String> {
            let (stream, sent) = signed_in(capabilities, script);
            let mut s = Imap::open(stream, "ada", "x").await.unwrap();
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
            super::super::sync_folder(&mut s, &m.store, m.account.id, m.inbox, "INBOX", deadline, &|| {})
                .await
                .unwrap();
            let sent = sent.lock().unwrap()[2..].to_vec();
            sent
        }

        #[tokio::test]
        async fn condstore_alone_reads_only_changed_flags() {
            let m = mailbox();
            let state = FolderState { uid_validity: Some(7), uid_next: Some(5), highest_modseq: Some(100) };
            m.store.set_folder_state(m.inbox, &state).unwrap();
            let sent = check(
                &m,
                "{tag} OK [CAPABILITY IMAP4rev1 CONDSTORE] in\r\n",
                vec![
                    (
                        "SELECT INBOX",
                        "* 1 EXISTS\r\n* OK [UIDVALIDITY 7] v\r\n* OK [UIDNEXT 5] n\r\n\
                         * OK [HIGHESTMODSEQ 130] m\r\n{tag} OK [READ-WRITE] s\r\n",
                    ),
                    ("UID SEARCH ALL", "* SEARCH 4\r\n{tag} OK done\r\n"),
                    (
                        "UID FETCH 1:* (UID FLAGS) (CHANGEDSINCE 100)",
                        "* 1 FETCH (UID 4 FLAGS (\\Seen) MODSEQ (120))\r\n{tag} OK done\r\n",
                    ),
                ],
            )
            .await;
            assert_eq!(sent.len(), 3, "{sent:?}");
            assert_eq!(m.store.flags_of(m.inbox, 4), Some((true, false)));
            assert_eq!(m.store.folder_state(m.inbox).unwrap().highest_modseq, Some(130));
        }

        #[tokio::test]
        async fn without_condstore_flags_are_read_in_uid_ranges() {
            let m = mailbox();
            let sent = check(
                &m,
                "{tag} OK [CAPABILITY IMAP4rev1] in\r\n",
                vec![
                    ("SELECT INBOX", "* 1 EXISTS\r\n* OK [UIDVALIDITY 7] v\r\n{tag} OK [READ-WRITE] s\r\n"),
                    ("UID SEARCH ALL", "* SEARCH 4\r\n{tag} OK done\r\n"),
                    ("UID FETCH 4 (UID FLAGS)", "* 1 FETCH (UID 4 FLAGS (\\Flagged))\r\n{tag} OK done\r\n"),
                ],
            )
            .await;
            assert!(!sent.iter().any(|c| c.contains("1:*")), "{sent:?}");
            assert_eq!(m.store.flags_of(m.inbox, 4), Some((false, true)));
        }

        #[tokio::test]
        async fn a_new_draft_version_replaces_the_copy_before_it() {
            let m = mailbox();
            m.store.upsert_folder(m.account.id, "Drafts", "drafts").unwrap();
            let id = m.store.save_draft(None, m.account.id, draft(), true).unwrap();
            let DraftSync::Upload { version, .. } = m.store.drafts_due(m.account.id).unwrap().remove(0)
            else {
                panic!("an upload is due")
            };
            m.store.draft_uploaded(id, "Drafts", version, Some((9, 3))).unwrap();
            let v2 = crate::models::Draft { body: "v2".into(), ..draft() };
            m.store.save_draft(Some(id), m.account.id, v2, true).unwrap();
            let (stream, sent) = signed_in(
                SIGNED_IN,
                vec![
                    ("APPEND Drafts (\\Seen \\Draft)", "+ go\r\n"),
                    ("", "{tag} OK [APPENDUID 9 4] done\r\n"),
                    ("SELECT Drafts", "* 2 EXISTS\r\n* OK [UIDVALIDITY 9] v\r\n{tag} OK [READ-WRITE] s\r\n"),
                    ("UID STORE 3 +FLAGS (\\Deleted)", "{tag} OK done\r\n"),
                    ("UID EXPUNGE 3", "* 1 EXPUNGE\r\n{tag} OK done\r\n"),
                ],
            );
            let mut s = Imap::open(stream, "ada", "x").await.unwrap();
            assert!(super::super::sync_drafts(&mut s, &m.store, &m.account).await.unwrap());
            assert!(m.store.drafts_due(m.account.id).unwrap().is_empty(), "this version is up");
            assert!(sent.lock().unwrap().iter().any(|c| c.starts_with("UID EXPUNGE 3")), "the old copy went");
        }

        #[tokio::test]
        async fn a_draft_with_a_half_typed_recipient_still_goes_up() {
            let m = mailbox();
            m.store.upsert_folder(m.account.id, "Drafts", "drafts").unwrap();
            let half = crate::models::Draft { to: vec!["nedim".into()], ..draft() };
            let id = m.store.save_draft(None, m.account.id, half, true).unwrap();
            let (stream, _) = signed_in(
                SIGNED_IN,
                vec![
                    ("APPEND Drafts (\\Seen \\Draft)", "+ go\r\n"),
                    ("", "{tag} OK [APPENDUID 9 3] done\r\n"),
                ],
            );
            let mut s = Imap::open(stream, "ada", "x").await.unwrap();
            assert!(super::super::sync_drafts(&mut s, &m.store, &m.account).await.unwrap());
            assert!(m.store.drafts_due(m.account.id).unwrap().is_empty(), "uploaded, not retried");
            assert_eq!(m.store.draft(id).unwrap().unwrap().draft.to, ["nedim"], "Tern keeps what was typed");
        }

        #[test]
        fn undo_is_refused_while_later_work_counts_on_the_move() {
            let m = mailbox();
            let archived = m.store.apply(&[m.message], Action::Archive, 5).unwrap();
            let starred = m.store.apply(&[m.message], Action::Star, 5).unwrap();
            assert!(!m.store.undo(&archived.token).unwrap());
            assert!(m.store.undo(&starred.token).unwrap());
            assert!(m.store.undo(&archived.token).unwrap(), "fine once nothing waits on it");
            assert_eq!(m.store.local_uids(m.inbox).unwrap(), [4].into());
        }
    }

    mod bodies {
        use std::time::{Duration, Instant};

        use super::super::fetch_bodies;
        use crate::imap::Imap;
        use crate::models::{Account, AccountConfig, ListTarget, NewMessage, Security};
        use crate::scripted::{signed_in, Script};
        use crate::store::{now, Store};

        const SIGNED_IN: &str = "{tag} OK [CAPABILITY IMAP4rev1 MOVE UIDPLUS] in\r\n";
        const DAY: i64 = 86_400;

        /// INBOX with headers-only uid 4 (yesterday) and uid 9 (a year ago), uid 4's Message-ID a4@example.com.
        fn mailbox() -> (Store, Account, i64) {
            let store = Store::open_in_memory().unwrap();
            let account = store
                .add_account(&AccountConfig {
                    email: "ada@example.com".into(),
                    display_name: String::new(),
                    username: "ada".into(),
                    imap_host: "imap.example.com".into(),
                    imap_port: 993,
                    imap_security: Security::Tls,
                    smtp_host: "smtp.example.com".into(),
                    smtp_port: 465,
                    smtp_security: Security::Tls,
                    auth: Default::default(),
                    label: String::new(),
                    aliases: Vec::new(),
                })
                .unwrap();
            let inbox = store.upsert_folder(account.id, "INBOX", "inbox").unwrap();
            let headers = |uid: u32, date: i64| NewMessage {
                uid,
                message_id: Some(format!("a{uid}@example.com")),
                subject: format!("m{uid}"),
                date,
                size: Some(100),
                headers_only: true,
                ..Default::default()
            };
            store
                .insert_messages(account.id, inbox, &[headers(4, now() - DAY), headers(9, now() - 365 * DAY)])
                .unwrap();
            (store, account, inbox)
        }

        async fn fetch(
            store: &Store,
            account: &Account,
            inbox: i64,
            since: i64,
            script: Script,
        ) -> Vec<String> {
            let (stream, sent) = signed_in(SIGNED_IN, script);
            let mut s = Imap::open(stream, "ada", "x").await.unwrap();
            let deadline = Instant::now() + Duration::from_secs(30);
            fetch_bodies(&mut s, store, account.id, (inbox, "INBOX"), since, deadline, &|| {}).await.unwrap();
            let sent = sent.lock().unwrap()[2..].to_vec();
            sent
        }

        #[tokio::test]
        async fn a_server_search_finds_mail_whose_text_isnt_here_and_asks_for_it() {
            let (store, account, inbox) = mailbox();
            assert_eq!(store.bodyless_folders(account.id).unwrap(), [(inbox, "INBOX".to_string())]);
            let (stream, sent) = signed_in(
                SIGNED_IN,
                vec![
                    ("SELECT INBOX", "* 2 EXISTS\r\n* OK [UIDVALIDITY 1] v\r\n{tag} OK [READ-WRITE] s\r\n"),
                    ("UID SEARCH TEXT invoice TEXT march", "* SEARCH 9 77\r\n{tag} OK done\r\n"),
                ],
            );
            let mut s = Imap::open(stream, "ada", "x").await.unwrap();
            let words = vec!["invoice".to_string(), "march".to_string()];
            let ids = super::super::search_folders(&mut s, &store, &[(inbox, "INBOX".into())], &words)
                .await
                .unwrap();
            assert_eq!(ids.len(), 1, "uid 77 isn't here yet: sync reaches it");
            let rows = store.message_rows(&ids).unwrap();
            assert_eq!(rows[0].subject, "m9");
            assert!(sent.lock().unwrap().iter().any(|c| c.contains("UID SEARCH TEXT invoice TEXT march")));
            store.want_bodies(&ids).unwrap();
            assert_eq!(store.body_state_of(inbox, 9).as_deref(), Some("wanted"), "its text comes next");
        }

        #[tokio::test]
        async fn a_flag_change_sent_alongside_is_not_taken_for_a_body() {
            let (store, account, inbox) = mailbox();
            fetch(
                &store,
                &account,
                inbox,
                now() - 90 * DAY,
                vec![(
                    "UID FETCH 4 ",
                    "* 2 FETCH (UID 9 FLAGS (\\Seen))\r\n\
                     * 1 FETCH (UID 4 FLAGS () BODY[] {28}\r\nSubject: m4\r\n\r\nHello there\r\n)\r\n\
                     {tag} OK done\r\n",
                )],
            )
            .await;
            assert_eq!(store.body_state_of(inbox, 4).as_deref(), Some("full"));
            assert_eq!(
                store.body_state_of(inbox, 9).as_deref(),
                Some("none"),
                "old mail still gets its body when opened"
            );
        }

        #[tokio::test]
        async fn a_refused_batch_is_asked_for_one_by_one() {
            let (store, account, inbox) = mailbox();
            let sent = fetch(
                &store,
                &account,
                inbox,
                0,
                vec![
                    ("UID FETCH 4,9 ", "{tag} NO Some messages could not be fetched\r\n"),
                    ("UID FETCH 4 ", "* 1 FETCH (UID 4 BODY[] {28}\r\nSubject: m4\r\n\r\nHello there\r\n)\r\n{tag} OK done\r\n"),
                    ("UID FETCH 9 ", "{tag} NO That one is broken\r\n"),
                ],
            )
            .await;
            assert_eq!(sent.len(), 3, "{sent:?}");
            assert_eq!(store.body_state_of(inbox, 4).as_deref(), Some("full"));
            assert_eq!(store.body_state_of(inbox, 9).as_deref(), Some("none"));
        }

        #[tokio::test]
        async fn an_opened_message_the_server_does_not_give_stops_holding_up_the_rest() {
            let (store, account, inbox) = mailbox();
            let old = store
                .list(&ListTarget::Folder(inbox), None, 10)
                .unwrap()
                .into_iter()
                .find(|r| r.subject == "m9")
                .unwrap();
            store.want_bodies(&[old.id]).unwrap();
            assert_eq!(store.folders_with_wanted_bodies(account.id).unwrap().len(), 1);
            // Gone, or dropped as unreadable: nothing comes back for it.
            fetch(&store, &account, inbox, i64::MAX, vec![("UID FETCH 9 ", "{tag} OK done\r\n")]).await;
            // Snippets and the prefetch everywhere wait while a body is wanted; this one would have held them for good.
            assert!(store.folders_with_wanted_bodies(account.id).unwrap().is_empty());
        }
    }

    /// The dev mail server's test account and its password.
    fn dev_account() -> (crate::models::AccountConfig, crate::secrets::Login) {
        use crate::models::{AccountConfig, Security};
        use std::path::PathBuf;
        let dir = std::env::var_os("TERN_DEVMAIL").map(PathBuf::from).unwrap_or_else(|| {
            PathBuf::from(std::env::var_os("HOME").unwrap()).join(".local/share/tern-devmail")
        });
        let password = std::fs::read_to_string(dir.join("test-password")).unwrap().trim().to_string();
        let config = AccountConfig {
            email: "test@localhost".into(),
            display_name: String::new(),
            username: "test@localhost".into(),
            imap_host: "localhost".into(),
            imap_port: 1993,
            imap_security: Security::Tls,
            smtp_host: "localhost".into(),
            smtp_port: 1465,
            smtp_security: Security::Tls,
            auth: Default::default(),
            label: String::new(),
            aliases: Vec::new(),
        };
        (config, crate::secrets::Login::Password(password))
    }

    /// A send through the outbox against the dev mail server ends with a copy in Sent Items (Stalwart does not file
    /// one itself).
    #[tokio::test]
    #[ignore = "needs scripts/dev-mail-server.sh start; run with scripts/dev-mail-server.sh test"]
    async fn a_send_lands_in_sent() {
        use crate::models::Draft;
        use crate::store::Store;

        let (config, password) = dev_account();
        let store = Store::open_in_memory().unwrap();
        let account = store.add_account(&config).unwrap();
        let (mut session, mut schedule, nothing) = (None, super::Schedule::default(), || {});
        while super::pass(&store, &account, &password, &mut session, &mut schedule, &nothing).await.unwrap() {
        }
        let draft = Draft {
            from: None,
            html: None,
            to: vec!["test@localhost".into()],
            cc: vec![],
            subject: format!("sent copy check {}", std::process::id()),
            body: "Should be in Sent Items.".into(),
            bcc: vec![],
            in_reply_to: None,
            references: vec![],
            attachments: vec![],
            forward_of: None,
            message_id: None,
            html_signature: None,
            out_body: None,
            out_html: None,
            calendar: None,
        };
        let work = store.queue_send(account.id, draft, 0).unwrap();
        let message_id = match store.outbox_op(work).unwrap() {
            Some(crate::models::OutboxOp::Send(d)) => d.message_id.unwrap(),
            other => panic!("{other:?}"),
        };
        while super::pass(&store, &account, &password, &mut session, &mut schedule, &nothing).await.unwrap() {
        }
        assert!(store.outbox_problems().unwrap().is_empty());
        assert_eq!(store.next_due(account.id).unwrap(), None, "the send and its copy both went");

        let mut other = super::connect(&config, &password).await.unwrap();
        other.select("Sent Items").await.unwrap();
        let bare = message_id.trim_matches(|c| c == '<' || c == '>');
        let copies = other.message_ids("1:*").await.unwrap().into_iter().filter(|(_, m)| m == bare).count();
        assert_eq!(copies, 1);
        other.logout().await.unwrap();
    }

    /// A draft's life on the dev mail server: one copy in Drafts however often it is saved, none once sent, and the
    /// message in Sent.
    #[tokio::test]
    #[ignore = "needs scripts/dev-mail-server.sh start; run with scripts/dev-mail-server.sh test"]
    async fn a_draft_keeps_one_server_copy_until_it_is_sent() {
        use crate::models::Draft;
        use crate::store::Store;

        let (config, password) = dev_account();
        let store = Store::open_in_memory().unwrap();
        let account = store.add_account(&config).unwrap();
        let (mut session, mut schedule, nothing) = (None, super::Schedule::default(), || {});
        while super::pass(&store, &account, &password, &mut session, &mut schedule, &nothing).await.unwrap() {
        }
        let subject = format!("draft check {}", std::process::id());
        let draft = |body: &str| Draft {
            from: None,
            html: None,
            to: vec!["test@localhost".into()],
            cc: vec![],
            bcc: vec![],
            subject: subject.clone(),
            body: body.into(),
            in_reply_to: None,
            references: vec![],
            attachments: vec![],
            forward_of: None,
            message_id: None,
            html_signature: None,
            out_body: None,
            out_html: None,
            calendar: None,
        };
        let copies = |message_id: String| {
            let (config, password) = (config.clone(), password.clone());
            async move {
                let mut other = super::connect(&config, &password).await.unwrap();
                let mut count = HashMap::new();
                for folder in ["Drafts", "Sent Items"] {
                    other.select(folder).await.unwrap();
                    let n = other
                        .message_ids("1:*")
                        .await
                        .unwrap()
                        .into_iter()
                        .filter(|(_, m)| *m == message_id)
                        .count();
                    count.insert(folder, n);
                }
                other.logout().await.unwrap();
                count
            }
        };

        let id = store.save_draft(None, account.id, draft("first"), true).unwrap();
        let message_id = store.draft(id).unwrap().unwrap().draft.message_id.unwrap();
        let bare = message_id.trim_matches(|c| c == '<' || c == '>').to_string();
        super::pass(&store, &account, &password, &mut session, &mut schedule, &nothing).await.unwrap();
        assert_eq!(copies(bare.clone()).await["Drafts"], 1);

        store.save_draft(Some(id), account.id, draft("second"), true).unwrap();
        super::pass(&store, &account, &password, &mut session, &mut schedule, &nothing).await.unwrap();
        assert_eq!(copies(bare.clone()).await["Drafts"], 1, "replaced, not added");

        let record = store.draft(id).unwrap().unwrap();
        store.queue_send(account.id, record.draft, 0).unwrap();
        store.draft_sent(id).unwrap();
        for _ in 0..3 {
            super::pass(&store, &account, &password, &mut session, &mut schedule, &nothing).await.unwrap();
        }
        let after = copies(bare).await;
        assert_eq!((after["Drafts"], after["Sent Items"]), (0, 1), "sent: gone from Drafts, kept in Sent");
        assert!(store.draft(id).unwrap().is_none(), "and forgotten here");
    }

    /// Two attachments sent through the outbox arrive intact, and a forward of that message carries them on.
    #[tokio::test]
    #[ignore = "needs scripts/dev-mail-server.sh start; run with scripts/dev-mail-server.sh test"]
    async fn attachments_arrive_intact_and_forwards_carry_them() {
        use crate::models::{Draft, ListTarget, OutgoingAttachment, ReplyKind};
        use crate::store::Store;

        let (config, password) = dev_account();
        let store = Store::open_in_memory().unwrap();
        let account = store.add_account(&config).unwrap();
        let (mut session, mut schedule, nothing) = (None, super::Schedule::default(), || {});
        while super::pass(&store, &account, &password, &mut session, &mut schedule, &nothing).await.unwrap() {
        }
        let inbox =
            store.folders_to_sync(account.id).unwrap().into_iter().find(|(_, n)| n == "INBOX").unwrap().0;

        let dir = std::env::temp_dir().join(format!("tern-dev-attach-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let binary: Vec<u8> = (0..200_000u32).map(|i| (i * 7 % 256) as u8).collect();
        std::fs::write(dir.join("data.bin"), &binary).unwrap();
        std::fs::write(dir.join("notes.txt"), "Plain notes, ünïcode.").unwrap();
        let file = |name: &str, mime: &str| OutgoingAttachment {
            path: dir.join(name).display().to_string(),
            name: name.into(),
            mime: mime.into(),
            size: std::fs::metadata(dir.join(name)).unwrap().len(),
            cid: None,
        };
        let subject = format!("attachments check {}", std::process::id());
        let draft = |subject: String, attachments, forward_of| Draft {
            from: None,
            html: None,
            to: vec!["test@localhost".into()],
            cc: vec![],
            bcc: vec![],
            subject,
            body: "Files attached.".into(),
            in_reply_to: None,
            references: vec![],
            attachments,
            forward_of,
            message_id: None,
            html_signature: None,
            out_body: None,
            out_html: None,
            calendar: None,
        };
        store
            .queue_send(
                account.id,
                draft(
                    subject.clone(),
                    vec![file("data.bin", "application/octet-stream"), file("notes.txt", "text/plain")],
                    None,
                ),
                0,
            )
            .unwrap();

        // Wait for it in the inbox, then read its attachments back from the server.
        let mut other = super::connect(&config, &password).await.unwrap();
        let received = |subject: String| {
            let store = &store;
            async move {
                store
                    .list(&ListTarget::Folder(inbox), None, 50)
                    .unwrap()
                    .into_iter()
                    .find(|r| r.subject == subject)
            }
        };
        let mut row = None;
        for _ in 0..20 {
            while super::pass(&store, &account, &password, &mut session, &mut schedule, &nothing)
                .await
                .unwrap()
            {}
            row = received(subject.clone()).await;
            if row.is_some() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        let row = row.expect("the message arrived");
        async fn files_of(other: &mut super::Session, message_id: &str) -> Vec<crate::smtp::FileBytes> {
            other.select("INBOX").await.unwrap();
            let uid =
                other.message_ids("1:*").await.unwrap().into_iter().find(|(_, m)| m == message_id).unwrap().0;
            let raw = other.bodies(&uid.to_string()).await.unwrap().remove(0).body.unwrap();
            crate::mime::attachment_files(&raw)
        }
        let message_id = store.message_ids(&[row.id]).unwrap().remove(0).1;
        let files = files_of(&mut other, &message_id).await;
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].2, binary, "binary intact");
        assert_eq!(files[1].2, "Plain notes, ünïcode.".as_bytes(), "text intact");

        // Opening one from the conversation: the row says where the message is and what it lists, and the
        // download on a connection of its own finds each listed file.
        let (_, at, listed) = store.attachment_source(row.id).unwrap().unwrap();
        assert_eq!(listed, ["data.bin", "notes.txt"]);
        let raw = super::download(&config, &password, &at).await.unwrap();
        let downloaded = crate::mime::attachment_files(&raw);
        for (i, want) in [&binary[..], "Plain notes, ünïcode.".as_bytes()].into_iter().enumerate() {
            let found = crate::mime::pick_attachment(&downloaded, &listed, i).unwrap();
            assert_eq!(downloaded[found].2, want);
        }

        // Forward it: the attachments come from the server copy of the original.
        let init = store.reply_init(row.id, ReplyKind::Forward).unwrap();
        assert!(init.forward_of.is_some());
        let forward_subject = format!("fwd {subject}");
        store.queue_send(account.id, draft(forward_subject.clone(), vec![], init.forward_of), 0).unwrap();
        let mut forwarded = None;
        for _ in 0..20 {
            while super::pass(&store, &account, &password, &mut session, &mut schedule, &nothing)
                .await
                .unwrap()
            {}
            forwarded = received(forward_subject.clone()).await;
            if forwarded.is_some() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        let forwarded = forwarded.expect("the forward arrived");
        assert!(store.outbox_problems().unwrap().is_empty());
        let message_id = store.message_ids(&[forwarded.id]).unwrap().remove(0).1;
        let files = files_of(&mut other, &message_id).await;
        assert_eq!(files.iter().map(|f| f.0.as_str()).collect::<Vec<_>>(), ["data.bin", "notes.txt"]);
        assert_eq!(files[0].2, binary);
        other.logout().await.unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A fresh sync against the dev mail server: mail older than BODY_DAYS gets no body, but a snippet from its
    /// text part.
    #[tokio::test]
    #[ignore = "needs scripts/dev-mail-server.sh start; run with scripts/dev-mail-server.sh test"]
    async fn old_mail_gets_a_snippet_without_its_body() {
        use crate::models::ListTarget;
        use crate::store::Store;

        let (config, password) = dev_account();
        let store = Store::open_in_memory().unwrap();
        let account = store.add_account(&config).unwrap();
        let (mut session, mut schedule, nothing) = (None, super::Schedule::default(), || {});
        while super::pass(&store, &account, &password, &mut session, &mut schedule, &nothing).await.unwrap() {
        }
        let inbox =
            store.folders_to_sync(account.id).unwrap().into_iter().find(|(_, n)| n == "INBOX").unwrap().0;
        let old: Vec<_> = store
            .list(&ListTarget::Folder(inbox), None, 10_000)
            .unwrap()
            .into_iter()
            .filter(|r| r.date < crate::store::now() - super::BODY_DAYS * 86_400)
            .collect();
        assert!(!old.is_empty(), "the dev inbox has mail older than {} days (seed it)", super::BODY_DAYS);
        for row in &old {
            assert!(!row.snippet.is_empty(), "{:?} has a snippet", row.subject);
            assert!(
                !store.thread(row.id).unwrap().iter().any(|m| m.row.id == row.id && m.body_loaded),
                "no body"
            );
        }
    }

    /// Two real sync passes against the dev mail server, with an outside flag change and move in between.
    #[tokio::test]
    #[ignore = "needs scripts/dev-mail-server.sh start; run with scripts/dev-mail-server.sh test"]
    async fn second_pass_applies_outside_changes_through_qresync() {
        use crate::store::Store;

        let (config, password) = dev_account();
        let store = Store::open_in_memory().unwrap();
        let account = store.add_account(&config).unwrap();
        let mut session = None;
        let mut schedule = super::Schedule::default();
        let nothing = || {};
        while super::pass(&store, &account, &password, &mut session, &mut schedule, &nothing).await.unwrap() {
        }

        let inbox =
            store.folders_to_sync(account.id).unwrap().into_iter().find(|(_, n)| n == "INBOX").unwrap().0;
        assert!(store.folder_state(inbox).unwrap().highest_modseq.is_some(), "the server keeps modseqs");
        let local = store.local_uids(inbox).unwrap();
        let (flag_me, move_me) = (*local.iter().min().unwrap(), *local.iter().max().unwrap());

        // Outside Tern: star one message, move another away.
        let mut other = super::connect(&config, &password).await.unwrap();
        other.select("INBOX").await.unwrap();
        let was_flagged = other.flags(&flag_me.to_string()).await.unwrap()[0].flagged;
        other.store_flag(&flag_me.to_string(), "\\Flagged", !was_flagged).await.unwrap();
        other.move_to(&move_me.to_string(), "Archive").await.unwrap();

        while super::pass(&store, &account, &password, &mut session, &mut schedule, &nothing).await.unwrap() {
        }
        let local = store.local_uids(inbox).unwrap();
        assert!(!local.contains(&move_me), "the moved message left the inbox");
        let (_, flagged) = store.flags_of(inbox, flag_me).unwrap();
        assert_eq!(flagged, !was_flagged, "the outside flag change arrived");

        // Put the flag back so the test leaves the mailbox as it found it.
        other.select("INBOX").await.unwrap();
        other.store_flag(&flag_me.to_string(), "\\Flagged", was_flagged).await.unwrap();
        other.logout().await.unwrap();
    }

    /// Archive a message and star it before the archive has gone out, against the dev mail server: the star must
    /// land on the archived copy, then both are undone on the server the same way.
    #[tokio::test]
    #[ignore = "needs scripts/dev-mail-server.sh start; run with scripts/dev-mail-server.sh test"]
    async fn star_made_before_the_archive_went_out_reaches_the_archived_message() {
        use crate::models::{Action, ListTarget};
        use crate::store::Store;

        let (config, password) = dev_account();
        let store = Store::open_in_memory().unwrap();
        let account = store.add_account(&config).unwrap();
        let mut session = None;
        let mut schedule = super::Schedule::default();
        let nothing = || {};
        while super::pass(&store, &account, &password, &mut session, &mut schedule, &nothing).await.unwrap() {
        }
        let folder = |name: &str| {
            store.folders_to_sync(account.id).unwrap().into_iter().find(|(_, n)| n == name).unwrap().0
        };
        let (inbox, archive) = (folder("INBOX"), folder("Archive"));
        // Its own message, so the other checks running against the same inbox cannot move it meanwhile.
        let subject = format!("star after archive {}", std::process::id());
        let draft = crate::models::Draft {
            from: None,
            html: None,
            to: vec!["test@localhost".into()],
            cc: vec![],
            subject: subject.clone(),
            body: "Archived and starred by a dev-server check.".into(),
            bcc: vec![],
            in_reply_to: None,
            references: vec![],
            attachments: vec![],
            forward_of: None,
            message_id: None,
            html_signature: None,
            out_body: None,
            out_html: None,
            calendar: None,
        };
        crate::smtp::send(&config, &password.credential().await.unwrap(), &draft, &[]).await.unwrap();
        let mut row = None;
        for _ in 0..20 {
            while super::pass(&store, &account, &password, &mut session, &mut schedule, &nothing)
                .await
                .unwrap()
            {}
            row = store
                .list(&ListTarget::Folder(inbox), None, 50)
                .unwrap()
                .into_iter()
                .find(|r| r.subject == subject);
            if row.is_some() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        let row = row.expect("the message arrived");
        store.apply(&[row.id], Action::Archive, 0).unwrap();
        store.apply(&[row.id], Action::Star, 0).unwrap();
        while super::pass(&store, &account, &password, &mut session, &mut schedule, &nothing).await.unwrap() {
        }
        let problems = store.outbox_problems().unwrap();
        assert!(problems.is_empty(), "{problems:?}");
        assert_eq!(store.next_due(account.id).unwrap(), None);

        // On the server: the archived copy carries the star.
        let message_id = store.message_ids(&[row.id]).unwrap().remove(0).1;
        let mut other = super::connect(&config, &password).await.unwrap();
        other.select("Archive").await.unwrap();
        // Stalwart cannot search Message-ID headers, so read them all.
        let found: Vec<u32> = other
            .message_ids("1:*")
            .await
            .unwrap()
            .into_iter()
            .filter(|(_, m)| *m == message_id)
            .map(|(uid, _)| uid)
            .collect();
        assert_eq!(found.len(), 1, "archived once");
        assert!(other.flags(&found[0].to_string()).await.unwrap()[0].flagged, "the star reached it");
        assert!(store.local_uids(archive).unwrap().contains(&found[0]), "Tern knows its uid there");

        // Leave the mailbox as it was: unstar it and put it back in the inbox.
        other.store_flag(&found[0].to_string(), "\\Flagged", false).await.unwrap();
        other.move_to(&found[0].to_string(), "INBOX").await.unwrap();
        other.logout().await.unwrap();
    }
}
