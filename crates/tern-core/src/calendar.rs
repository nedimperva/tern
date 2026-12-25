//! Google Calendar, read only (package 09): which calendars a Google account has, and what is on the ones the person
//! ticked. Its own consent, apart from the mail's: someone with a work mailbox elsewhere can still bring their
//! calendar, and signing in to Gmail never asks for it. Tern reads a window ahead again and again rather than keeping
//! Google's sync token: a year of one calendar is one request, and a token cannot be combined with a window.
//! Blocking calls: `refresh` runs them on their own thread. See docs/gmail.md, "Google Calendar".

use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

use crate::oauth::Revoked;
use crate::secrets::{self, Credential, Login};
use crate::Store;

/// What Tern asks Google for: the names of the calendars and what is on them, both read only, and the address that
/// signed in. The narrowest that do it.
pub const SCOPES: &[&str] = &[
    "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
    "https://www.googleapis.com/auth/calendar.events.readonly",
    "openid",
    "email",
];
const API: &str = "https://www.googleapis.com/calendar/v3";
const DAY: i64 = 86_400;
/// How far ahead is read, in days: as far as Coming up looks (`LOOK_AHEAD` in src/coming.ts).
const AHEAD: i64 = 400;

/// The keyring entry for an account's calendar tokens, beside the ones its mail may have.
pub fn keyring_name(email: &str) -> String {
    format!("calendar/{}", email.to_lowercase())
}

/// A calendar, as Google lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Calendar {
    pub id: String,
    pub name: String,
    /// `#rrggbb`, the colour it has in Google Calendar.
    pub colour: String,
    /// Read, and shown wherever Tern says what is ahead. At first what is ticked in Google Calendar.
    pub shown: bool,
}

/// A Google account whose calendars Tern reads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarAccount {
    pub email: String,
    /// When its calendars were last read, in Unix seconds.
    pub read_at: Option<i64>,
    /// Why they can't be read any more, in words for the person. Being offline is not one.
    pub problem: Option<String>,
    /// Whether signing in again is what helps; else only trying again, once it is put right elsewhere.
    pub sign_in_again: bool,
    pub calendars: Vec<Calendar>,
}

/// One event, a repeated one once for each time it happens.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub id: String,
    /// The event's own id (UID), the same in an invitation sent by mail.
    pub uid: String,
    /// Unix seconds. An all-day event has the day's midnight in UTC, so it stays on its day wherever the person is.
    pub start: i64,
    /// When it is over; the midnight after the last day of an all-day event.
    pub end: i64,
    pub all_day: bool,
    pub title: String,
    pub place: String,
    /// Opens it in Google Calendar.
    pub link: String,
    /// What the person answered there: yes, maybe or no.
    pub answer: Option<String>,
    /// Marked as free time: it stands on its day, and nothing clashes with it.
    pub free: bool,
}

/// An event with the calendar it is in, for the window.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShownEvent {
    #[serde(flatten)]
    pub event: Event,
    pub account: String,
    pub calendar: String,
    pub calendar_name: String,
    pub colour: String,
}

/// Google said no in a way that asking again won't change; the words say what will.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refused {
    /// The access token: refreshed once before this is believed.
    SignIn,
    /// The Google Cloud project this Tern was built with does not have the Calendar API turned on.
    ApiOff,
    /// A box was left unticked on Google's page, or the workspace's admin does not allow it.
    NotAllowed,
    /// This calendar is gone, or no longer shared.
    Gone,
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Refused::SignIn => "Google no longer accepts the calendar sign-in. Sign in again",
            Refused::ApiOff => {
                "The Google Calendar API is off in the Google Cloud project this Tern was built with. Turn it on \
                 there (docs/gmail.md says where), wait a minute, then read again"
            }
            Refused::NotAllowed => {
                "Google did not let Tern read the calendars. Sign in again and leave both calendar boxes ticked on \
                 Google's page"
            }
            Refused::Gone => "That calendar is no longer there",
        })
    }
}

impl std::error::Error for Refused {}

/// Google's Calendar API, or a stand-in for tests.
#[derive(Clone)]
pub struct Google {
    agent: ureq::Agent,
    api: String,
}

impl Default for Google {
    fn default() -> Self {
        let tls = ureq::tls::TlsConfig::builder().root_certs(ureq::tls::RootCerts::PlatformVerifier).build();
        Google { agent: agent().tls_config(tls).https_only(true).build().into(), api: API.into() }
    }
}

fn agent() -> ureq::config::ConfigBuilder<ureq::typestate::AgentScope> {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(30)))
        .user_agent("Tern")
}

/// A page of either list.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page<T> {
    #[serde(default = "Vec::new")]
    items: Vec<T>,
    next_page_token: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawCalendar {
    id: String,
    #[serde(default)]
    summary: String,
    summary_override: Option<String>,
    background_color: Option<String>,
    #[serde(default)]
    selected: bool,
    #[serde(default)]
    primary: bool,
    #[serde(default)]
    deleted: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawEvent {
    id: String,
    #[serde(default, rename = "iCalUID")]
    uid: String,
    #[serde(default)]
    status: String,
    summary: Option<String>,
    #[serde(default)]
    location: String,
    #[serde(default)]
    html_link: String,
    #[serde(default)]
    hangout_link: String,
    start: Option<RawTime>,
    end: Option<RawTime>,
    #[serde(default)]
    attendees: Vec<RawGuest>,
    #[serde(default)]
    event_type: String,
    #[serde(default)]
    transparency: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawTime {
    date: Option<String>,
    date_time: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawGuest {
    #[serde(default, rename = "self")]
    me: bool,
    #[serde(default)]
    response_status: String,
}

impl RawTime {
    /// Unix seconds, and whether it is a whole day.
    fn read(&self) -> Option<(i64, bool)> {
        if let Some(at) = &self.date_time {
            return Some((chrono::DateTime::parse_from_rfc3339(at).ok()?.timestamp(), false));
        }
        let day = chrono::NaiveDate::parse_from_str(self.date.as_deref()?, "%Y-%m-%d").ok()?;
        Some((day.and_hms_opt(0, 0, 0)?.and_utc().timestamp(), true))
    }
}

impl RawEvent {
    /// None for what takes no time of anyone's: called off, or only where someone works that day.
    fn read(self) -> Option<Event> {
        if self.status == "cancelled" || self.event_type == "workingLocation" {
            return None;
        }
        let (start, all_day) = self.start.as_ref()?.read()?;
        let end = self.end.as_ref().and_then(RawTime::read).map_or(start, |(at, _)| at.max(start));
        let answer = self.attendees.iter().find(|g| g.me).and_then(|g| match g.response_status.as_str() {
            "accepted" => Some("yes".to_string()),
            "tentative" => Some("maybe".to_string()),
            "declined" => Some("no".to_string()),
            _ => None,
        });
        let title = self.summary.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        let place = if self.location.trim().is_empty() { &self.hangout_link } else { &self.location };
        Some(Event {
            id: self.id,
            uid: self.uid,
            start,
            end,
            all_day,
            // A calendar shared only as free or busy, or somebody else's private event, has no name to show.
            title: title.unwrap_or_else(|| "Busy".into()),
            place: place.trim().to_string(),
            link: self.html_link,
            answer,
            free: self.transparency == "transparent",
        })
    }
}

impl Google {
    /// Reads every page of `path?query` (a few at most: `maxResults` is the largest Google allows).
    fn pages<T: serde::de::DeserializeOwned>(&self, token: &str, path: &str, query: &str) -> Result<Vec<T>> {
        let mut all = Vec::new();
        let mut next: Option<String> = None;
        for _ in 0..8 {
            let mut url = format!("{}/{path}?{query}", self.api);
            if let Some(token) = &next {
                url.push_str("&pageToken=");
                url.extend(url::form_urlencoded::byte_serialize(token.as_bytes()));
            }
            let response = self
                .agent
                .get(&url)
                .header("Authorization", &format!("Bearer {token}"))
                .call()
                .context("Could not reach Google Calendar")?;
            let page: Page<T> = serde_json::from_str(&answer(response)?)
                .context("Google Calendar's answer was not readable")?;
            all.extend(page.items);
            next = page.next_page_token.filter(|t| !t.is_empty());
            if next.is_none() {
                break;
            }
        }
        Ok(all)
    }

    /// The account's calendars, the main one first, the rest as Google orders them.
    pub fn calendars(&self, token: &str) -> Result<Vec<Calendar>> {
        let mut raw: Vec<RawCalendar> = self.pages(
            token,
            "users/me/calendarList",
            "maxResults=250&fields=nextPageToken,items(id,summary,summaryOverride,backgroundColor,selected,primary,deleted)",
        )?;
        raw.retain(|c| !c.deleted);
        raw.sort_by_key(|c| !c.primary);
        Ok(raw
            .into_iter()
            .map(|c| Calendar {
                name: c.summary_override.filter(|n| !n.trim().is_empty()).unwrap_or(c.summary),
                colour: c.background_color.filter(|c| is_colour(c)).unwrap_or_else(|| "#8a8a8a".into()),
                shown: c.primary || c.selected,
                id: c.id,
            })
            .collect())
    }

    /// What is on one calendar from `from` until `to`. Descriptions and the other guests are not asked for.
    pub fn events(&self, token: &str, calendar: &str, from: i64, to: i64) -> Result<Vec<Event>> {
        let id: String = url::form_urlencoded::byte_serialize(calendar.as_bytes()).collect();
        // Encoded for a path, where a plus sign is a plus sign.
        let id = id.replace('+', "%20");
        let query = format!(
            "singleEvents=true&orderBy=startTime&maxResults=2500&maxAttendees=1&timeMin={}&timeMax={}\
             &fields=nextPageToken,items(id,iCalUID,status,summary,location,htmlLink,hangoutLink,start,end,\
             attendees(self,responseStatus),eventType,transparency)",
            rfc3339(from),
            rfc3339(to)
        );
        let raw: Vec<RawEvent> = self.pages(token, &format!("calendars/{id}/events"), &query)?;
        Ok(raw.into_iter().filter_map(RawEvent::read).collect())
    }
}

/// Checked before it reaches a style: it comes from outside.
fn is_colour(c: &str) -> bool {
    c.len() == 7 && c.starts_with('#') && c[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

fn rfc3339(at: i64) -> String {
    chrono::DateTime::from_timestamp(at, 0).unwrap_or_default().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// The body of a good answer, else the error it stands for.
fn answer(mut response: ureq::http::Response<ureq::Body>) -> Result<String> {
    let code = response.status().as_u16();
    let body = response.body_mut().read_to_string().unwrap_or_default();
    if (200..300).contains(&code) {
        return Ok(body);
    }
    // The reasons stand in two places of Google's answer, old and new; the words are looked for in both.
    let says = |reason: &str| body.contains(reason);
    let refused = match code {
        401 => Refused::SignIn,
        403 if says("accessNotConfigured") || says("SERVICE_DISABLED") => Refused::ApiOff,
        403 if says("ateLimitExceeded") || says("quotaExceeded") => {
            anyhow::bail!("Google Calendar asks to wait a little (HTTP 403)")
        }
        403 => Refused::NotAllowed,
        404 | 410 => Refused::Gone,
        _ => anyhow::bail!("Google Calendar had a problem (HTTP {code})"),
    };
    Err(refused.into())
}

/// Reads an account's calendars and what is on the ticked ones into the store; whether anything changed. A sign-in
/// that no longer works, or an API turned off, is kept with the account for Settings to say; a lost connection is
/// only returned, and what was read before stays.
pub async fn refresh(store: &Arc<Store>, google: &Google, email: &str, login: &Login) -> Result<bool> {
    let read = match read(store, google, email, login).await {
        // Google can end an access token before its time.
        Err(e) if e.downcast_ref::<Refused>() == Some(&Refused::SignIn) => {
            login.token_refused();
            read(store, google, email, login).await
        }
        read => read,
    };
    match read {
        Ok(changed) => Ok(store.calendars_read(email, crate::store::now(), None)? | changed),
        Err(e) => {
            if let Some(why) = e.downcast_ref::<Refused>() {
                store.calendars_read(email, crate::store::now(), Some(&why.to_string()))?;
            } else if e.downcast_ref::<Revoked>().is_some() {
                store.calendars_read(email, crate::store::now(), Some(&Refused::SignIn.to_string()))?;
            }
            Err(e)
        }
    }
}

async fn read(store: &Arc<Store>, google: &Google, email: &str, login: &Login) -> Result<bool> {
    if let Login::Keychain { email: name, .. } = login {
        if secrets::tokens(name).is_err() {
            return Err(Revoked("none is saved on this computer".into()).into());
        }
    }
    let (Credential::Token(token) | Credential::Password(token)) = login.credential().await?;
    let (store, google, email) = (store.clone(), google.clone(), email.to_string());
    tokio::task::spawn_blocking(move || {
        let mut changed = store.keep_calendars(&email, &google.calendars(&token)?)?;
        let now = crate::store::now();
        for calendar in store.shown_calendars(&email)? {
            match google.events(&token, &calendar, now - DAY, now + AHEAD * DAY) {
                Ok(events) => changed |= store.keep_events(&email, &calendar, &events)?,
                // One that went away while the others were read: the next list drops it.
                Err(e) if e.downcast_ref::<Refused>() == Some(&Refused::Gone) => {}
                Err(e) => return Err(e),
            }
        }
        Ok(changed)
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    /// Google, answering each request in turn with (status, body); returns what was asked.
    fn serve(replies: Vec<(&'static str, String)>) -> (Google, std::thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let api = format!("http://{}/calendar/v3", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let mut asked = Vec::new();
            for (status, body) in replies {
                let (mut s, _) = listener.accept().unwrap();
                let mut got = Vec::new();
                let mut buf = [0; 4096];
                while !got.ends_with(b"\r\n\r\n") {
                    let n = s.read(&mut buf).unwrap();
                    got.extend_from_slice(&buf[..n]);
                    if n == 0 {
                        break;
                    }
                }
                write!(
                    s,
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\
                     Connection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
                asked.push(String::from_utf8(got).unwrap());
            }
            asked
        });
        (Google { agent: agent().build().into(), api }, server)
    }

    fn ok(body: serde_json::Value) -> (&'static str, String) {
        ("200 OK", body.to_string())
    }

    fn lists() -> serde_json::Value {
        serde_json::json!({"items": [
            {"id": "team@group.calendar.google.com", "summary": "Team", "backgroundColor": "#0b8043", "selected": true},
            {"id": "hol#x@group.v.calendar.google.com", "summary": "Holidays", "backgroundColor": "red;x:url(y)"},
            {"id": "ada@example.com", "summary": "ada@example.com", "summaryOverride": "Mine", "primary": true,
             "backgroundColor": "#039BE5"},
            {"id": "old", "summary": "Old", "deleted": true},
        ]})
    }

    fn event(id: &str, name: &str, start: &str, end: &str) -> serde_json::Value {
        serde_json::json!({"id": id, "iCalUID": format!("{id}@google.com"), "status": "confirmed", "summary": name,
                           "htmlLink": format!("https://www.google.com/calendar/event?eid={id}"),
                           "start": {"dateTime": start}, "end": {"dateTime": end}})
    }

    #[test]
    fn lists_calendars_with_the_main_one_first() {
        let (google, server) = serve(vec![ok(lists())]);
        let found = google.calendars("secret").unwrap();
        let short: Vec<_> = found.iter().map(|c| (c.name.as_str(), c.colour.as_str(), c.shown)).collect();
        assert_eq!(
            short,
            [("Mine", "#039BE5", true), ("Team", "#0b8043", true), ("Holidays", "#8a8a8a", false)],
            "their own names, only real colours, and what is ticked in Google"
        );
        let asked = &server.join().unwrap()[0];
        assert!(asked.starts_with("GET /calendar/v3/users/me/calendarList?"), "{asked}");
        assert!(asked.to_ascii_lowercase().contains("authorization: bearer secret"));
    }

    #[test]
    fn reads_events_page_by_page() {
        let mut standup = event("s1", "Standup", "2026-12-28T09:30:00+01:00", "2026-12-28T09:45:00+01:00");
        standup["hangoutLink"] = "https://meet.google.com/abc".into();
        standup["attendees"] = serde_json::json!([{"self": true, "responseStatus": "tentative"}]);
        let trip = serde_json::json!({"id": "t1", "iCalUID": "t1", "status": "confirmed", "location": " Split ",
                                      "transparency": "transparent",
                                      "start": {"date": "2026-12-30"}, "end": {"date": "2027-01-02"}});
        let mut home = event("w", "Home", "2026-12-28T00:00:00Z", "2026-12-29T00:00:00Z");
        home["eventType"] = "workingLocation".into();
        let off = serde_json::json!({"id": "x", "status": "cancelled"});
        let (google, server) = serve(vec![
            ok(serde_json::json!({"items": [standup, home, off], "nextPageToken": "a b"})),
            ok(serde_json::json!({"items": [trip]})),
        ]);
        let found = google.events("secret", "hol#x y@group.v", 1_798_200_000, 1_798_300_000).unwrap();
        assert_eq!(found.len(), 2, "not what was called off, nor where someone works");
        assert_eq!((found[0].start, found[0].end, found[0].all_day), (1_798_446_600, 1_798_447_500, false));
        assert_eq!(
            (found[0].place.as_str(), found[0].answer.as_deref()),
            ("https://meet.google.com/abc", Some("maybe"))
        );
        // Midnight UTC of the first day, and of the day after the last.
        assert_eq!(
            (found[1].start, found[1].end - found[1].start, found[1].all_day),
            (1_798_588_800, 3 * DAY, true)
        );
        assert_eq!((found[1].title.as_str(), found[1].place.as_str()), ("Busy", "Split"));
        assert_eq!((found[0].free, found[1].free), (false, true));
        let asked = server.join().unwrap();
        assert!(
            asked[0].starts_with("GET /calendar/v3/calendars/hol%23x%20y%40group.v/events?"),
            "{}",
            asked[0]
        );
        for part in ["singleEvents=true", "timeMin=2026-12-25T12:00:00Z", "timeMax=2026-12-26T15:46:40Z"] {
            assert!(asked[0].contains(part), "{part} in {}", asked[0]);
        }
        assert!(!asked[0].contains("description"), "what an event says is not read");
        assert!(asked[1].contains("&pageToken=a+b "), "{}", asked[1]);
    }

    #[test]
    fn says_what_google_refused() {
        let err = |code: &'static str, reason: &str| {
            (code, serde_json::json!({"error": {"code": 403, "errors": [{"reason": reason}]}}).to_string())
        };
        let (google, server) = serve(vec![
            err("401 Unauthorized", "authError"),
            err("403 Forbidden", "accessNotConfigured"),
            err("403 Forbidden", "insufficientPermissions"),
            err("404 Not Found", "notFound"),
            err("403 Forbidden", "userRateLimitExceeded"),
            err("503 Service Unavailable", "backendError"),
        ]);
        for why in [Refused::SignIn, Refused::ApiOff, Refused::NotAllowed, Refused::Gone] {
            assert_eq!(google.calendars("x").unwrap_err().downcast_ref::<Refused>(), Some(&why));
        }
        assert!(!google.calendars("x").unwrap_err().is::<Refused>(), "busy: try again later");
        assert!(!google.calendars("x").unwrap_err().is::<Refused>());
        server.join().unwrap();
    }

    #[tokio::test]
    async fn keeps_only_the_ticked_calendars_and_says_when_nothing_changed() {
        let day = |d: i64| rfc3339(crate::store::now() / DAY * DAY + d * DAY + 9 * 3600);
        let lunch = event("l1", "Lunch", &day(2), &day(2));
        let review = event("r1", "Review", &day(3), &day(3));
        let page = |e: &serde_json::Value| ok(serde_json::json!({ "items": [e] }));
        let (google, server) = serve(vec![
            ok(lists()),
            page(&lunch),
            page(&review),
            ok(lists()),
            page(&lunch),
            page(&review),
            ok(lists()),
            page(&lunch),
            (
                "403 Forbidden",
                r#"{"error":{"status":"PERMISSION_DENIED","details":[{"reason":"SERVICE_DISABLED"}]}}"#
                    .into(),
            ),
        ]);
        let store = Arc::new(Store::open_in_memory().unwrap());
        let login = Login::Password("token".into());
        assert!(refresh(&store, &google, "ada@example.com", &login).await.unwrap());
        let names = |s: &Store| -> Vec<(String, String, String)> {
            s.calendar_events(0)
                .unwrap()
                .into_iter()
                .map(|e| (e.event.title, e.calendar_name, e.colour))
                .collect()
        };
        assert_eq!(
            names(&store),
            [
                ("Lunch".into(), "Mine".into(), "#039BE5".into()),
                ("Review".into(), "Team".into(), "#0b8043".into())
            ]
        );
        assert!(!refresh(&store, &google, "ada@example.com", &login).await.unwrap(), "the same again");

        // Unticked: gone at once, and not read any more.
        store.show_calendar("ada@example.com", "team@group.calendar.google.com", false).unwrap();
        assert_eq!(names(&store).len(), 1);
        assert!(!refresh(&store, &google, "ada@example.com", &login).await.unwrap());
        let account = &store.calendar_accounts().unwrap()[0];
        assert!(account.read_at.is_some() && account.problem.is_none());
        assert_eq!(
            account.calendars.iter().map(|c| c.shown).collect::<Vec<_>>(),
            [true, false, false],
            "still unticked"
        );

        // The API turned off: said, and what was read before stays.
        assert!(refresh(&store, &google, "ada@example.com", &login).await.is_err());
        let account = &store.calendar_accounts().unwrap()[0];
        assert!(account.problem.as_ref().unwrap().contains("Calendar API is off"), "{account:?}");
        assert!(!account.sign_in_again, "it is put right in the Google Cloud console");
        assert_eq!(names(&store).len(), 1);
        server.join().unwrap();
    }
}
