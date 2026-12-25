//! What the Waiting and Coming up screens are read from (docs/design/ui.md §4.7b, §4.7c): conversations where the
//! person wrote last, and recent mail that may name a day still to come. The engine only narrows; the questions and
//! the dates in the words are found by the window (`src/waiting.ts`, `src/coming.ts`), like the companion's.

use super::settings::LAST_WORD;
use super::*;
use std::collections::hash_map::Entry;

/// Conversations looked at for Waiting, and mails for Coming up: the newest ones.
const WAITING: usize = 400;
const AHEAD: usize = 800;
/// Characters of each mail handed over. What is asked or planned stands near the top.
const WORDS: usize = 4000;

/// A mail's own words, whichever way it carries them.
fn words_of(text: Option<String>, html: Option<String>, snippet: &str) -> String {
    let words = match (text, html) {
        (Some(t), _) if !t.trim().is_empty() => t,
        (_, Some(h)) => crate::ai::html_text(&h),
        _ => snippet.to_string(),
    };
    words.chars().take(WORDS).collect()
}

impl Store {
    /// Conversations since `since` where the person wrote last, newest first, and older ones with a reminder on
    /// them: the last mail's words, who it went to, and when it comes back if they asked to be reminded.
    pub fn waiting_candidates(&self, since: i64) -> Result<Vec<WaitingMail>> {
        let conn = self.reader();
        let reminder = format!(
            "(SELECT r.due FROM reminders r WHERE r.kind = 'followup' AND r.account_id = m.account_id
                AND {FOLLOW_UP_THREAD} = m.thread_id LIMIT 1)"
        );
        let found: Vec<(MessageRow, String, String, Option<i64>)> = conn
            .prepare(&format!(
                "SELECT {ROW}, b.text, b.html, m.to_addrs, {reminder} FROM messages m
                   JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = m.account_id
                   LEFT JOIN bodies b ON b.message_id = m.id
                 WHERE (m.date >= ?1 OR m.message_id IN (SELECT message_id FROM reminders WHERE kind = 'followup'))
                   AND f.role NOT IN ('trash', 'junk', 'drafts') AND {MINE_M} AND {LAST_WORD}
                 ORDER BY m.date DESC, m.id DESC LIMIT {WAITING}"
            ))?
            .query_map([since], |r| {
                let m = row(r)?;
                let words = words_of(r.get(12)?, r.get(13)?, &m.snippet);
                Ok((m, words, r.get(14)?, r.get(15)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let mut own: HashMap<i64, Vec<String>> = HashMap::new();
        let mut names = conn.prepare_cached("SELECT name FROM contacts WHERE email = ?1")?;
        let (mut latest, mut rest) = (Vec::new(), Vec::new());
        for (m, text, to, remind) in found {
            let mine = match own.entry(m.account_id) {
                Entry::Occupied(e) => e.into_mut(),
                Entry::Vacant(e) => e.insert(own_addresses(&conn, m.account_id)?),
            };
            let mut people = Vec::new();
            for email in to.split(',').map(str::trim).filter(|a| !a.is_empty()) {
                if !mine.contains(&email.to_lowercase()) {
                    let name: Option<String> = names.query_row([email], |r| r.get(0)).optional()?;
                    people.push(Contact {
                        email: email.into(),
                        name: name.unwrap_or_default(),
                        written: true,
                    });
                }
            }
            // A note to oneself waits on nobody.
            if !people.is_empty() {
                latest.push(m);
                rest.push((text, people, remind));
            }
        }
        Ok(conversations(&conn, latest)?
            .into_iter()
            .zip(rest)
            .map(|(thread, (text, to, remind))| WaitingMail { thread, text, to, remind })
            .collect())
    }

    /// Reminds the person at `due` if nobody has answered the conversation of message `id` by then, in place of any
    /// reminder it had; None takes the reminder off. Watches from the message on, as one set while writing does.
    pub fn set_follow_up(&self, id: i64, due: Option<i64>) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let (account_id, thread_id, message_id, date): (i64, String, Option<String>, i64) = tx.query_row(
            "SELECT account_id, thread_id, message_id, date FROM messages WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;
        tx.execute(
            &format!(
                "DELETE FROM reminders AS r WHERE r.kind = 'followup' AND r.account_id = ?1 AND {FOLLOW_UP_THREAD} = ?2"
            ),
            params![account_id, thread_id],
        )?;
        if let Some(due) = due {
            let Some(message_id) = message_id else {
                bail!("This mail has no Message-ID to watch for an answer to")
            };
            tx.execute(
                "INSERT OR REPLACE INTO reminders (account_id, thread_id, kind, due, created, message_id)
                 VALUES (?1, ?2, 'followup', ?3, ?4, ?2)",
                params![account_id, message_id, due, date],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Recent mail from people, sent and received, with its words: what Coming up looks for days and promises in.
    /// Newsletters and notifications are left out (bookings and bills come from `paper_candidates`).
    pub fn ahead_candidates(&self, since: i64) -> Result<Vec<AheadMail>> {
        let conn = self.reader();
        let found: Vec<(AheadMail, Option<String>)> = conn
            .prepare(&format!(
                "SELECT {ROW}, b.text, b.html, {MINE_M}, m.message_id, b.invite FROM messages m INDEXED BY messages_date
                   JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = m.account_id
                   JOIN bodies b ON b.message_id = m.id
                 WHERE m.date >= ?1 AND f.role NOT IN ('trash', 'junk', 'drafts') AND NOT m.bulk
                 ORDER BY m.date DESC, m.id DESC LIMIT {AHEAD}"
            ))?
            .query_map([since], |r| {
                let message = row(r)?;
                let text = words_of(r.get(12)?, r.get(13)?, &message.snippet);
                Ok((AheadMail { message, text, mine: r.get(14)?, invite: r.get(16)? }, r.get(15)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        // A message kept in two folders (Gmail's labels) counts once.
        let mut seen = HashSet::new();
        Ok(found
            .into_iter()
            .filter(|(m, id)| id.as_ref().is_none_or(|id| seen.insert((m.message.account_id, id.clone()))))
            .map(|(m, _)| m)
            .collect())
    }

    /// Keeps the calendar part of a mail synced before Tern did, read from its source.
    pub fn set_invite(&self, id: i64, invite: &str) -> Result<()> {
        self.conn().execute(
            "INSERT INTO bodies (message_id, invite) VALUES (?1, ?2)
             ON CONFLICT (message_id) DO UPDATE SET invite = excluded.invite",
            params![id, invite],
        )?;
        Ok(())
    }

    pub fn invite_answers(&self) -> Result<Vec<InviteAnswer>> {
        let conn = self.conn();
        let mut stmt = conn.prepare_cached("SELECT account_id, uid, answer FROM invite_answers")?;
        let rows = stmt
            .query_map([], |r| Ok(InviteAnswer { account_id: r.get(0)?, uid: r.get(1)?, answer: r.get(2)? }))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }

    /// Notes what the person answered; None forgets it (the answer was taken back before it went).
    pub fn set_invite_answer(&self, account_id: i64, uid: &str, answer: Option<&str>) -> Result<()> {
        let conn = self.conn();
        match answer {
            Some(answer) => conn.execute(
                "INSERT INTO invite_answers (account_id, uid, answer) VALUES (?1, ?2, ?3)
                 ON CONFLICT (account_id, uid) DO UPDATE SET answer = excluded.answer",
                params![account_id, uid, answer],
            )?,
            None => conn.execute(
                "DELETE FROM invite_answers WHERE account_id = ?1 AND uid = ?2",
                params![account_id, uid],
            )?,
        };
        Ok(())
    }
}
