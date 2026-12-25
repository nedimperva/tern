//! The search box's language, turned into an FTS5 match and SQL conditions on `messages m`.
//!
//! Plain words match subject, sender and body as prefixes ("inv acme" finds "Invoice from ACME"); `"exact phrase"`
//! matches as written; `OR` between words takes either. Filters narrow by fields: `from:` `to:` `cc:` `subject:`
//! (`me` means the account's own address), `with:` anyone the mail went to or came from,
//! `is:unread|read|starred|unstarred|marked|snoozed`,
//! `has:attachment|note`, `filename:` (an attached file's name),
//! `in:inbox|archive|sent|drafts|trash|spam|<folder>` (`label:` is the same), `before:`/`after:` a date
//! (YYYY-MM-DD, from local midnight), `newer_than:`/`older_than:` 3d 2w 6m 1y, `larger:`/`smaller:` 500k 5m. A leading `-` excludes.
//! Anything that is not a known filter is searched as text, so a mistyped filter still finds something.

use rusqlite::types::Value;

/// A parsed query: the FTS5 expression for the words (empty if none) and SQL conditions with their parameters.
#[derive(Debug, Default, PartialEq)]
pub struct Query {
    /// For `messages_fts MATCH`; empty when the query has no words to look for.
    pub fts: String,
    /// Words to leave out, as one FTS5 expression for `m.id NOT IN (… MATCH ?)`; empty if none.
    pub fts_not: String,
    /// The words as typed (phrases whole), for looking in marks and notes too; empty when OR joins any.
    pub words: Vec<String>,
    /// Conditions ANDed together, each with `?` placeholders filled from `params` in order.
    pub conditions: Vec<String>,
    pub params: Vec<Value>,
    /// True when the query explicitly names a folder (`in:` or `label:`, not negated), so Trash/Spam/Drafts are
    /// not excluded automatically.
    pub has_folder: bool,
}

impl Query {
    /// Whether anything at all narrows the search; an empty query finds nothing rather than everything.
    pub fn is_empty(&self) -> bool {
        self.fts.is_empty() && self.fts_not.is_empty() && self.conditions.is_empty()
    }
}

/// Splits on spaces, keeping `"quoted parts"` (also after `key:` or `-`) together. Quotes are kept in the token.
fn tokens(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    for ch in input.chars() {
        match ch {
            '"' => {
                quoted = !quoted;
                current.push(ch);
            }
            c if c.is_whitespace() && !quoted => {
                if !current.is_empty() {
                    out.push(std::mem::take(&mut current));
                }
            }
            c => current.push(c),
        }
    }
    if !current.is_empty() {
        out.push(current);
    }
    out
}

/// A token's text without its quotes.
fn unquote(s: &str) -> String {
    s.replace('"', "")
}

/// One word or phrase for FTS5: a phrase is matched as written, a word as a prefix. None when nothing is left.
fn fts_term(token: &str) -> Option<String> {
    let phrase = token.starts_with('"');
    let text = unquote(token);
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    let escaped = text.replace('"', "\"\"");
    Some(if phrase { format!("\"{escaped}\"") } else { format!("\"{escaped}\"*") })
}

/// `7d`, `2w`, `6m`, `1y` in seconds.
fn duration(s: &str) -> Option<i64> {
    let mut chars = s.chars();
    let unit = chars.next_back()?;
    let n: i64 = chars.as_str().parse().ok()?;
    let day = 86_400i64;
    let factor = match unit.to_ascii_lowercase() {
        'd' => day,
        'w' => 7 * day,
        'm' => 30 * day,
        'y' => 365 * day,
        _ => return None,
    };
    n.checked_mul(factor)
}

/// `500k`, `5m`, `1g` or plain bytes.
fn bytes(s: &str) -> Option<i64> {
    let lower = s.to_ascii_lowercase();
    let (n, scale) = match lower.chars().last()? {
        'k' => (&lower[..lower.len() - 1], 1_000.0),
        'm' => (&lower[..lower.len() - 1], 1_000_000.0),
        'g' => (&lower[..lower.len() - 1], 1_000_000_000.0),
        _ => (lower.as_str(), 1.0),
    };
    let n: f64 = n.parse().ok()?;
    let product = n * scale;
    (product.is_finite() && product >= 0.0 && product <= i64::MAX as f64).then_some(product as i64)
}

/// `YYYY-MM-DD` (or `YYYY/MM/DD`) as Unix seconds at midnight UTC.
fn date(s: &str) -> Option<i64> {
    let mut parts = s.split(['-', '/']).map(|p| p.parse::<i64>().ok());
    let (y, m, d) = (parts.next()??, parts.next()??, parts.next()??);
    if parts.next().is_some() || !(1..=9999).contains(&y) || !(1..=12).contains(&m) || !(1..=31).contains(&d)
    {
        return None;
    }
    // Days from 1970-01-01 to the civil date (Howard Hinnant's algorithm).
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    (era * 146_097 + doe - 719_468).checked_mul(86_400)
}

/// The folder role a word in `in:` stands for, where it is one.
fn role(word: &str) -> Option<&'static str> {
    Some(match word {
        "inbox" => "inbox",
        "archive" | "archived" | "done" => "archive",
        "sent" => "sent",
        "drafts" | "draft" => "drafts",
        "trash" | "deleted" | "bin" => "trash",
        "spam" | "junk" => "junk",
        _ => return None,
    })
}

/// A condition on the address (or name) fields: `me` is the account's own address.
fn address(columns: &[&str], value: &str, q: &mut Vec<Value>) -> String {
    if value.eq_ignore_ascii_case("me") {
        let any: Vec<String> = columns
            .iter()
            .map(|c| {
                format!("instr(lower({c}), (SELECT lower(email) FROM accounts WHERE id = m.account_id)) > 0")
            })
            .collect();
        return format!("({})", any.join(" OR "));
    }
    let any: Vec<String> = columns
        .iter()
        .map(|c| {
            q.push(Value::Text(value.to_lowercase()));
            format!("instr(lower({c}), ?) > 0")
        })
        .collect();
    format!("({})", any.join(" OR "))
}

// Marked in Tern (reading marks and notes), on this message or another copy of it.
const MARKED: &str = "EXISTS (SELECT 1 FROM marks k WHERE k.account_id = m.account_id
                               AND k.message_key = COALESCE(m.message_id, '#' || m.id))";
// A mark with a note written on it.
const NOTED: &str = "EXISTS (SELECT 1 FROM marks k WHERE k.account_id = m.account_id
                              AND k.message_key = COALESCE(m.message_id, '#' || m.id) AND k.note <> '')";

/// The SQL for one filter, or None when `key:value` is not a filter (then it is searched as text).
fn filter(key: &str, value: &str, now: i64, midnight: fn(i64) -> i64, q: &mut Vec<Value>) -> Option<String> {
    let lower = value.to_lowercase();
    let mut push = |v: Value| q.push(v);
    Some(match key {
        "from" => address(&["m.from_addr", "m.from_name"], value, q),
        "to" => address(&["m.to_addrs"], value, q),
        "cc" => address(&["m.cc_addrs"], value, q),
        // Both ways: what they wrote and what they were sent.
        "with" => address(&["m.from_addr", "m.from_name", "m.to_addrs", "m.cc_addrs"], value, q),
        "subject" => {
            push(Value::Text(lower));
            "instr(lower(m.subject), ?) > 0".into()
        }
        // An attached file's name.
        "filename" => {
            push(Value::Text(lower));
            "(m.has_attachments = 1 AND EXISTS (SELECT 1 FROM json_each(m.parts) p
                WHERE json_extract(p.value, '$.attachment') AND instr(lower(json_extract(p.value, '$.name')), ?) > 0))"
                .into()
        }
        "is" => match lower.as_str() {
            "unread" => "m.seen = 0".into(),
            "read" => "m.seen = 1".into(),
            "starred" | "flagged" => "m.flagged = 1".into(),
            "unstarred" => "m.flagged = 0".into(),
            // Marked in Tern (reading marks and notes), on this message or another copy of it.
            "marked" => MARKED.into(),
            "noted" => NOTED.into(),
            // Snoozed is the conversation's, not the message's: every message in it counts.
            "snoozed" => "EXISTS (SELECT 1 FROM reminders r WHERE r.account_id = m.account_id
                                  AND r.thread_id = m.thread_id AND r.kind = 'snooze')"
                .into(),
            _ => return None,
        },
        "has" => match lower.as_str() {
            "attachment" | "attachments" | "file" | "files" => "m.has_attachments = 1".into(),
            "mark" | "marks" => MARKED.into(),
            "note" | "notes" => NOTED.into(),
            _ => return None,
        },
        "in" | "label" => {
            if let Some(role) = role(&lower) {
                push(Value::Text(role.into()));
                if role == "archive" {
                    // Gmail has no Archive folder: archived mail is what All Mail holds outside the inbox.
                    "(m.folder_id IN (SELECT id FROM folders WHERE role = ?)
                      OR (m.folder_id IN (SELECT id FROM folders WHERE role = 'all')
                          AND NOT EXISTS (SELECT 1 FROM messages i JOIN folders fi ON fi.id = i.folder_id
                                          WHERE fi.role = 'inbox' AND i.account_id = m.account_id
                                            AND i.message_id = m.message_id)))"
                        .into()
                } else {
                    "m.folder_id IN (SELECT id FROM folders WHERE role = ?)".into()
                }
            } else {
                push(Value::Text(lower.clone()));
                push(Value::Text(lower));
                "(m.folder_id IN (SELECT id FROM folders WHERE lower(name) = ?)
                  OR EXISTS (SELECT 1 FROM message_labels l JOIN folders f ON f.id = l.folder_id
                             WHERE f.account_id = m.account_id AND l.message_id = m.message_id AND lower(f.name) = ?))"
                    .into()
            }
        }
        "before" => {
            push(Value::Integer(midnight(date(value)?)));
            "m.date < ?".into()
        }
        "after" => {
            push(Value::Integer(midnight(date(value)?)));
            "m.date >= ?".into()
        }
        "newer_than" | "newer" => {
            push(Value::Integer(now.checked_sub(duration(value)?)?));
            "m.date >= ?".into()
        }
        "older_than" | "older" => {
            push(Value::Integer(now.checked_sub(duration(value)?)?));
            "m.date < ?".into()
        }
        "larger" => {
            push(Value::Integer(bytes(value)?));
            "m.size > ?".into()
        }
        "smaller" => {
            push(Value::Integer(bytes(value)?));
            "m.size < ?".into()
        }
        _ => return None,
    })
}

/// Parses what was typed in the search box. `now` is Unix seconds, for `newer_than:` and `older_than:`.
pub fn parse(input: &str, now: i64) -> Query {
    parse_in(input, now, local_midnight)
}

/// The start of a day in the person's time zone; the day comes in as Unix seconds at midnight UTC. "before:
/// 2026-10-15" typed in Sarajevo means before that day began there, not two hours later.
fn local_midnight(utc: i64) -> i64 {
    use chrono::{Local, TimeZone};
    let Some(day) = chrono::DateTime::from_timestamp(utc, 0).map(|d| d.naive_utc()) else { return utc };
    match Local.from_local_datetime(&day).earliest() {
        Some(t) => t.timestamp(),
        // A zone whose clocks skip midnight that day: the offset of the moment is near enough.
        None => utc - i64::from(Local.offset_from_utc_datetime(&day).local_minus_utc()),
    }
}

/// `parse` with the time zone given, for tests.
fn parse_in(input: &str, now: i64, midnight: fn(i64) -> i64) -> Query {
    let mut query = Query::default();
    let mut words: Vec<String> = Vec::new();
    let mut not_words: Vec<String> = Vec::new();
    let mut or_next = false;
    let mut any_or = false;
    for token in tokens(input) {
        if token == "OR" {
            or_next = !words.is_empty();
            any_or |= or_next;
            continue;
        }
        let (negated, body) = match token.strip_prefix('-') {
            Some(rest) if !rest.is_empty() => (true, rest),
            _ => (false, token.as_str()),
        };
        if let Some((key, value)) = body.split_once(':') {
            let value = unquote(value);
            let mut params = Vec::new();
            if !value.is_empty() {
                let lower_key = key.to_ascii_lowercase();
                if let Some(sql) = filter(&lower_key, &value, now, midnight, &mut params) {
                    if !negated && matches!(lower_key.as_str(), "in" | "label") {
                        query.has_folder = true;
                    }
                    query.conditions.push(if negated { format!("NOT {sql}") } else { sql });
                    query.params.extend(params);
                    or_next = false;
                    continue;
                }
            }
        }
        let Some(term) = fts_term(body) else { continue };
        if negated {
            not_words.push(term);
            continue;
        }
        query.words.push(unquote(body).trim().to_string());
        if or_next {
            let last = words.pop().expect("OR follows a word");
            words.push(format!("({last} OR {term})"));
            or_next = false;
        } else {
            words.push(term);
        }
    }
    if any_or {
        query.words.clear();
    }
    query.fts = words.join(" AND ");
    query.fts_not = not_words.join(" OR ");
    query
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_are_prefixes_and_phrases_are_exact() {
        assert_eq!(parse("inv acme", 0).fts, "\"inv\"* AND \"acme\"*");
        assert_eq!(parse("\"quarterly report\" q3", 0).fts, "\"quarterly report\" AND \"q3\"*");
        assert_eq!(parse("lunch OR dinner friday", 0).fts, "(\"lunch\"* OR \"dinner\"*) AND \"friday\"*");
        assert!(parse("\"", 0).is_empty());
        assert!(parse("   ", 0).is_empty());
    }

    #[test]
    fn filters_become_conditions() {
        let q = parse("from:ada is:unread has:attachment in:sent", 0);
        assert!(q.fts.is_empty());
        assert_eq!(q.conditions.len(), 4);
        assert_eq!(
            q.params,
            [Value::Text("ada".into()), Value::Text("ada".into()), Value::Text("sent".into())]
        );
        let q = parse("subject:\"Weekly sync\" -is:read", 0);
        assert_eq!(q.params, [Value::Text("weekly sync".into())]);
        assert_eq!(q.conditions[1], "NOT m.seen = 1");
    }

    #[test]
    fn dates_sizes_and_ages() {
        assert_eq!(date("1970-01-02"), Some(86_400));
        assert_eq!(date("2026-10-15"), Some(1_792_022_400));
        assert_eq!(date("2026-13-01"), None);
        assert_eq!(bytes("5m"), Some(5_000_000));
        assert_eq!(bytes("1.5k"), Some(1_500));
        let q = parse("newer_than:7d", 1_000_000);
        assert_eq!(q.params, [Value::Integer(1_000_000 - 7 * 86_400)]);
        // Two hours ahead of UTC, the day starts two hours earlier.
        let q = parse_in("after:2026-10-15 before:2026-10-16", 0, |t| t - 7_200);
        assert_eq!(q.params, [Value::Integer(1_792_022_400 - 7_200), Value::Integer(1_792_108_800 - 7_200)]);
    }

    #[test]
    fn what_is_not_a_filter_is_searched_as_text() {
        let q = parse("re:budget before:soon", 0);
        assert_eq!(q.fts, "\"re:budget\"* AND \"before:soon\"*");
        assert!(q.conditions.is_empty());
    }

    #[test]
    fn negated_words_are_left_out() {
        let q = parse("invoice -paid", 0);
        assert_eq!((q.fts.as_str(), q.fts_not.as_str()), ("\"invoice\"*", "\"paid\"*"));
    }
}
