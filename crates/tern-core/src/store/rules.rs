//! "From now on" (docs/design/ui.md §4.8): rules made from one mail, that sort mail as it comes in. A rule moves,
//! marks or stars through the outbox like the person would, so the server and other mail apps see the same. The
//! first rule that fits a mail is the only one that acts on it, and it acts once: a mail the person puts back in the
//! inbox, here or on their phone, stays there.

use super::*;

/// How far back "it would have caught" looks.
const LOOK_BACK: i64 = 365 * 86_400;
/// Mails the dialog lists; the count goes on past them.
const SAMPLES: usize = 100;

/// What a rule is tried on.
struct Tried {
    from: String,
    to: String,
    subject: String,
    attachment: bool,
}

impl Rule {
    fn fits(&self, m: &Tried) -> bool {
        let from = m.from.to_lowercase();
        let sender = self.from.to_lowercase();
        let word = self.subject.to_lowercase();
        let to = self.to.to_lowercase();
        (sender.is_empty() || if sender.starts_with('@') { from.ends_with(&sender) } else { from == sender })
            // Every word, in any order: "tickets rail" finds "Rail tickets for Friday".
            && word.split_whitespace().all(|w| m.subject.to_lowercase().contains(w))
            && (to.is_empty() || m.to.to_lowercase().split(',').any(|a| a.trim() == to))
            && (!self.attachment || m.attachment)
    }

    /// A rule must say which mail it means and do something to it.
    fn check(&self) -> Result<()> {
        if self.from.trim().is_empty() && self.subject.trim().is_empty() && self.to.trim().is_empty() {
            bail!("Say who the mail is from, or a word in its subject");
        }
        if matches!(self.place, RulePlace::Inbox) && !self.read && !self.star {
            bail!("This rule would leave the mail as it is");
        }
        Ok(())
    }
}

const TRIED: &str = "m.from_addr, m.to_addrs || ',' || m.cc_addrs, m.subject, m.has_attachments";

fn tried(r: &Row, at: usize) -> rusqlite::Result<Tried> {
    Ok(Tried {
        from: r.get(at)?,
        to: r.get::<_, Option<String>>(at + 1)?.unwrap_or_default(),
        subject: r.get(at + 2)?,
        attachment: r.get(at + 3)?,
    })
}

impl Store {
    /// Every rule, in the order they are tried.
    pub fn rules(&self) -> Result<Vec<Rule>> {
        let conn = self.conn();
        let mut stmt = conn.prepare_cached("SELECT id, account_id, created, rule FROM rules ORDER BY id")?;
        let rows: Vec<(i64, i64, i64, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
            .collect::<rusqlite::Result<_>>()?;
        rows.into_iter()
            .map(|(id, account_id, created, rule)| {
                Ok(Rule { id, account_id, created, ..serde_json::from_str(&rule)? })
            })
            .collect()
    }

    /// Turns a rule on for mail that arrives from `now` on, and returns its id.
    pub fn add_rule(&self, rule: &Rule, now: i64) -> Result<i64> {
        rule.check()?;
        let conn = self.conn();
        conn.execute(
            "INSERT INTO rules (account_id, created, rule) VALUES (?1, ?2, ?3)",
            params![rule.account_id, now, serde_json::to_string(rule)?],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn remove_rule(&self, id: i64) -> Result<()> {
        self.conn().execute("DELETE FROM rules WHERE id = ?1", [id])?;
        Ok(())
    }

    /// What a rule would have caught in the last year: how many, the newest of them, and which are still in the
    /// inbox. Mail the person sent, threw away or that is spam is not counted.
    pub fn try_rule(&self, rule: &Rule, now: i64) -> Result<RuleCatch> {
        let mut out = RuleCatch::default();
        if rule.check().is_err()
            && rule.from.is_empty()
            && rule.subject.trim().is_empty()
            && rule.to.is_empty()
        {
            return Ok(out);
        }
        let conn = self.reader();
        // The index on the sender carries most rules; one without a sender reads the year's subjects.
        let exact = !rule.from.is_empty() && !rule.from.starts_with('@');
        let mut stmt = conn.prepare(&format!(
            "SELECT {ROW}, {TRIED}, f.role, m.message_id FROM messages m JOIN folders f ON f.id = m.folder_id
             WHERE m.account_id = ?1 AND m.date >= ?2 AND {}
               AND f.role NOT IN ('sent', 'drafts', 'trash', 'junk')
             ORDER BY m.date DESC, m.id DESC",
            if exact { "m.from_addr = ?3 COLLATE NOCASE" } else { "?3 = ?3" }
        ))?;
        let mut rows = stmt.query(params![rule.account_id, now - LOOK_BACK, rule.from])?;
        // On Gmail a mail is in the inbox and in All Mail: one mail, counted once.
        let mut counted: HashSet<String> = HashSet::new();
        while let Some(r) = rows.next()? {
            if !rule.fits(&tried(r, 12)?) {
                continue;
            }
            let m = row(r)?;
            if r.get::<_, String>(16)? == "inbox" {
                out.inbox.push(m.id);
            }
            if let Some(mid) = r.get::<_, Option<String>>(17)? {
                if !counted.insert(mid) {
                    continue;
                }
            }
            out.count += 1;
            out.since = Some(m.date);
            if out.newest.len() < SAMPLES {
                out.newest.push(m);
            }
        }
        Ok(out)
    }

    /// Does what the rule says to these messages, as one change that can be undone with its token.
    pub fn apply_rule(&self, rule: &Rule, ids: &[i64], delay: i64) -> Result<Applied> {
        let mut all = Applied { token: Vec::new(), accounts: Vec::new(), drafts: Vec::new() };
        let mut add = |a: Applied| {
            all.token.extend(a.token);
            for account in a.accounts {
                if !all.accounts.contains(&account) {
                    all.accounts.push(account);
                }
            }
        };
        if rule.read {
            add(self.apply(ids, Action::MarkRead, delay)?);
        }
        if rule.star {
            add(self.apply(ids, Action::Star, delay)?);
        }
        match &rule.place {
            RulePlace::Inbox => {}
            RulePlace::Archive => add(self.apply(ids, Action::Archive, delay)?),
            RulePlace::Folder(name) => match self.rule_folder(rule.account_id, name)? {
                Some((label, role)) if role == "label" => {
                    // On what All Mail already holds; a mail that just came in is labelled when it arrives there.
                    add(self.label(ids, label, true, delay)?);
                    add(self.apply(ids, Action::Archive, delay)?);
                }
                Some((folder, _)) => add(self.apply(ids, Action::MoveTo(folder), delay)?),
                None => bail!("The folder {name} is gone"),
            },
        }
        Ok(all)
    }

    fn rule_folder(&self, account_id: i64, name: &str) -> Result<Option<(i64, String)>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT id, role FROM folders WHERE account_id = ?1 AND name = ?2",
                params![account_id, name],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?)
    }

    /// Runs the account's rules over messages that just came into a folder (`insert_messages` names them). Only mail
    /// that arrived after a rule was made is its business: a first sync brings years of older mail through here.
    /// A Gmail label is put on in All Mail, where every mail also arrives; the inbox copy is archived.
    pub fn run_rules(&self, account_id: i64, folder_id: i64, new: &[i64]) -> Result<bool> {
        if new.is_empty() {
            return Ok(false);
        }
        let rules: Vec<Rule> = self.rules()?.into_iter().filter(|r| r.account_id == account_id).collect();
        if rules.is_empty() {
            return Ok(false);
        }
        let mut work: Vec<(usize, i64, Option<String>)> = Vec::new();
        let role: String = {
            let conn = self.conn();
            let role: String =
                conn.query_row("SELECT role FROM folders WHERE id = ?1", [folder_id], |r| r.get(0))?;
            if role != "inbox" && role != "all" {
                return Ok(false);
            }
            let mut stmt = conn.prepare_cached(&format!(
                "SELECT m.date, m.message_id, {TRIED} FROM messages m
                 WHERE m.id = ?1 AND m.folder_id = ?2 AND m.uid IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM rules_done d WHERE d.account_id = m.account_id
                                     AND d.message_id = m.message_id AND d.role = ?3)"
            ))?;
            for id in new {
                let found = stmt
                    .query_row(params![id, folder_id, role], |r| {
                        Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?, tried(r, 2)?))
                    })
                    .optional()?;
                let Some((date, message_id, m)) = found else { continue };
                if let Some(i) = rules.iter().position(|r| date >= r.created && r.fits(&m)) {
                    work.push((i, *id, message_id));
                }
            }
            role
        };
        let mut did = false;
        for (i, rule) in rules.iter().enumerate() {
            let hit: Vec<&(usize, i64, Option<String>)> = work.iter().filter(|w| w.0 == i).collect();
            if hit.is_empty() {
                continue;
            }
            let ids: Vec<i64> = hit.iter().map(|w| w.1).collect();
            let done = if role == "inbox" {
                self.apply_rule(rule, &ids, 0).map(|_| ())
            } else {
                self.label_by(rule, &ids)
            };
            // A folder that is gone leaves the mail in the inbox, where it is seen. It must not stop the sync.
            if let Err(e) = done {
                log::warn!("account {account_id}: a rule could not run: {e:#}");
                continue;
            }
            did = true;
            let conn = self.conn();
            let mut note = conn.prepare_cached(
                "INSERT OR IGNORE INTO rules_done (account_id, message_id, role) VALUES (?1, ?2, ?3)",
            )?;
            for w in hit {
                if let Some(mid) = &w.2 {
                    note.execute(params![account_id, mid, role])?;
                }
            }
        }
        Ok(did)
    }

    fn label_by(&self, rule: &Rule, ids: &[i64]) -> Result<()> {
        if let RulePlace::Folder(name) = &rule.place {
            if let Some((label, role)) = self.rule_folder(rule.account_id, name)? {
                if role == "label" {
                    self.label(ids, label, true, 0)?;
                }
            }
        }
        Ok(())
    }
}
