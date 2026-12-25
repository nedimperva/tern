// The quiet headings in a list sorted by date (canvas "Tern polish, now and after", 10): the thread's Today and
// Yesterday, then the weekday for the rest of the week, then the month. Older mail would otherwise give a heading
// for every day.

import { daysTo } from "./times";

type Dated = { date: number; followUp?: boolean };

const weekday = new Intl.DateTimeFormat(undefined, { weekday: "long" });
const month = new Intl.DateTimeFormat(undefined, { month: "long" });
const monthYear = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });

const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);

/** Which group a row falls in, as a number, so a long list compares rows without formatting dates. */
function groupKey(row: Dated, today: number): number {
  if (row.followUp) return -1;
  const ms = row.date * 1000;
  const days = Math.round((today - startOfDay(ms)) / 86_400_000);
  if (days <= 0) return 0;
  if (days < 7) return days;
  const d = new Date(ms);
  return 100 + d.getFullYear() * 12 + d.getMonth();
}

/** The heading a row falls under, at `now` (ms). */
export function dayGroup(row: Dated, now = Date.now()): string {
  const key = groupKey(row, startOfDay(now));
  if (key === -1) return "Follow-ups";
  if (key === 0) return "Today";
  if (key === 1) return "Yesterday";
  const d = new Date(row.date * 1000);
  if (key < 7) return weekday.format(d);
  return d.getFullYear() === new Date(now).getFullYear() ? month.format(d) : monthYear.format(d);
}

/** A heading over `row` when it starts a new group, else null. */
export function dayHeading(row: Dated, above: Dated | undefined, now = Date.now()): string | null {
  const today = startOfDay(now);
  if (above && groupKey(above, today) === groupKey(row, today)) return null;
  return dayGroup(row, now);
}

/** The heading of a snoozed conversation: when it returns (idea 165). `back` in seconds. */
export function backGroup(back: number, now = Date.now()): string {
  const days = daysTo(back, now);
  if (days <= 0) return "Today";
  if (days === 1) return "Tomorrow";
  // The days left of this week, which ends on Sunday.
  const left = (7 - new Date(now).getDay()) % 7;
  if (days <= left) return "This week";
  if (days <= left + 7) return "Next week";
  const d = new Date(back * 1000);
  return d.getFullYear() === new Date(now).getFullYear() ? month.format(d) : monthYear.format(d);
}

const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const shortDay = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const dayMonth = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

/** A list date: the time today, the weekday within the last six days, day and month this year, else the year. */
export function when(seconds: number): string {
  // A message with no Date header, from before the server's date stood in for it.
  if (seconds <= 0) return "(no date)";
  const d = new Date(seconds * 1000);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return time.format(d);
  const days = (now.getTime() - d.getTime()) / 86_400_000;
  if (days < 6) return shortDay.format(d);
  if (d.getFullYear() === now.getFullYear()) return dayMonth.format(d);
  return String(d.getFullYear());
}

/** A list date under a day's heading: the heading already says the day, so the time; older mail as `when`. */
export function underHeading(seconds: number, now = Date.now()): string {
  if (seconds <= 0) return when(seconds);
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(seconds * 1000).setHours(0, 0, 0, 0)) / 86_400_000);
  return days < 7 ? time.format(new Date(seconds * 1000)) : when(seconds);
}

/** How long something has waited on you, past a day: "3 days", "2 weeks", "3 months"
 * (idea 41). Before that, the time as `waitingSince` says it. */
export function waitedFor(seconds: number, now = Date.now()): string {
  const days = Math.floor((now / 1000 - seconds) / 86_400);
  if (days < 2) return waitingSince(seconds);
  if (days < 14) return `${days} days`;
  if (days < 60) return `${Math.floor(days / 7)} weeks`;
  if (days < 730) return `${Math.floor(days / 30)} months`;
  return `${Math.floor(days / 365)} years`;
}

/** Since when a message waits, said short: "Tuesday", "yesterday", "07:52". */
export function waitingSince(seconds: number): string {
  const then = new Date(seconds * 1000);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(then).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days <= 0) return then.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (days === 1) return "yesterday";
  if (days < 7) return then.toLocaleDateString(undefined, { weekday: "long" });
  return then.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
