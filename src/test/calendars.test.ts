// @vitest-environment jsdom
import { expect, test } from "vitest";
import type { CalendarEvent, MessageRow } from "../api";
import { answersIn, eventsAhead, isOn, mostDays, withCalendars } from "../calendars";
import { clashes, comingIn, type Source } from "../coming";

// Tuesday, 22 December 2026, 9:00.
const now = new Date(2026, 11, 22, 9).getTime() / 1000;
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime() / 1000;
const utc = (day: number) => Date.UTC(2026, 11, day) / 1000;
const event = (title: string, start: number, end: number, more: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: title, uid: `${title}@google.com`, start, end, allDay: false, title, place: "", link: "https://calendar.google.com/x", answer: null, free: false,
  account: "me@example.com", calendar: "work", calendarName: "Work", colour: "#3f51b5", ...more,
});
let id = 0;
const mail = (subject: string, text: string, invite?: string): Source => {
  id++;
  return { row: { id, accountId: 1, threadId: `t${id}`, subject, fromName: "Grace Hopper", fromAddr: "grace@example.com", date: now - 86_400, snippet: "", hasAttachments: false } as MessageRow, text, mine: false, invite };
};
const file = (day: number, more = "") =>
  `BEGIN:VCALENDAR\nMETHOD:REQUEST\nBEGIN:VEVENT\nUID:review@example.com\nDTSTART:202612${day}T140000\nDTEND:202612${day}T150000\nSUMMARY:Design review\n${more}END:VEVENT\nEND:VCALENDAR`;
const together = (mails: Source[], events: CalendarEvent[], readAt = now) =>
  withCalendars(comingIn(mails, () => false, new Set(), now, new Map(), answersIn(events)), eventsAhead(events, now), readAt);

test("events stand on their days with their calendar, over ones and turned down ones do not", () => {
  const got = eventsAhead(
    [
      event("Yesterday", at(21, 9), at(21, 10)),
      event("Standup", at(23, 9, 30), at(23, 9, 45), { place: "https://meet.google.com/a" }),
      event("Lunch", at(23, 12), at(23, 13), { answer: "no" }),
      event("Review", at(24, 12), at(24, 13), { answer: "maybe", link: "javascript:alert(1)" }),
    ],
    now,
  );
  expect(got.map((c) => [c.what, c.from, c.where])).toEqual([
    ["Standup", "Work", "https://meet.google.com/a"],
    ["Review", "Work, you said maybe", null],
  ]);
  expect(got[1].calendar?.link, "only a web address is a link").toBeNull();
});

test("a whole day is the day it says here, and one that began before stands under today", () => {
  const [trip, over] = [event("Ski trip", utc(21), utc(24), { allDay: true }), event("Fair", utc(20), utc(22), { allDay: true })];
  const got = eventsAhead([over, trip], now);
  expect(got.map((c) => [c.what, c.at, c.end])).toEqual([["Ski trip", at(22, 0), at(24, 0)]]);
  expect([22, 23, 24].map((d) => isOn(got[0], new Date(2026, 11, d, 12)))).toEqual([true, true, false]);
});

test("the same event in two calendars is listed once", () => {
  const got = eventsAhead([event("Offsite", at(28, 10), at(28, 16)), event("Offsite", at(28, 10), at(28, 16), { calendar: "team", calendarName: "Team" })], now);
  expect(got.map((c) => c.from)).toEqual(["Work"]);
});

test("an invitation and its event are one line, with the answer given in the calendar", () => {
  const events = [event("Design review", at(29, 14), at(29, 15), { uid: "review@example.com", answer: "yes" }), event("Budget round", at(29, 13, 30), at(29, 14, 30))];
  const got = together([mail("Invitation", "Can you come?", file(29))], events);
  expect(got.map((c) => [c.what, c.kind, c.calendar?.name])).toEqual([
    ["Budget round", "event", "Work"],
    ["Design review", "plan", "Work"],
  ]);
  expect(got[1].invite?.answer).toBe("yes");
  expect(got[1].from).toBe("Grace Hopper");
  expect(clashes(got[1], got).map((c) => c.what), "not with itself").toEqual(["Budget round"]);
  // Turned down there, it is gone here.
  expect(together([mail("Invitation", "Can you come?", file(29))], [{ ...events[0], answer: "no" }])).toEqual([]);
});

test("moved in the calendar, the old mail gives way; a newer mail does not", () => {
  const moved = [event("Design review", at(30, 11), at(30, 12), { uid: "review@example.com" })];
  const asked = mail("Invitation", "Can you come?", file(29));
  expect(together([asked], moved).map((c) => [c.kind, c.at])).toEqual([["event", at(30, 11)]]);
  expect(together([asked], moved, asked.row.date - 60).map((c) => [c.kind, c.at])).toEqual([["plan", at(29, 14)]]);
});

test("a plan in a mail takes the hours its event has, by the words they share", () => {
  const got = together([mail("January offsite", "The offsite is on 28 December.")], [event("Offsite, Studio 4", at(28, 10), at(28, 16), { place: "Studio 4" }), event("Dentist", at(28, 9), at(28, 10))]);
  expect(got.map((c) => [c.what, c.kind, c.at, c.end, c.where])).toEqual([
    ["Dentist", "event", at(28, 9), at(28, 10), null],
    ["January offsite", "plan", at(28, 10), at(28, 16), "Studio 4"],
  ]);
  // "Meeting" is no name.
  expect(together([mail("Meeting Monday", "Our meeting is on 28 December at 10:00.")], [event("Meeting with Ana", at(28, 10), at(28, 11))])).toHaveLength(2);
});

test("free time clashes with nothing", () => {
  const got = eventsAhead([event("Focus", at(28, 10), at(28, 12), { free: true }), event("Review", at(28, 11), at(28, 12))], now);
  expect(got.flatMap((c) => clashes(c, got))).toEqual([]);
});

test("what is on most days is told from what comes weekly", () => {
  const series = (name: string, days: number[]) => days.map((d) => event(name, at(d, 9), at(d, 10), { id: `${name}${d}`, uid: name }));
  const list = eventsAhead([...series("standup", [22, 23, 24, 25, 28, 29, 30, 31]), ...series("one to one", [22, 29, 36, 43]), ...series("workshop", [23, 24])], now);
  expect([...mostDays(list)]).toEqual(["standup"]);
});
