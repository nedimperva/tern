//! The calendars the person connected (`crate::calendar`): which there are, which are ticked, and what is on those.
//! Only ever a copy of what Google has: nothing here goes back to it.

use super::*;
use crate::calendar::{Calendar, CalendarAccount, Event, Refused, ShownEvent};

impl Store {
    /// The Google accounts whose calendars are read, with every calendar of each.
    pub fn calendar_accounts(&self) -> Result<Vec<CalendarAccount>> {
        let conn = self.reader();
        let mut accounts: Vec<CalendarAccount> = conn
            .prepare("SELECT email, read_at, problem FROM calendar_accounts ORDER BY rowid")?
            .query_map([], |r| {
                let problem: Option<String> = r.get(2)?;
                Ok(CalendarAccount {
                    email: r.get(0)?,
                    read_at: r.get(1)?,
                    sign_in_again: problem.as_ref().is_some_and(|p| *p != Refused::ApiOff.to_string()),
                    problem,
                    calendars: Vec::new(),
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        let mut of = conn
            .prepare("SELECT id, name, colour, shown FROM calendars WHERE account = ?1 ORDER BY position")?;
        for a in &mut accounts {
            a.calendars = of
                .query_map([&a.email], |r| {
                    Ok(Calendar { id: r.get(0)?, name: r.get(1)?, colour: r.get(2)?, shown: r.get(3)? })
                })?
                .collect::<rusqlite::Result<_>>()?;
        }
        Ok(accounts)
    }

    /// An account just signed in, before its calendars are read.
    pub fn keep_account(&self, email: &str) -> Result<()> {
        self.conn().execute("INSERT OR IGNORE INTO calendar_accounts (email) VALUES (?1)", [email])?;
        Ok(())
    }

    /// Keeps the calendars an account has now. One already here keeps its tick, one that is gone goes with what was on
    /// it, and a new one starts as Google has it. Returns whether anything changed.
    pub fn keep_calendars(&self, email: &str, found: &[Calendar]) -> Result<bool> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let mut changed =
            tx.execute("INSERT OR IGNORE INTO calendar_accounts (email) VALUES (?1)", [email])? > 0;
        for (position, c) in found.iter().enumerate() {
            changed |= tx.execute(
                "INSERT INTO calendars (account, id, name, colour, position, shown) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT (account, id) DO UPDATE
                   SET name = excluded.name, colour = excluded.colour, position = excluded.position
                   WHERE name <> excluded.name OR colour <> excluded.colour OR position <> excluded.position",
                params![email, c.id, c.name, c.colour, position as i64, c.shown],
            )? > 0;
        }
        let here: Vec<String> = tx
            .prepare("SELECT id FROM calendars WHERE account = ?1")?
            .query_map([email], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for id in here.iter().filter(|id| !found.iter().any(|c| c.id == **id)) {
            tx.execute("DELETE FROM calendars WHERE account = ?1 AND id = ?2", [email, id])?;
            changed = true;
        }
        tx.commit()?;
        Ok(changed)
    }

    /// The ids of the ticked calendars.
    pub fn shown_calendars(&self, email: &str) -> Result<Vec<String>> {
        let conn = self.reader();
        let ids = conn
            .prepare("SELECT id FROM calendars WHERE account = ?1 AND shown ORDER BY position")?
            .query_map([email], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(ids)
    }

    /// Ticks a calendar, or unticks it: what was on it is forgotten then, not only hidden.
    pub fn show_calendar(&self, email: &str, id: &str, shown: bool) -> Result<()> {
        let conn = self.conn();
        conn.execute(
            "UPDATE calendars SET shown = ?3 WHERE account = ?1 AND id = ?2",
            params![email, id, shown],
        )?;
        if !shown {
            conn.execute("DELETE FROM calendar_events WHERE account = ?1 AND calendar = ?2", [email, id])?;
        }
        Ok(())
    }

    /// What is on one calendar now, in place of what was. Written only when it differs, so reading it every few minutes
    /// costs nothing; returns whether it did. A calendar unticked in the meantime keeps nothing.
    pub fn keep_events(&self, email: &str, calendar: &str, events: &[Event]) -> Result<bool> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let shown: Option<bool> = tx
            .query_row("SELECT shown FROM calendars WHERE account = ?1 AND id = ?2", [email, calendar], |r| {
                r.get(0)
            })
            .optional()?;
        if shown != Some(true) {
            return Ok(false);
        }
        let mut now: Vec<&Event> = events.iter().collect();
        now.sort_by(|a, b| (a.start, &a.id).cmp(&(b.start, &b.id)));
        now.dedup_by(|a, b| a.id == b.id);
        let before: Vec<Event> = tx
            .prepare(&format!(
                "SELECT {EVENT} FROM calendar_events e WHERE account = ?1 AND calendar = ?2 ORDER BY start, id"
            ))?
            .query_map([email, calendar], event)?
            .collect::<rusqlite::Result<_>>()?;
        if before.iter().eq(now.iter().copied()) {
            return Ok(false);
        }
        tx.execute("DELETE FROM calendar_events WHERE account = ?1 AND calendar = ?2", [email, calendar])?;
        {
            let mut add = tx.prepare(
                "INSERT INTO calendar_events (account, calendar, id, uid, start, end, all_day, title, place, link, answer, free)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                 ON CONFLICT DO NOTHING",
            )?;
            for e in now {
                add.execute(params![
                    email, calendar, e.id, e.uid, e.start, e.end, e.all_day, e.title, e.place, e.link,
                    e.answer, e.free
                ])?;
            }
        }
        tx.commit()?;
        Ok(true)
    }

    /// Notes that an account's calendars were read, or why they couldn't be (`problem`); the time of the last good
    /// reading stays then. Returns whether a problem came or went.
    pub fn calendars_read(&self, email: &str, now: i64, problem: Option<&str>) -> Result<bool> {
        let conn = self.conn();
        let before: Option<Option<String>> = conn
            .query_row("SELECT problem FROM calendar_accounts WHERE email = ?1", [email], |r| r.get(0))
            .optional()?;
        conn.execute(
            "UPDATE calendar_accounts SET problem = ?3, read_at = CASE WHEN ?3 IS NULL THEN ?2 ELSE read_at END
             WHERE email = ?1",
            params![email, now, problem],
        )?;
        Ok(before.is_some_and(|b| b.as_deref() != problem))
    }

    /// Forgets an account's calendars and everything on them.
    pub fn forget_calendars(&self, email: &str) -> Result<()> {
        self.conn().execute("DELETE FROM calendar_accounts WHERE email = ?1", [email])?;
        Ok(())
    }

    /// What is on the ticked calendars and not over at `since`, soonest first.
    pub fn calendar_events(&self, since: i64) -> Result<Vec<ShownEvent>> {
        let conn = self.reader();
        let found = conn
            .prepare(&format!(
                "SELECT {EVENT}, e.account, e.calendar, c.name, c.colour FROM calendar_events e
                   JOIN calendars c ON c.account = e.account AND c.id = e.calendar
                 WHERE c.shown AND e.end >= ?1 ORDER BY e.start, e.id"
            ))?
            .query_map([since], |r| {
                Ok(ShownEvent {
                    event: event(r)?,
                    account: r.get(10)?,
                    calendar: r.get(11)?,
                    calendar_name: r.get(12)?,
                    colour: r.get(13)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(found)
    }
}

const EVENT: &str = "e.id, e.uid, e.start, e.end, e.all_day, e.title, e.place, e.link, e.answer, e.free";

fn event(r: &rusqlite::Row) -> rusqlite::Result<Event> {
    Ok(Event {
        id: r.get(0)?,
        uid: r.get(1)?,
        start: r.get(2)?,
        end: r.get(3)?,
        all_day: r.get(4)?,
        title: r.get(5)?,
        place: r.get(6)?,
        link: r.get(7)?,
        answer: r.get(8)?,
        free: r.get(9)?,
    })
}
