//! What leads a search's results (docs/design/ui.md §4.1a): the few mails that match best, and the people, files and
//! labels among the matches. Read after the results are on screen, on a reader of its own, so it never delays them.

use super::*;

/// Best matches shown.
const BEST: usize = 3;
/// A word in more mail than this is ranked over its newest matches only: scoring takes about 2 µs a mail.
const RANKED: i64 = 20_000;
/// The people and labels are counted over at most this many of the newest matches.
const COUNTED: i64 = 4_000;

impl Store {
    /// The best matches of a search and what its matches have in common. Empty without words: filters alone rank
    /// nothing.
    pub fn search_best(&self, input: &str) -> Result<SearchBest> {
        let q = crate::query::parse(input, now());
        if q.fts.is_empty() {
            return Ok(SearchBest::default());
        }
        let conn = self.reader();
        let mut conditions = vec!["messages_fts MATCH ?".to_string(), "messages_fts.rowid >= ?".to_string()];
        if !q.has_folder {
            conditions.push(
                "m.folder_id NOT IN (SELECT id FROM folders WHERE role IN ('trash', 'junk', 'drafts'))"
                    .to_string(),
            );
        }
        let mut rest: Vec<Value> = Vec::new();
        if !q.fts_not.is_empty() {
            conditions
                .push("m.id NOT IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)".to_string());
            rest.push(Value::Text(q.fts_not.clone()));
        }
        conditions.extend(q.conditions.clone());
        rest.extend(q.params.clone());
        let conditions = conditions.join(" AND ");
        let values = |from: i64| {
            let mut v = vec![Value::Text(q.fts.clone()), Value::Integer(from)];
            v.extend(rest.iter().cloned());
            v
        };
        // The lowest id that keeps `n` matches: mail arrives in order, near enough.
        let from = |n: i64| -> Result<Option<i64>> {
            Ok(conn
                .prepare_cached(
                    "SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?1 ORDER BY rowid DESC LIMIT 1 OFFSET ?2",
                )?
                .query_row(params![q.fts, n], |r| r.get(0))
                .optional()?)
        };

        // Words in the subject count most, then the sender's name. A person's mail goes before a newsletter's, and
        // what was starred or carries files before what only mentions the words. bm25 is lower for a better match.
        let mut stmt = conn.prepare(&format!(
            "SELECT {ROW}, m.message_id FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid
             WHERE {conditions}
             ORDER BY bm25(messages_fts, 10.0, 5.0, 2.0, 1.0)
                      * (CASE WHEN m.bulk THEN 1.0 ELSE 1.4 END)
                      * (CASE WHEN m.flagged THEN 1.3 ELSE 1.0 END)
                      * (CASE WHEN m.has_attachments THEN 1.2 ELSE 1.0 END), m.date DESC
             LIMIT 40"
        ))?;
        let ranked = stmt
            .query_map(rusqlite::params_from_iter(values(from(RANKED)?.unwrap_or(0))), |r| {
                Ok((row(r)?, r.get::<_, Option<String>>(12)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        // One a conversation, and a mail kept in two folders once.
        let mut threads = HashSet::new();
        let mut copies = HashSet::new();
        let mut rows: Vec<MessageRow> = Vec::new();
        for (r, mid) in ranked {
            if rows.len() == BEST {
                break;
            }
            let new_copy = mid.is_none_or(|m| copies.insert((r.account_id, m)));
            if new_copy && threads.insert((r.account_id, r.thread_id.clone())) {
                rows.push(r);
            }
        }
        if !q.words.is_empty() {
            let mut body = conn.prepare_cached("SELECT text FROM bodies WHERE message_id = ?1")?;
            for r in rows.iter_mut() {
                let text: Option<String> = body.query_row([r.id], |x| x.get(0)).optional()?.flatten();
                if let Some(around) = text.as_deref().and_then(|t| drafts::snippet_around(t, &q.words)) {
                    r.snippet = around;
                }
            }
        }

        let counted = from(COUNTED)?;
        let hits = format!(
            "WITH hits AS MATERIALIZED (
                 SELECT m.id, m.account_id, m.message_id, m.folder_id, m.from_name, lower(m.from_addr) AS addr,
                        m.account_id || ':' || m.thread_id AS thread, m.date
                 FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid WHERE {conditions})"
        );
        let person: Option<SearchPerson> = conn
            .prepare(&format!(
                // A bare from_name beside max(date) is the newest mail's: the name they go by now.
                "{hits} SELECT h.from_name, h.addr, count(DISTINCT h.thread) AS n, max(h.date) FROM hits h
                 WHERE h.addr <> '' AND h.addr NOT IN (SELECT lower(email) FROM accounts)
                 GROUP BY h.addr HAVING n > 1 ORDER BY n DESC, max(h.date) DESC LIMIT 1"
            ))?
            .query_row(rusqlite::params_from_iter(values(counted.unwrap_or(0))), |r| {
                Ok(SearchPerson { name: r.get(0)?, email: r.get(1)?, count: r.get(2)? })
            })
            .optional()?;
        let label: Option<SearchLabel> = conn
            .prepare(&format!(
                "{hits} SELECT f.name, count(DISTINCT h.thread) AS n FROM (
                     SELECT thread, folder_id FROM hits
                     UNION ALL
                     SELECT h.thread, l.folder_id FROM hits h JOIN message_labels l ON l.message_id = h.message_id
                 ) h JOIN folders f ON f.id = h.folder_id
                 WHERE f.role IN ('label', 'other') GROUP BY lower(f.name) HAVING n > 1 ORDER BY n DESC LIMIT 1"
            ))?
            .query_row(rusqlite::params_from_iter(values(counted.unwrap_or(0))), |r| {
                Ok(SearchLabel { name: r.get(0)?, count: r.get(1)? })
            })
            .optional()?;
        // Files by their name, wherever they are: the mail around one often says something else.
        let files = match q.words.as_slice() {
            [] => 0,
            words => {
                let named = crate::query::parse(
                    &words.iter().map(|w| format!("filename:\"{w}\"")).collect::<Vec<_>>().join(" "),
                    now(),
                );
                conn.prepare(&format!(
                    "SELECT count(DISTINCT COALESCE(m.message_id, '#' || m.id)) FROM messages m
                     WHERE m.folder_id NOT IN (SELECT id FROM folders WHERE role IN ('trash', 'junk', 'drafts'))
                       AND {}",
                    named.conditions.join(" AND ")
                ))?
                .query_row(rusqlite::params_from_iter(named.params), |r| r.get(0))?
            }
        };
        Ok(SearchBest { rows, person, label, files, more: counted.is_some() })
    }
}
