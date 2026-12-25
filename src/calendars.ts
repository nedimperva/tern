// What the person's calendars hold ahead, beside what their mail names (docs/design/ui.md §4.7c): events as rows of
// Coming up, and one line where the mail and a calendar mean the same thing. Plain functions, tested in
// src/test/calendars.test.ts; src/app/calendars.ts keeps what was read.

import type { CalendarEvent } from "./api";
import { byTime, type Coming, LOOK_AHEAD } from "./coming";
import { dayKey } from "./dateRange";
import type { Answer } from "./invite";

/** Midnight here of a day that is kept as midnight in UTC: an all-day event is on its day wherever the person is. */
const midnightHere = (utc: number) => {
  const d = new Date(utc * 1000);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).getTime() / 1000;
};
const startOfDay = (seconds: number) => new Date(seconds * 1000).setHours(0, 0, 0, 0) / 1000;

/** The events still ahead, as Coming up lists them. One turned down is not, and one that stands in two calendars
 * (the person's own and the team's) is listed once. */
export function eventsAhead(events: CalendarEvent[], now: number): Coming[] {
  const today = startOfDay(now);
  const seen = new Set<string>();
  const out: Coming[] = [];
  for (const e of events) {
    const [at, end] = e.allDay ? [midnightHere(e.start), midnightHere(e.end)] : [e.start, e.end];
    if (e.answer === "no" || (end <= today && at < today) || at >= today + LOOK_AHEAD * 86_400) continue;
    const once = `${e.uid || e.id}:${e.start}`;
    if (seen.has(once)) continue;
    seen.add(once);
    out.push({
      key: `calendar:${e.account}:${e.calendar}:${e.id}`,
      kind: "event",
      // One that began before today stands under today, until it is over.
      at: Math.max(at, today),
      end: end > at ? end : null,
      allDay: e.allDay,
      what: e.title,
      from: `${e.calendarName}${e.answer === "maybe" ? ", you said maybe" : ""}`,
      amount: null,
      where: e.place || null,
      read: { before: "", said: "", after: "" },
      owed: [],
      invite: null,
      row: null,
      calendar: { name: e.calendarName, colour: e.colour, link: /^https:\/\//.test(e.link) ? e.link : null, uid: e.uid },
      free: e.free,
    });
  }
  return out;
}

/** What the person answered in their calendar, by the event's own id. */
export function answersIn(events: CalendarEvent[]): Map<string, Answer> {
  return new Map(events.flatMap((e) => (e.answer && e.uid ? [[e.uid, e.answer] as const] : [])));
}

// Words that say nothing about which event it is.
const COMMON = new Set(
  "with from your this that about have will invitation invite meeting call calendar event booking reservation monday tuesday wednesday thursday friday saturday sunday january february march april june july august september october november december sastanak poziv ponedjeljak utorak srijeda cetvrtak petak subota nedjelja".split(" "),
);
const wordsOf = (s: string) =>
  new Set((s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter((w) => !COMMON.has(w)));
const alike = (a: string, b: string) => {
  const words = wordsOf(a);
  return [...wordsOf(b)].some((w) => words.has(w));
};
/** The events under what `of` says of each; one it says nothing of is in no group. */
function groups(events: Coming[], of: (e: Coming) => string | undefined): Map<string, Coming[]> {
  const out = new Map<string, Coming[]>();
  for (const e of events) {
    const key = of(e);
    if (!key) continue;
    const list = out.get(key);
    if (list) list.push(e);
    else out.set(key, [e]);
  }
  return out;
}
const dayOf = (c: Coming) => dayKey(new Date(c.at * 1000));
const sameTime = (a: Coming, b: Coming) => (a.allDay || b.allDay ? dayOf(a) === dayOf(b) : Math.abs(a.at - b.at) < 60);

/** The days of the mail and the calendars as one list. Where both name the same thing the mail's line stays, as it
 * has the sentence, the answer buttons and what is owed; it takes the calendar's colour, and its hours if the mail
 * named only the day. `readAt`: when the calendars were last read. */
export function withCalendars(mail: Coming[], events: Coming[], readAt: number): Coming[] {
  const left = new Set(events);
  const byUid = groups(events, (e) => e.calendar?.uid);
  const byDay = groups(events, dayOf);
  const out: Coming[] = [];
  for (const c of mail) {
    const file = c.invite?.file;
    const same = file ? byUid.get(file.uid) : undefined;
    let twin: Coming | undefined;
    if (same) {
      twin = same.find((e) => sameTime(c, e));
      // Moved since that mail: the calendar has the last word, unless the mail is newer than it.
      if (!twin && (c.row?.date ?? 0) < readAt) continue;
      if (!twin && !file!.repeats) for (const e of same) left.delete(e);
    } else if (c.kind === "plan" || c.kind === "booking") {
      twin = byDay.get(dayOf(c))?.find((e) => left.has(e) && sameTime(c, e) && alike(c.what, e.what));
    }
    if (!twin) {
      out.push(c);
      continue;
    }
    left.delete(twin);
    const hours = c.allDay && !twin.allDay ? { at: twin.at, end: twin.end, allDay: false } : {};
    out.push({ ...c, ...hours, end: c.end ?? hours.end ?? (c.allDay === twin.allDay ? twin.end : null), where: c.where ?? twin.where, calendar: twin.calendar, free: twin.free });
  }
  return [...out, ...left].sort(byTime);
}

/** The events that are on most days, by their own id: a standup, a lunch break. Next week they still say something;
 * after that they would only stand between the days worth seeing. */
export function mostDays(list: Coming[]): Set<string> {
  const often = [...groups(list, (c) => (c.kind === "event" ? c.calendar?.uid : undefined))].filter(([, on]) => {
    const at = on.map((c) => c.at);
    return at.length > 3 && (Math.max(...at) - Math.min(...at)) / (at.length - 1) < 3 * 86_400;
  });
  return new Set(often.map(([uid]) => uid));
}

/** Whether `c` is on that day, also in the middle of one that lasts several. */
export function isOn(c: Coming, day: Date): boolean {
  const from = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime() / 1000;
  const to = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime() / 1000;
  return c.at < to && (c.at >= from || (c.end ?? c.at) > from);
}
