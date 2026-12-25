# Sprint 9 — Calendar v1 (CalDAV)

**Status:** in progress (a read-only Google slice is built)

## Delivery scope

**M4 — expansion, deferred from first release.** Calendar is retained as a future feature, not a Linux beta or Windows prerequisite. Select a smaller read-only/RSVP slice before implementing this full candidate list.

Package number is a stable ID, not a delivery week. [PLAN.md](../PLAN.md) defines order and release gates.

## Overview

See your day without leaving the inbox, answer invites with a key, create events from mail.

CalDAV first because it works today with Fastmail, and with Google through `apidata.googleusercontent.com`
using the same OAuth token plus the `https://www.googleapis.com/auth/calendar` scope. Native Google /
Graph calendar APIs are backlog.

## Goal

`0` opens a day panel on the right with today's events; `0 0` a week view; an invite in a conversation
shows Accept/Tentative/Decline (`Cmd+Shift+Y/T/N`) and the reply goes out as iTIP; `Cmd+Shift+E` creates
an event from the current mail with the date it mentions.

Built ahead of the calendar (2026-12-23, branch `sprint/05-next-ideas`): the RSVP slice without a calendar. An
invitation in a mail shows as a card with Yes, Maybe and No (`src/invite.ts`, `InviteCard.tsx`), and the answer goes out
through the outbox as a `METHOD:REPLY` part. What else is on that day comes from the mail, not a calendar. Not yet
answered to a real organiser (Google, Outlook).

Built 2026-12-25 (branch `claude/project-thread-p08aa5`, the owner's ask: "real google calendar with my selected
calendars so when showing i know all stuff not just from mail"): Google Calendar, read only, with a switch per
calendar. Events show in Coming up, the morning, beside an invitation, in the brief and in the snooze calendar. See
Decisions.

## Tasks

### Sync (`tern-core::cal`)
- [ ] `libdav` `CalDavClient` with service discovery (`/.well-known/caldav`, SRV); Basic auth for Fastmail (app password, same keyring entry pattern), Bearer for Google.
- [ ] Tables: `calendars (id, account_id, href, name, color, ctag, sync_token, read_only)`, `events (id, calendar_id, uid, href, etag, start, end, all_day, tz, summary, location, description, rrule, status, organizer, attendees JSON, ical TEXT)`, `event_instances (event_id, start, end)` materialised for the next 365 days.
- [ ] Incremental sync with `sync-collection` (RFC 6578) where supported, else `calendar-query` by time range + etag diff. Every 5 minutes and on panel open.
- [ ] Recurrence expansion with `rrule` crate; time zones via `chrono-tz`; all-day events handled as dates, not midnight UTC.
- [ ] Write: create/update/delete `PUT`/`DELETE` with `If-Match`; conflicts surface as "Changed on server, reload".

### Panel
- [ ] `0` toggles the day panel (right side, 320 px): hour grid with now-line, events with colour, free/busy at a glance; `Cmd+[`/`]` previous/next day, `t` today. `0 0` week (seven columns, compact).
- [ ] Event detail on `Enter`: attendees with status, location link, join link detection (Meet/Zoom/Teams URLs) with "Join" button, description.
- [ ] Quick create: `Cmd+Shift+E` → one text field, parsed: "Lunch with Ana tomorrow 12:30 at Mozza" → title/date/time/location.

### Invites in mail
- [ ] Detect `text/calendar` parts with `METHOD:REQUEST|CANCEL|REPLY`; parse with `icalendar`; render an invite card above the message body: title, time (in your zone), organiser, attendees, conflicts with your calendar ("Overlaps: Standup").
- [ ] Accept / Tentative / Decline (`Cmd+Shift+Y/T/N` or buttons): update `PARTSTAT` on your copy (PUT), send the `METHOD:REPLY` iTIP mail to the organiser via the normal outbox, archive the invite (setting).
- [ ] `CANCEL` removes the event with an undo; `REPLY` from others updates attendee status on your event.
- [ ] Google and Fastmail both also process iTIP server-side; we still send the mail so plain CalDAV servers work.

### Share availability (lightweight)
- [ ] In compose, `Cmd+Shift+A`vailability (palette "Insert availability"): pick slots from the week view, insert as text in your timezone (and optionally the recipient's).

## Cut first
Share availability, week view, quick-create NLP (use a form).

## Acceptance
- Fastmail calendar syncs; an event created in Tern shows in Fastmail web within a minute and vice versa.
- Accept a real Google Calendar invite received in Fastmail: organiser sees "accepted".
- A recurring weekly event appears on the right days across a DST change.

## Decisions

- **Google's own Calendar API, not CalDAV, for this slice** (2026-12-25). Google's CalDAV wants the full `calendar`
  scope; the API has two narrow read-only ones, and gives repeated events already expanded. CalDAV stays the plan for
  other providers and for writing.
- **A consent of its own.** The mail sign-in never asks for calendars, and someone whose mail is elsewhere can connect
  one. Tokens are in the keyring as `calendar/<address>/oauth`. Disconnect does not revoke at Google: that would end the
  mail's sign-in too, as both are the same client.
- **A window read again, no sync token.** Every ten minutes, on opening Coming up, and on focus when long ago: from
  yesterday to 400 days ahead, one request per calendar. A sync token cannot be combined with a time window. Written
  only when something differs.
- **Schema 41**: `calendar_accounts`, `calendars` (with the tick), `calendar_events` (instances, times in Unix seconds;
  an all-day event as its day's midnight in UTC). Unticking deletes the events.
- **One line for one thing** (`src/calendars.ts`): an invitation and its event by UID; a plan or a booking read in a
  mail and an event at the same time that share a word of their name. The mail's line stays, with the calendar's
  colour. A calendar that says otherwise than an older invitation is believed.
- Not read: descriptions, other guests, working locations. Not shown: what the person declined.

## Log

- 2026-12-25: the read-only Google slice above. Tested against a stand-in server only: no Google account was reachable
  from the session, so the owner's first sign-in is the first real one.
