//! Drafts and sending.

use super::*;

/// Search results whose preview is cut around the words: about what fills the window. At 50, reading the bodies
/// took a one-word search's p95 from 13 to 32 ms on 100k messages (store_bench).
const SNIPPET_ROWS: usize = 25;
/// Characters of text kept before the first word found, and in all.
const SNIPPET_BEFORE: usize = 40;
const SNIPPET_LEN: usize = 160;

/// The text around the first of `words` that starts a word (as search matches prefixes), on one line, with "…"
/// where it was cut; None when none of them is in the text, or when the first is near the start anyway (the usual
/// preview shows it). Quoted replies are text too: the first match wins wherever it is.
pub(super) fn snippet_around(text: &str, words: &[String]) -> Option<String> {
    let flat: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let fold = |s: &str| -> String {
        s.chars()
            .map(|c| {
                let mut lc = c.to_lowercase();
                match (lc.next(), lc.next()) {
                    (Some(one), None) if one.len_utf8() == c.len_utf8() => one,
                    _ => c,
                }
            })
            .collect()
    };
    let lower = fold(&flat);
    let starts_word = |i: usize| i == 0 || !lower[..i].chars().next_back().is_some_and(char::is_alphanumeric);
    let at = words
        .iter()
        .filter_map(|w| {
            let w = fold(w.trim_matches('"'));
            (!w.is_empty()).then(|| lower.match_indices(&w).map(|(i, _)| i).find(|&i| starts_word(i)))?
        })
        .min()?;
    if at < SNIPPET_LEN - SNIPPET_BEFORE {
        return None;
    }
    // Back to a char boundary, then on to the start of a word.
    let mut start = at.saturating_sub(SNIPPET_BEFORE);
    while !flat.is_char_boundary(start) {
        start -= 1;
    }
    if let Some(space) = flat[start..at].find(' ') {
        start += space + 1;
    }
    let mut end = (start + SNIPPET_LEN).min(flat.len());
    while !flat.is_char_boundary(end) {
        end -= 1;
    }
    let tail = if end < flat.len() { "…" } else { "" };
    Some(format!("…{}{tail}", &flat[start..end]))
}

impl Store {
    // MARK: Drafts

    /// Saves what compose holds. The first save gives the draft its Message-ID, kept for every later version, its
    /// server copies and the message finally sent. Also keeps the draft's row in the account's Drafts folder up to
    /// date, so it shows there and in its conversation before the server has it. `upload_now` (compose closed)
    /// skips the rest before the server copy is replaced. Saving a sent or discarded draft brings it back.
    pub fn save_draft(
        &self,
        id: Option<i64>,
        account_id: i64,
        draft: Draft,
        upload_now: bool,
    ) -> Result<i64> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let id = write_draft(&tx, id, account_id, draft, upload_now)?;
        tx.commit()?;
        Ok(id)
    }

    pub fn draft(&self, id: i64) -> Result<Option<DraftRecord>> {
        let row: Option<(i64, String, i64)> = self
            .conn()
            .query_row("SELECT account_id, payload, updated_at FROM drafts WHERE id = ?1", [id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .optional()?;
        row.map(|(account_id, payload, updated_at)| {
            Ok(DraftRecord { id, account_id, draft: serde_json::from_str(&payload)?, updated_at })
        })
        .transpose()
    }

    /// The draft a message row stands for (a row in a Drafts folder, or a draft card in a conversation), if it is
    /// one being written in Tern.
    pub fn draft_for_message(&self, message: i64) -> Result<Option<DraftRecord>> {
        let id: Option<i64> = self
            .conn()
            .query_row(
                "SELECT d.id FROM drafts d JOIN messages m ON m.account_id = d.account_id AND m.message_id = d.message_id
                 WHERE m.id = ?1 AND d.discarded_at IS NULL AND d.sent_at IS NULL",
                [message],
                |r| r.get(0),
            )
            .optional()?;
        id.map(|id| self.draft(id)).transpose().map(Option::flatten)
    }

    /// A draft in the Drafts folder that Tern did not write (another app's, or one whose record is gone), taken
    /// over so it opens in compose: its server copy becomes the draft's, replaced by the next save and deleted by
    /// a discard. None while its text has not come yet, or when it has attachments, which Tern cannot carry over.
    pub fn adopt_draft(&self, message: i64) -> Result<Option<DraftRecord>> {
        type Row =
            (i64, Option<u32>, Option<String>, String, String, String, String, bool, String, Option<u32>);
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let row: Option<Row> = tx
            .query_row(
                "SELECT m.account_id, m.uid, m.message_id, m.to_addrs, m.cc_addrs, m.subject, m.refs,
                        m.has_attachments, f.name, f.uid_validity
                 FROM messages m JOIN folders f ON f.id = m.folder_id AND f.role = 'drafts'
                 WHERE m.id = ?1 AND m.body_state = 'full'",
                [message],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                        r.get(8)?,
                        r.get(9)?,
                    ))
                },
            )
            .optional()?;
        let Some((account_id, Some(uid), Some(bare), to, cc, subject, refs, false, folder, validity)) = row
        else {
            return Ok(None);
        };
        // A record of any kind, even one on its way out, is that draft's: never a second one.
        let known: bool = tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM drafts WHERE account_id = ?1 AND message_id = ?2)",
            params![account_id, bare],
            |r| r.get(0),
        )?;
        let body: Option<(Option<String>, Option<String>)> = tx
            .query_row("SELECT text, html FROM bodies WHERE message_id = ?1", [message], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()?;
        let Some((text, html)) = body.filter(|_| !known) else { return Ok(None) };
        let list = |s: &str| -> Vec<String> {
            s.split(',').map(|a| a.trim().to_string()).filter(|a| !a.is_empty()).collect()
        };
        let references: Vec<String> = refs.split_whitespace().map(str::to_string).collect();
        let draft = Draft {
            to: list(&to),
            cc: list(&cc),
            subject,
            body: text.unwrap_or_default(),
            html,
            in_reply_to: references.last().cloned(),
            references,
            message_id: Some(format!("<{bare}>")),
            ..Default::default()
        };
        tx.execute(
            "INSERT INTO drafts (account_id, message_id, payload, updated_at, synced_version, server_folder,
                                 server_validity, server_uid)
             VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, ?7)",
            params![account_id, bare, serde_json::to_string(&draft)?, now(), folder, validity, uid],
        )?;
        let id = tx.last_insert_rowid();
        tx.commit()?;
        Ok(Some(DraftRecord { id, account_id, draft, updated_at: now() }))
    }

    /// Discards a draft. It leaves the Drafts folder at once; its server copy goes after DRAFT_REST seconds, until
    /// when `undo_discard` brings it all back.
    pub fn discard_draft(&self, id: i64) -> Result<()> {
        let conn = self.conn();
        conn.execute("UPDATE drafts SET discarded_at = ?2 WHERE id = ?1", params![id, now()])?;
        unmirror_draft(&conn, id)
    }

    pub fn undo_discard(&self, id: i64) -> Result<bool> {
        let Some(record) = self.draft(id)? else { return Ok(false) };
        self.save_draft(Some(id), record.account_id, record.draft, false)?;
        Ok(true)
    }

    /// The draft went into the outbox: it leaves the Drafts folder, and its server copy goes once the send is done.
    pub fn draft_sent(&self, id: i64) -> Result<()> {
        let conn = self.conn();
        conn.execute("UPDATE drafts SET sent_at = ?2 WHERE id = ?1", params![id, now()])?;
        unmirror_draft(&conn, id)
    }

    /// Turns a send that was refused into a draft again, for the person to fix and send (problems list "Edit").
    pub fn problem_to_draft(&self, outbox_id: i64) -> Result<DraftRecord> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let (account_id, payload): (i64, String) = tx
            .query_row(
                "SELECT account_id, payload FROM outbox
                 WHERE id = ?1 AND (gave_up_at IS NOT NULL OR (scheduled = 1 AND claimed = 0))",
                [outbox_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or_else(|| anyhow::anyhow!("That send is already on its way or gone"))?;
        let OutboxOp::Send(draft) = serde_json::from_str(&payload)? else {
            bail!("Only a send can be edited")
        };
        let bare = bare_id(draft.message_id.as_deref().unwrap_or_default());
        let existing: Option<i64> = tx
            .query_row(
                "SELECT id FROM drafts WHERE account_id = ?1 AND message_id = ?2",
                params![account_id, bare],
                |r| r.get(0),
            )
            .optional()?;
        // One transaction: the send goes only once its draft is saved, so a failed save loses nothing.
        let id = write_draft(&tx, existing, account_id, draft, false)?;
        tx.execute(
            "DELETE FROM reminders WHERE kind = 'followup' AND account_id = ?1 AND message_id = ?2",
            params![account_id, bare],
        )?;
        tx.execute("DELETE FROM outbox WHERE id = ?1", [outbox_id])?;
        tx.commit()?;
        drop(conn);
        self.draft(id)?.ok_or_else(|| anyhow::anyhow!("That draft is gone"))
    }

    /// The server work drafts of this account need now.
    pub fn drafts_due(&self, account_id: i64) -> Result<Vec<DraftSync>> {
        let conn = self.conn();
        let folder: Option<String> = conn
            .query_row(
                "SELECT name FROM folders WHERE account_id = ?1 AND role = 'drafts'",
                [account_id],
                |r| r.get(0),
            )
            .optional()?;
        struct Row {
            id: i64,
            bare: String,
            payload: String,
            updated_at: i64,
            version: i64,
            upload_now: bool,
            synced: Option<i64>,
            server_folder: Option<String>,
            copy: Option<(u32, u32)>,
            discarded: Option<i64>,
            sent: Option<i64>,
        }
        let rows: Vec<Row> = conn
            .prepare_cached(
                "SELECT id, message_id, payload, updated_at, version, upload_now, synced_version, server_folder,
                        server_validity, server_uid, discarded_at, sent_at
                 FROM drafts WHERE account_id = ?1",
            )?
            .query_map([account_id], |r| {
                Ok(Row {
                    id: r.get(0)?,
                    bare: r.get(1)?,
                    payload: r.get(2)?,
                    updated_at: r.get(3)?,
                    version: r.get(4)?,
                    upload_now: r.get(5)?,
                    synced: r.get(6)?,
                    server_folder: r.get(7)?,
                    copy: r.get::<_, Option<u32>>(8)?.zip(r.get::<_, Option<u32>>(9)?),
                    discarded: r.get(10)?,
                    sent: r.get(11)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        // Outbox payloads are tagged {"kind": "send", ...the draft's fields}.
        let mut sending = conn.prepare_cached(
            "SELECT EXISTS (SELECT 1 FROM outbox WHERE account_id = ?1 AND json_extract(payload, '$.kind') = 'send'
                            AND json_extract(payload, '$.messageId') IN (?2, '<' || ?2 || '>'))",
        )?;
        let mut due = Vec::new();
        for row in rows {
            let gone = match (row.discarded, row.sent) {
                (Some(at), _) => at <= now() - DRAFT_REST,
                // Sent: once the send has left the outbox (it went out).
                (None, Some(_)) => {
                    !sending.query_row(params![account_id, row.bare], |r| r.get::<_, bool>(0))?
                }
                (None, None) => false,
            };
            if gone {
                due.push(DraftSync::Remove { id: row.id, folder: row.server_folder, copy: row.copy });
                continue;
            }
            // Each save bumps the version; timestamps would miss two saves in one second.
            let changed = row.synced.is_none_or(|s| s < row.version);
            let rested = row.upload_now || row.updated_at <= now() - DRAFT_REST;
            if row.discarded.is_none() && row.sent.is_none() && changed && rested {
                if let Some(folder) = &folder {
                    let previous =
                        if row.server_folder.as_deref() == Some(folder.as_str()) { row.copy } else { None };
                    due.push(DraftSync::Upload {
                        id: row.id,
                        draft: Box::new(serde_json::from_str(&row.payload)?),
                        version: row.version,
                        folder: folder.clone(),
                        previous,
                    });
                }
            }
        }
        Ok(due)
    }

    /// `version` of the draft is on the server as `copy` (validity, uid), when the server said. The
    /// draft's row in the Drafts folder takes that uid, or none so the folder's sync claims it by Message-ID.
    pub fn draft_uploaded(
        &self,
        id: i64,
        folder: &str,
        version: i64,
        copy: Option<(u32, u32)>,
    ) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute(
            "UPDATE drafts SET synced_version = ?2, upload_now = 0, server_folder = ?3, server_validity = ?4,
                               server_uid = ?5
             WHERE id = ?1",
            params![id, version, folder, copy.map(|c| c.0), copy.map(|c| c.1)],
        )?;
        let row: Option<(i64, i64)> = tx
            .query_row(
                "SELECT m.id, m.folder_id FROM drafts d
                 JOIN messages m ON m.account_id = d.account_id AND m.message_id = d.message_id
                 JOIN folders f ON f.id = m.folder_id AND f.role = 'drafts'
                 WHERE d.id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((message, folder_id)) = row {
            if let Some((_, uid)) = copy {
                tx.execute(
                    "DELETE FROM messages WHERE folder_id = ?1 AND uid = ?2 AND id != ?3",
                    params![folder_id, uid, message],
                )?;
            }
            tx.execute("UPDATE messages SET uid = ?2 WHERE id = ?1", params![message, copy.map(|c| c.1)])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Every file a draft (discarded ones too, which undo can bring back) or queued send still attaches. The
    /// shell's copies of anything else can go: the copy in Sent carries what was sent.
    pub fn attachments_in_use(&self) -> Result<HashSet<String>> {
        let conn = self.conn();
        let mut stmt = conn.prepare_cached(
            "SELECT json_extract(a.value, '$.path') FROM drafts d, json_each(d.payload, '$.attachments') a
             UNION
             SELECT json_extract(a.value, '$.path') FROM outbox o, json_each(o.payload, '$.attachments') a
             WHERE json_extract(o.payload, '$.kind') = 'send'",
        )?;
        let paths = stmt.query_map([], |r| r.get::<_, Option<String>>(0))?;
        Ok(paths.filter_map(|p| p.transpose()).collect::<rusqlite::Result<_>>()?)
    }

    /// The draft's server copy is gone (or it never had one): forget the draft.
    pub fn draft_removed(&self, id: i64) -> Result<()> {
        self.conn().execute("DELETE FROM drafts WHERE id = ?1", [id])?;
        Ok(())
    }

    /// How a reply, reply-all or forward to this message starts (recipients, subject, threading, quote).
    ///
    /// Reply goes to Reply-To, else the sender; to a message this account sent, it goes back to its recipients.
    /// Reply-all honours Mail-Followup-To when the message has one, else adds everyone in To and Cc. The
    /// account's own addresses (aliases too) are never recipients. It answers from the alias the message went to
    /// (or was sent from), so mail to a custom-domain address is answered from it. References carry the chain on,
    /// ending with this message.
    pub fn reply_init(&self, id: i64, kind: ReplyKind) -> Result<ReplyInit> {
        let conn = self.conn();
        type Row = (
            i64,
            String,
            Option<String>,
            String,
            String,
            String,
            String,
            String,
            String,
            String,
            i64,
            String,
        );
        let (account_id, me, message_id, from_name, from_addr, to, cc, reply_to, followup, refs, date, subject): Row =
            conn.query_row(
                "SELECT m.account_id, lower(a.email), m.message_id, m.from_name, m.from_addr, m.to_addrs, m.cc_addrs,
                        m.reply_to, m.followup_to, m.refs, m.date, m.subject
                 FROM messages m JOIN accounts a ON a.id = m.account_id WHERE m.id = ?1",
                [id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                        r.get(8)?,
                        r.get(9)?,
                        r.get(10)?,
                        r.get(11)?,
                    ))
                },
            )?;
        let text: Option<String> = conn
            .query_row("SELECT text FROM bodies WHERE message_id = ?1", [id], |r| r.get(0))
            .optional()?
            .flatten();
        let list = |s: &str| -> Vec<String> {
            s.split(',').map(|a| a.trim().to_string()).filter(|a| !a.is_empty()).collect()
        };
        let own = own_addresses(&conn, account_id)?;
        let mine = |a: &String| own.contains(&a.to_lowercase());
        // Which of its addresses the message was about: the sender when the account sent it, else the first of
        // them in To, then Cc.
        let addressed = if mine(&from_addr) {
            Some(from_addr.to_lowercase())
        } else {
            list(&to).into_iter().chain(list(&cc)).map(|a| a.to_lowercase()).find(|a| own.contains(a))
        };
        let from = match addressed.filter(|a| *a != me) {
            Some(alias) => conn
                .query_row(
                    "SELECT spelled FROM account_aliases WHERE account_id = ?1 AND email = ?2",
                    params![account_id, alias],
                    |r| r.get(0),
                )
                .optional()?,
            None => None,
        };
        let mut seen = HashSet::new();
        // Each address once, never this account's.
        let mut keep = |list: Vec<String>| -> Vec<String> {
            list.into_iter().filter(|a| !mine(a) && seen.insert(a.to_lowercase())).collect()
        };
        let from_me = mine(&from_addr);
        let sender = if !reply_to.is_empty() { list(&reply_to) } else { vec![from_addr.clone()] };
        let (to_list, cc_list) = match kind {
            ReplyKind::Forward => (Vec::new(), Vec::new()),
            ReplyKind::Reply if from_me => (keep(list(&to)), Vec::new()),
            ReplyKind::Reply => (keep(sender), Vec::new()),
            ReplyKind::ReplyAll if !followup.is_empty() => (keep(list(&followup)), Vec::new()),
            ReplyKind::ReplyAll if from_me => {
                let first = keep(list(&to));
                (first, keep(list(&cc)))
            }
            ReplyKind::ReplyAll => {
                let first = keep(sender);
                let mut others = list(&to);
                others.extend(list(&cc));
                (first, keep(others))
            }
        };
        let (prefix, already) = match kind {
            ReplyKind::Forward => {
                ("Fwd: ", ["fwd:", "fw:"].iter().any(|p| subject.to_lowercase().starts_with(p)))
            }
            _ => ("Re: ", subject.to_lowercase().starts_with("re:")),
        };
        let threading = kind != ReplyKind::Forward;
        let mut references: Vec<String> = refs.split_whitespace().map(str::to_string).collect();
        if let Some(id) = &message_id {
            if !references.contains(id) {
                references.push(id.clone());
            }
        }
        Ok(ReplyInit {
            account_id,
            from,
            to: to_list,
            cc: cc_list,
            subject: if already { subject } else { format!("{prefix}{subject}") },
            in_reply_to: if threading { message_id } else { None },
            references: if threading { references } else { Vec::new() },
            quote_from: if from_name.is_empty() {
                from_addr.clone()
            } else {
                format!("{from_name} <{from_addr}>")
            },
            quote_date: date,
            quote_text: text.unwrap_or_default(),
            quote_to: to,
            quote_cc: cc,
            forward_of: match kind {
                ReplyKind::Forward => conn
                    .query_row(
                        "SELECT f.name, m.uid, f.uid_validity, m.message_id FROM messages m
                         JOIN folders f ON f.id = m.folder_id WHERE m.id = ?1 AND m.uid IS NOT NULL",
                        [id],
                        |r| {
                            Ok(ForwardOf {
                                folder: r.get(0)?,
                                uid: r.get(1)?,
                                validity: r.get(2)?,
                                message_id: r.get(3)?,
                            })
                        },
                    )
                    .optional()?,
                _ => None,
            },
        })
    }

    /// Where a message is on the server (account, place) and the names of the attachments its row lists, for
    /// downloading one. None while the message has no uid there yet.
    pub fn attachment_source(&self, id: i64) -> Result<Option<(i64, ForwardOf, Vec<String>)>> {
        let found = self
            .conn()
            .query_row(
                "SELECT m.account_id, f.name, m.uid, f.uid_validity, m.message_id, m.parts FROM messages m
                 JOIN folders f ON f.id = m.folder_id WHERE m.id = ?1 AND m.uid IS NOT NULL",
                [id],
                |r| {
                    let at = ForwardOf {
                        folder: r.get(1)?,
                        uid: r.get(2)?,
                        validity: r.get(3)?,
                        message_id: r.get(4)?,
                    };
                    Ok((r.get(0)?, at, r.get::<_, Option<String>>(5)?))
                },
            )
            .optional()?;
        Ok(found.map(|(account, at, parts)| {
            (account, at, attachments_of(parts.as_deref()).into_iter().map(|a| a.name).collect())
        }))
    }

    /// Every message in a folder that is on the server, oldest first: what an mbox export of the folder holds.
    pub fn folder_message_ids(&self, folder_id: i64) -> Result<Vec<i64>> {
        let conn = self.reader();
        let mut stmt = conn.prepare_cached(
            "SELECT id FROM messages WHERE folder_id = ?1 AND uid IS NOT NULL ORDER BY date, id",
        )?;
        let ids = stmt.query_map([folder_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        Ok(ids)
    }

    /// Where each of these messages is on the server, with its sender and date for an mbox "From " line, as
    /// (account, place, from, date). Messages not on the server yet are left out.
    pub fn export_places(&self, ids: &[i64]) -> Result<Vec<(i64, ForwardOf, String, i64)>> {
        let conn = self.reader();
        let mut stmt = conn.prepare_cached(
            "SELECT m.account_id, f.name, m.uid, f.uid_validity, m.message_id, m.from_addr, m.date FROM messages m
             JOIN folders f ON f.id = m.folder_id WHERE m.id = ?1 AND m.uid IS NOT NULL",
        )?;
        let mut out = Vec::with_capacity(ids.len());
        for id in ids {
            let found = stmt
                .query_row([id], |r| {
                    let at = ForwardOf {
                        folder: r.get(1)?,
                        uid: r.get(2)?,
                        validity: r.get(3)?,
                        message_id: r.get(4)?,
                    };
                    Ok((r.get(0)?, at, r.get(5)?, r.get(6)?))
                })
                .optional()?;
            out.extend(found);
        }
        Ok(out)
    }

    /// Queues an mbox file's messages for a new folder on the server (package 17 I). `path` is Tern's own copy of the
    /// file, removed once the import is done or undone.
    pub fn queue_import(
        &self,
        account_id: i64,
        folder: &str,
        path: &str,
        total: usize,
        delay: i64,
    ) -> Result<i64> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO imports (account_id, folder, path, total) VALUES (?1, ?2, ?3, ?4)",
            params![account_id, folder, path, total as i64],
        )?;
        let import = tx.last_insert_rowid();
        let op = OutboxOp::Import { import, folder: folder.to_string(), total };
        let token = enqueue(&tx, account_id, &op, delay)?;
        tx.commit()?;
        Ok(token)
    }

    /// An import's file and how many of its messages are on the server already; None once it is gone.
    pub fn import_state(&self, import: i64) -> Result<Option<(String, usize)>> {
        let found = self
            .reader()
            .query_row("SELECT path, done FROM imports WHERE id = ?1", [import], |r| {
                Ok((r.get(0)?, r.get::<_, i64>(1)? as usize))
            })
            .optional()?;
        Ok(found)
    }

    /// Notes that the first `done` messages of an import are on the server, so a retry starts after them.
    pub fn import_done(&self, import: i64, done: usize) -> Result<()> {
        self.conn().execute("UPDATE imports SET done = ?2 WHERE id = ?1", params![import, done as i64])?;
        Ok(())
    }

    /// The import is over: its row and its copy of the file go.
    pub fn import_finished(&self, import: i64) -> Result<()> {
        forget_import(&self.conn(), import)
    }

    pub fn thread(&self, id: i64) -> Result<Vec<ThreadMessage>> {
        let conn = self.reader();
        let mut stmt = conn.prepare_cached(&format!(
            "SELECT {ROW}, m.message_id, m.to_addrs, b.text, b.html,
                    -- A row fetched again for its parts (migration 15) still has the body it had.
                    m.body_state = 'full' OR b.message_id IS NOT NULL, m.parts,
                    (SELECT d.id FROM drafts d WHERE d.account_id = m.account_id AND d.message_id = m.message_id
                       AND d.discarded_at IS NULL AND d.sent_at IS NULL),
                    m.list_unsubscribe, m.unsubscribe_post, b.invite
             FROM messages m LEFT JOIN bodies b ON b.message_id = m.id
             WHERE m.account_id = (SELECT account_id FROM messages WHERE id = ?1)
               AND m.thread_id = (SELECT thread_id FROM messages WHERE id = ?1)
             ORDER BY m.date, m.id"
        ))?;
        let raw = stmt
            .query_map([id], |r| {
                Ok(ThreadMessage {
                    row: row(r)?,
                    message_id: r.get(12)?,
                    to_addrs: r.get(13)?,
                    body_text: r.get(14)?,
                    body_html: r.get(15)?,
                    body_loaded: r.get(16)?,
                    attachments: attachments_of(r.get::<_, Option<String>>(17)?.as_deref()),
                    draft_id: r.get(18)?,
                    one_click: r.get::<_, bool>(20)?
                        && r.get::<_, Option<String>>(19)?
                            .as_deref()
                            .and_then(crate::unsubscribe::one_click_url)
                            .is_some(),
                    list_unsubscribe: r.get(19)?,
                    invite: r.get(21)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        // A message kept in several folders (Gmail's INBOX and All Mail, or a copy in Sent) appears once, keeping
        // the requested row id when one copy is `id` and taking the body and parts from whichever copy has them.
        let mut messages: Vec<ThreadMessage> = Vec::with_capacity(raw.len());
        let mut by_mid: HashMap<String, usize> = HashMap::new();
        for m in raw {
            if let Some(mid) = m.message_id.clone() {
                if let Some(&idx) = by_mid.get(&mid) {
                    let existing = &mut messages[idx];
                    if m.row.id == id {
                        existing.row = m.row;
                    }
                    if (!existing.body_loaded && m.body_loaded)
                        || (existing.body_text.is_none() && m.body_text.is_some())
                        || (existing.body_html.is_none() && m.body_html.is_some())
                    {
                        existing.body_text = m.body_text.or(existing.body_text.take());
                        existing.body_html = m.body_html.or(existing.body_html.take());
                        existing.body_loaded |= m.body_loaded;
                    }
                    existing.invite = existing.invite.take().or(m.invite);
                    if existing.attachments.is_empty() && !m.attachments.is_empty() {
                        existing.attachments = m.attachments;
                    }
                    continue;
                }
                by_mid.insert(mid, messages.len());
            }
            messages.push(m);
        }
        Ok(messages)
    }

    /// Search with the search box's language (`query::parse`): words over subject, sender and body as prefixes,
    /// plus filters. Newest first, a page at a time: `before` is the last row of the page shown (idea 107).
    /// Trash, Spam and Drafts are left out unless the query explicitly names a folder (`in:` or `label:`).
    pub fn search(&self, input: &str, before: Option<Cursor>, limit: i64) -> Result<SearchResult> {
        let q = crate::query::parse(input, now());
        if q.is_empty() || limit <= 0 {
            return Ok(SearchResult::default());
        }
        let want = limit as usize;
        let conn = self.reader();
        let mut base_conditions = Vec::new();
        let mut base_values: Vec<Value> = Vec::new();
        if !q.has_folder {
            base_conditions.push(
                "m.folder_id NOT IN (SELECT id FROM folders WHERE role IN ('trash', 'junk', 'drafts'))"
                    .to_string(),
            );
        }
        if !q.fts_not.is_empty() {
            base_conditions
                .push("m.id NOT IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)".to_string());
            base_values.push(Value::Text(q.fts_not.clone()));
        }
        base_conditions.extend(q.conditions);
        base_values.extend(q.params);

        let mut noted_conditions = base_conditions.clone();
        let mut noted_values = base_values.clone();
        if let Some(c) = before {
            noted_conditions.push("(m.date < ? OR (m.date = ? AND m.id < ?))".to_string());
            noted_values.extend([Value::Integer(c.date), Value::Integer(c.date), Value::Integer(c.id)]);
        }
        let noted = self.noted(&conn, &q.words, &noted_conditions, &noted_values, limit + 1)?;

        // Fetch in batches past any duplicate copies (e.g. Gmail's Sent Mail + All Mail) so a page fills up to
        // `limit` unique messages and `has_more` is exact. When paging (`before.is_some()`), also skip a duplicate
        // copy of a message whose newer matching copy already appeared on an earlier page.
        let mut ids_stmt = conn.prepare_cached("SELECT message_id FROM messages WHERE id = ?1")?;
        let mut shown_stmt = if before.is_some() {
            let mut conds = vec![
                "m.account_id = ?".to_string(),
                "m.message_id = ?".to_string(),
                "(m.date > ? OR (m.date = ? AND m.id >= ?))".to_string(),
            ];
            conds.extend(base_conditions.iter().cloned());
            if !q.fts.is_empty() {
                conds.push(
                    "EXISTS (SELECT 1 FROM messages_fts WHERE rowid = m.id AND messages_fts MATCH ?)"
                        .to_string(),
                );
            }
            Some(conn.prepare_cached(&format!(
                "SELECT EXISTS (SELECT 1 FROM messages m WHERE {})",
                conds.join(" AND ")
            ))?)
        } else {
            None
        };
        let mut seen: HashSet<(i64, String)> = HashSet::new();
        let mut kept: Vec<MessageRow> = Vec::with_capacity(want);
        let mut at = before;
        let mut has_more = false;
        loop {
            let need = want.saturating_sub(kept.len());
            let batch = (need + 32).max(33) as i64;
            let mut conditions = base_conditions.clone();
            let mut values = base_values.clone();
            if let Some(c) = at {
                conditions.push("(m.date < ? OR (m.date = ? AND m.id < ?))".to_string());
                values.extend([Value::Integer(c.date), Value::Integer(c.date), Value::Integer(c.id)]);
            }
            let mut raw = None;
            if !q.fts.is_empty() {
                raw = self.newest_matches(&conn, &q.fts, &conditions, &values, batch)?;
                conditions.insert(0, "messages_fts MATCH ?".to_string());
                values.insert(0, Value::Text(q.fts.clone()));
            }
            let raw = match raw {
                Some(rows) => rows,
                None => {
                    let mut sql = format!("SELECT {ROW} FROM messages m");
                    if !q.fts.is_empty() {
                        sql.push_str(" JOIN messages_fts ON messages_fts.rowid = m.id");
                    }
                    sql.push_str(&format!(
                        " WHERE {} ORDER BY m.date DESC, m.id DESC LIMIT ?",
                        conditions.join(" AND ")
                    ));
                    values.push(Value::Integer(batch));
                    let mut stmt = conn.prepare_cached(&sql)?;
                    let rows = stmt
                        .query_map(rusqlite::params_from_iter(values), row)?
                        .collect::<rusqlite::Result<_>>()?;
                    rows
                }
            };
            let raw_exhausted = raw.len() < batch as usize;
            for r in raw {
                at = Some(Cursor { date: r.date, id: r.id });
                let Some(message_id) =
                    ids_stmt.query_row([r.id], |x| x.get::<_, Option<String>>(0)).optional()?
                else {
                    continue;
                };
                if let Some(mid) = message_id {
                    if seen.contains(&(r.account_id, mid.clone())) {
                        continue;
                    }
                    if let (Some(c), Some(stmt)) = (before, shown_stmt.as_mut()) {
                        let mut p = vec![
                            Value::Integer(r.account_id),
                            Value::Text(mid.clone()),
                            Value::Integer(c.date),
                            Value::Integer(c.date),
                            Value::Integer(c.id),
                        ];
                        p.extend(base_values.iter().cloned());
                        if !q.fts.is_empty() {
                            p.push(Value::Text(q.fts.clone()));
                        }
                        if stmt.query_row(rusqlite::params_from_iter(p), |x| x.get::<_, bool>(0))? {
                            seen.insert((r.account_id, mid));
                            continue;
                        }
                    }
                    if kept.len() == want {
                        has_more = true;
                        break;
                    }
                    seen.insert((r.account_id, mid));
                } else if kept.len() == want {
                    has_more = true;
                    break;
                }
                kept.push(r);
            }
            if has_more || raw_exhausted {
                break;
            }
        }
        // Messages whose marks or notes hold the words, among what the words found in the mail itself.
        if !noted.is_empty() {
            let found_ids: HashSet<i64> = kept.iter().map(|r| r.id).collect();
            for r in noted {
                if found_ids.contains(&r.id) {
                    continue;
                }
                let Some(message_id) =
                    ids_stmt.query_row([r.id], |x| x.get::<_, Option<String>>(0)).optional()?
                else {
                    continue;
                };
                if message_id.is_none_or(|m| seen.insert((r.account_id, m))) {
                    kept.push(r);
                }
            }
            kept.sort_by_key(|a| std::cmp::Reverse((a.date, a.id)));
            if kept.len() > want {
                has_more = true;
                kept.truncate(want);
            }
        }
        // Words are only found in bodies that are here; mail older than the download window has headers alone.
        let words = !q.fts.is_empty() || !q.fts_not.is_empty();
        let partial = words
            && conn.query_row(
                if q.has_folder {
                    "SELECT EXISTS (SELECT 1 FROM messages WHERE body_state != 'full')"
                } else {
                    "SELECT EXISTS (SELECT 1 FROM messages m WHERE m.body_state != 'full'
                                    AND m.folder_id NOT IN (SELECT id FROM folders WHERE role IN ('trash', 'junk', 'drafts')))"
                },
                [],
                |r| r.get(0),
            )?;
        // The preview shows where the words are, not how the mail starts (package 17 E). The index keeps no text
        // (contentless), so the top results' bodies are read here; past them the usual preview stays.
        if !q.words.is_empty() {
            let mut body = conn.prepare_cached("SELECT text FROM bodies WHERE message_id = ?1")?;
            for r in kept.iter_mut().take(SNIPPET_ROWS) {
                let text: Option<String> = body.query_row([r.id], |x| x.get(0)).optional()?.flatten();
                if let Some(around) = text.as_deref().and_then(|t| snippet_around(t, &q.words)) {
                    r.snippet = around;
                }
            }
        }
        Ok(SearchResult { rows: kept, partial, has_more })
    }

    /// Filters server-search message ids by the query's non-word conditions (`from:`, `before:`, `has:attachment`,
    /// etc.) and deduplicates by `(account_id, message_id)`, newest first.
    pub fn filter_search_ids(&self, input: &str, ids: &[i64]) -> Result<Vec<MessageRow>> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let q = crate::query::parse(input, now());
        let conn = self.reader();
        let id_json = serde_json::to_string(ids)?;
        let mut conditions = vec!["m.id IN (SELECT value FROM json_each(?))".to_string()];
        let mut values: Vec<Value> = vec![Value::Text(id_json)];
        if !q.has_folder {
            conditions.push(
                "m.folder_id NOT IN (SELECT id FROM folders WHERE role IN ('trash', 'junk', 'drafts'))"
                    .to_string(),
            );
        }
        if !q.fts_not.is_empty() {
            conditions
                .push("m.id NOT IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)".to_string());
            values.push(Value::Text(q.fts_not));
        }
        conditions.extend(q.conditions);
        values.extend(q.params);
        let sql = format!(
            "SELECT {ROW}, m.message_id FROM messages m WHERE {} ORDER BY m.date DESC, m.id DESC",
            conditions.join(" AND ")
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows: Vec<(MessageRow, Option<String>)> = stmt
            .query_map(rusqlite::params_from_iter(values), |r| Ok((row(r)?, r.get(12)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut seen = HashSet::new();
        let mut kept = Vec::with_capacity(rows.len());
        for (r, mid) in rows {
            if mid.is_none_or(|m| seen.insert((r.account_id, m))) {
                kept.push(r);
            }
        }
        Ok(kept)
    }

    /// How many messages a search finds in all, counting a message kept in several folders once (idea 107). Asked
    /// for apart from the search, and only when its first page is full, so the page never waits on the count.
    pub fn search_count(&self, input: &str) -> Result<i64> {
        let q = crate::query::parse(input, now());
        if q.is_empty() {
            return Ok(0);
        }
        let mut conditions = Vec::new();
        let mut values: Vec<Value> = Vec::new();
        let mut sql =
            "SELECT COUNT(DISTINCT COALESCE(m.message_id, '#' || m.id)) FROM messages m".to_string();
        if !q.has_folder {
            conditions.push(
                "m.folder_id NOT IN (SELECT id FROM folders WHERE role IN ('trash', 'junk', 'drafts'))"
                    .to_string(),
            );
        }
        if !q.fts.is_empty() {
            sql.push_str(" JOIN messages_fts ON messages_fts.rowid = m.id");
            conditions.push("messages_fts MATCH ?".to_string());
            values.push(Value::Text(q.fts.clone()));
        }
        if !q.fts_not.is_empty() {
            conditions
                .push("m.id NOT IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)".to_string());
            values.push(Value::Text(q.fts_not.clone()));
        }
        conditions.extend(q.conditions);
        values.extend(q.params);
        if !conditions.is_empty() {
            sql.push_str(&format!(" WHERE {}", conditions.join(" AND ")));
        }
        Ok(self.reader().query_row(&sql, rusqlite::params_from_iter(values), |r| r.get(0))?)
    }

    /// Messages with a mark or note that holds every word (as typed, any case), and that pass the filters. Empty
    /// without words, or when the words are joined with OR.
    pub(super) fn noted(
        &self,
        conn: &Connection,
        words: &[String],
        conditions: &[String],
        values: &[Value],
        limit: i64,
    ) -> Result<Vec<MessageRow>> {
        if words.is_empty() {
            return Ok(Vec::new());
        }
        let found = vec!["instr(lower(k.text || ' ' || k.note), ?) > 0"; words.len()].join(" AND ");
        let mut wheres = vec![format!(
            "m.id IN (SELECT x.id FROM marks k JOIN messages x
                      ON x.account_id = k.account_id AND COALESCE(x.message_id, '#' || x.id) = k.message_key
                      WHERE {found})"
        )];
        wheres.extend(conditions.iter().cloned());
        let mut all: Vec<Value> = words.iter().map(|w| Value::Text(w.to_lowercase())).collect();
        all.extend(values.iter().cloned());
        all.push(Value::Integer(limit));
        let mut stmt = conn.prepare(&format!(
            "SELECT {ROW} FROM messages m WHERE {} ORDER BY m.date DESC, m.id DESC LIMIT ?",
            wheres.join(" AND ")
        ))?;
        let rows = stmt.query_map(rusqlite::params_from_iter(all), row)?.collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }

    /// Search words found in much of the mailbox. Joining every match and sorting them by date took 70 ms when a
    /// word was in most messages. Instead this takes the newest `window` messages that pass the filters (the date
    /// index), and the word's matches in their id range (the FTS index, without reading the rest). Mail arrives
    /// in batches, so the newest messages sit in a narrow id range. With `limit` hits the window holds the answer,
    /// since everything newer is in it; otherwise it grows. `None` when the word is rare: then sorting its few
    /// matches is quicker.
    pub(super) fn newest_matches(
        &self,
        conn: &Connection,
        fts: &str,
        conditions: &[String],
        values: &[Value],
        limit: i64,
    ) -> Result<Option<Vec<MessageRow>>> {
        let mut sql = "SELECT m.id FROM messages m INDEXED BY messages_date".to_string();
        if !conditions.is_empty() {
            sql.push_str(&format!(" WHERE {}", conditions.join(" AND ")));
        }
        sql.push_str(" ORDER BY m.date DESC, m.id DESC LIMIT ?");
        let mut walk = conn.prepare_cached(&sql)?;
        let mut matching = conn.prepare_cached(
            "SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?1 AND rowid BETWEEN ?2 AND ?3",
        )?;
        let mut window = (limit * 2).max(200);
        let ids = loop {
            let mut walked = values.to_vec();
            walked.push(Value::Integer(window));
            let newest: Vec<i64> = walk
                .query_map(rusqlite::params_from_iter(walked), |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            let (Some(lo), Some(hi)) = (newest.iter().min(), newest.iter().max()) else {
                return Ok(Some(Vec::new()));
            };
            let found: HashSet<i64> =
                matching.query_map(params![fts, lo, hi], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            let hits: Vec<i64> =
                newest.iter().copied().filter(|id| found.contains(id)).take(limit as usize).collect();
            let got = hits.len() as i64;
            if got >= limit || (newest.len() as i64) < window {
                break hits;
            }
            // Under one in eight: few enough matches to sort them all.
            if got * 8 < limit {
                return Ok(None);
            }
            window = (window * limit / got * 5 / 4).max(window * 2);
        };
        let mut one = conn.prepare_cached(&format!("SELECT {ROW} FROM messages m WHERE m.id = ?"))?;
        let mut rows = Vec::with_capacity(ids.len());
        for id in &ids {
            if let Some(r) = one.query_row([id], row).optional()? {
                rows.push(r);
            }
        }
        Ok(Some(rows))
    }
}

/// Saves a draft inside the caller's transaction: `save_draft`, and turning a refused send back into a draft, which
/// must drop the send in the same step or neither.
fn write_draft(
    tx: &rusqlite::Transaction,
    id: Option<i64>,
    account_id: i64,
    mut draft: Draft,
    upload_now: bool,
) -> Result<i64> {
    let existing: Option<String> = match id {
        Some(id) => {
            tx.query_row("SELECT payload FROM drafts WHERE id = ?1", [id], |r| r.get(0)).optional()?
        }
        None => None,
    };
    if let Some(payload) = &existing {
        draft.message_id = serde_json::from_str::<Draft>(payload)?.message_id;
    }
    if draft.message_id.is_none() {
        let email: String =
            tx.query_row("SELECT email FROM accounts WHERE id = ?1", [account_id], |r| r.get(0))?;
        draft.message_id =
            Some(crate::smtp::new_message_id(email.rsplit_once('@').map_or("localhost", |p| p.1))?);
    }
    let bare = bare_id(draft.message_id.as_deref().unwrap_or_default());
    let payload = serde_json::to_string(&draft)?;
    let id = match (id, existing) {
        (Some(id), Some(_)) => {
            tx.execute(
                "UPDATE drafts SET payload = ?2, updated_at = ?3, upload_now = upload_now OR ?4, version = version + 1,
                                   discarded_at = NULL, sent_at = NULL
                 WHERE id = ?1",
                params![id, payload, now(), upload_now],
            )?;
            id
        }
        _ => {
            tx.execute(
                "INSERT INTO drafts (account_id, message_id, payload, updated_at, upload_now) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![account_id, bare, payload, now(), upload_now],
            )?;
            tx.last_insert_rowid()
        }
    };
    mirror_draft(tx, account_id, &draft)?;
    Ok(id)
}
