// Coming up (docs/design/ui.md §4.7c): the days still ahead that the person's mail names, each with the sentence it
// came from: plans, what was promised by a day, bills, bookings and renewals. Read on this computer with the same
// finders the companion uses (`facts.ts`, `promises.ts`, `paper.ts`). Plain functions, tested in
// src/test/coming.test.ts.

import type { MessageRow } from "./api";
import { dayKey } from "./dateRange";
import { findDaySaid, findDeadline, findWhere } from "./facts";
import { type Answer, type Invite, readInvite } from "./invite";
import { callName } from "./names";
import { clock, daysTo, weekdayClock } from "./times";
import { moneyText, type Paper, readPaper } from "./paper";
import { own, type LastWords, type Pledge, promisesIn } from "./promises";

export type ComingKind = "plan" | "yours" | "theirs" | "bill" | "booking" | "renewal" | "event";
export type Coming = {
  /** Stable across reloads, for "Not a date". */
  key: string;
  kind: ComingKind;
  at: number;
  end: number | null;
  allDay: boolean;
  what: string;
  /** Who it is from and what tells it apart, under the name. */
  from: string;
  /** Who is to be answered, or who is to answer; not said for the person's own words. */
  who?: string;
  amount: string | null;
  where: string | null;
  /** The sentence it was read in, with the words that say it marked, and what stands around them. */
  read: { before: string; said: string; after: string };
  /** What the person owes from the same mail. */
  owed: Pledge[];
  /** An invitation's: what the person answered, and whether it can be answered. */
  invite: { answer: Answer | null; open: boolean; file: Invite } | null;
  /** The mail it was read in; an event of a calendar has none. */
  row: MessageRow | null;
  /** The calendar it is in, for an event that came from one or stands in one too (src/calendars.ts). `uid`: its own
   * id, the same in an invitation. */
  calendar?: { name: string; colour: string; link: string | null; uid: string };
  /** Marked as free time in the calendar: nothing clashes with it. */
  free?: boolean;
};
export type Source = { row: MessageRow; text: string; mine: boolean; invite?: string | null };

/** How far back mail is read, and how far ahead a day may lie, in days. */
export const LOOK_BACK = 90;
export const LOOK_AHEAD = 400;

export const bareSubject = (s: string) => s.replace(/^\s*((re|fwd?|aw|wg|odg|sv|tr)\s*(\[\d+\])?\s*:\s*)+/i, "").trim() || "(no subject)";
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const nameOf = (r: MessageRow) => r.fromName || r.fromAddr;

/** The sentence around `text[index..index+length]`, with one line before and after it. */
export function around(text: string, index: number, length: number): Coming["read"] {
  const open = /[.?!]\s+|\n+/g;
  let start = 0;
  for (const m of text.slice(0, index).matchAll(open)) start = m.index! + m[0].length;
  const tail = /[.?!](?=\s|$)|\n/.exec(text.slice(index + length));
  const end = tail ? index + length + tail.index + (tail[0] === "\n" ? 0 : 1) : text.length;
  // Long before and after are cut at a word: the sentence is what matters.
  const lead = oneLine(text.slice(Math.max(0, start - 90), start));
  const rest = oneLine(text.slice(end, end + 90));
  return {
    before: start > 90 && lead ? `…${lead.replace(/^\S*\s/, "")}` : lead,
    said: oneLine(text.slice(start, end)).slice(0, 320),
    after: text.length > end + 90 && rest ? `${rest.replace(/\s\S*$/, "")}…` : rest,
  };
}

const DUE_LINE = /^.*(?<![\p{L}\p{N}])(due|pay by|payable by|rok|dospije\p{L}*|dospeva|platiti do|uplatiti do|valuta plaćanja)(?![\p{L}\p{N}]).*$/gimu;
const RENEW_LINE = /^.*(?<![\p{L}\p{N}])(renews?|renewal|next (?:payment|charge|billing)|will be charged|obnavlja\p{L}*|naredna naplata)(?![\p{L}\p{N}]).*$/gimu;

type Ahead = NonNullable<ReturnType<typeof findDaySaid>>;

/** The first day still ahead that `text` names. Looks past the ones that are over. */
function dayAhead(text: string, sent: number, from: number, to: number) {
  let offset = 0;
  for (let i = 0; i < 4 && offset < text.length; i++) {
    const found = findDaySaid(text.slice(offset), sent);
    if (!found) return null;
    const index = offset + found.index;
    if (found.when.at >= from && found.when.at < to) return { ...found, index };
    offset = index + Math.max(1, found.said.length);
  }
  return null;
}

/** The first line about `what` (a due date, a renewal) that names a day ahead. */
function lineAhead(text: string, what: RegExp, sent: number, from: number, to: number) {
  for (const m of text.matchAll(what)) {
    const found = dayAhead(m[0], sent, from, to);
    if (found) return { ...found, index: m.index! + found.index };
  }
  return null;
}

/** What a bill, a renewal or a ticket names ahead. */
function paperAhead(paper: Paper, text: string, sent: number, today: number, until: number): { kind: "bill" | "renewal" | "booking"; found: Ahead } | null {
  const renews = lineAhead(text, RENEW_LINE, sent, today, until);
  if (renews) return { kind: "renewal", found: renews };
  const due = lineAhead(text, DUE_LINE, sent, today, until);
  if (due) return { kind: "bill", found: due };
  const trip = paper.kind === "Booking" ? dayAhead(text, sent, today, until) : null;
  return trip && { kind: "booking", found: trip };
}

export const amountOf = (paper: Paper | null) => (paper?.amount != null && paper.currency ? moneyText(paper.amount, paper.currency) : null);

/** The day a bill is to be paid and how much, still ahead of `now` or today: for the brief, Paper trail and what needs
 * the person. `at` is the day's start. */
export function billIn(subject: string, whole: string, sent: number, hasAttachments: boolean, now: number): { at: number; amount: string | null } | null {
  const text = own(whole);
  const paper = readPaper(subject, text, hasAttachments);
  if (!paper || paper.kind === "Receipt" || paper.kind === "Payment") return null;
  const today = startOfDay(now);
  const found = paperAhead(paper, text, sent, today, today + LOOK_AHEAD * 86_400);
  return found?.kind === "bill" ? { at: startOfDay(found.found.when.at), amount: amountOf(paper) } : null;
}

const startOfDay = (seconds: number) => new Date(seconds * 1000).setHours(0, 0, 0, 0) / 1000;

// Reading a mail's words takes about a quarter of a millisecond, and the morning, the sidebar's counts and the screens
// ask about the same few hundred again and again: what was read is kept while the mail and the day stay the same.
type Read = ReturnType<typeof readMail>;
const kept = new Map<number, { whole: string; today: number; mine: boolean; read: Read }>();

const lazy = <T>(make: () => T) => {
  let got: { value: T } | null = null;
  return () => (got ??= { value: make() }).value;
};

function readMail({ row, text: whole, mine: sent, invite: file }: Source, mine: (addr: string) => boolean, today: number, until: number) {
  const text = own(whole);
  const invite = lazy(() => readInvite(file));
  const paper = lazy(() => (sent ? null : readPaper(row.subject, text, row.hasAttachments)));
  return {
    text,
    invite,
    paper,
    paperAhead: lazy(() => paper() && paperAhead(paper()!, text, row.date, today, until)),
    pledges: lazy(() => promisesIn([{ id: row.id, fromAddr: row.fromAddr, fromName: row.fromName, bodyText: text, snippet: row.snippet, date: row.date }], mine)),
    day: lazy(() => dayAhead(text, row.date, today, until)),
    deadline: lazy(() => (sent ? null : findDeadline(text, row.date))),
    where: lazy(() => findWhere(text)),
  };
}

function reading(mail: Source, mine: (addr: string) => boolean, today: number, until: number): Read {
  const sent = mine(mail.row.fromAddr);
  const had = kept.get(mail.row.id);
  if (had && had.whole === mail.text && had.today === today && had.mine === sent) return had.read;
  const read = readMail(mail, mine, today, until);
  kept.set(mail.row.id, { whole: mail.text, today, mine: sent, read });
  return read;
}

/** Reads what is new among `mails` a few at a time, so a long list never holds a key press up; then `comingIn` and
 * `needsIn` only look things up. Forgets mail that is no longer among them. */
export async function readAll(mails: Source[], mine: (addr: string) => boolean, now: number, rest: () => Promise<unknown>) {
  const [today, until] = span(now);
  const ids = new Set(mails.map((m) => m.row.id));
  for (const id of kept.keys()) if (!ids.has(id)) kept.delete(id);
  let since = performance.now();
  for (const mail of mails) {
    const r = reading(mail, mine, today, until);
    if (!r.invite()) {
      if (r.paper()) r.paperAhead();
      r.day();
      r.pledges();
      r.deadline();
    }
    if (performance.now() - since > 8) {
      await rest();
      since = performance.now();
    }
  }
}

const span = (now: number): [number, number] => {
  const today = startOfDay(now);
  return [today, today + LOOK_AHEAD * 86_400];
};

/** When each side of every conversation last wrote, from these mails. */
export function lastWords(mails: Source[]): Map<string, LastWords> {
  const last = new Map<string, LastWords>();
  for (const { row, mine } of mails) {
    const key = threadOf(row);
    const at = last.get(key) ?? { mine: 0, theirs: 0 };
    if (mine) at.mine = Math.max(at.mine, row.date);
    else at.theirs = Math.max(at.theirs, row.date);
    last.set(key, at);
  }
  return last;
}

export const threadOf = (r: { accountId: number; threadId: string }) => `${r.accountId}:${r.threadId}`;

/** What the mail still asks, one conversation's last words considered (idea 149). */
export const openPledges = (mail: Source, mine: (addr: string) => boolean, last: LastWords | undefined, now: number): Pledge[] => {
  const [today, until] = span(now);
  const me = mine(mail.row.fromAddr);
  return reading(mail, mine, today, until)
    .pledges()
    .filter((p) => !p.asked || !last || mail.row.date >= (me ? last.theirs : last.mine));
};
export const paperOf = (mail: Source, mine: (addr: string) => boolean, now: number) => reading(mail, mine, ...span(now)).paper();

// "Our answer by Friday", "send it by Friday": something the person has to do, not "it arrives by Friday".
const YOUR_MOVE =
  /(?<![\p{L}\p{N}])(need|answer|reply|respond|response|confirm\p{L}*|let (?:me|us) know|send (?:it|us|me|them|your|the)|deadline|due|submit|sign|register|rsvp|hold|held|valid|return|odgovor\p{L}*|potvrd\p{L}*|poša?lj\p{L}*|javi\p{L}*|dostav\p{L}*|prijav\p{L}*|rok|vrijedi)(?![\p{L}\p{N}])/iu;

/** Everything ahead in these mails (newest first), by day. `now` in seconds; `answers` are the ones given in Tern, by
 * account and event, `elsewhere` the ones the person's calendar has, by event. */
export function comingIn(
  mails: Source[],
  mine: (addr: string) => boolean,
  skip: ReadonlySet<string>,
  now: number,
  answers: ReadonlyMap<string, Answer> = new Map(),
  elsewhere: ReadonlyMap<string, Answer> = new Map(),
): Coming[] {
  const [today, until] = span(now);
  const last = lastWords(mails);
  const out: Coming[] = [];
  // A conversation's newest mail that names a day has the word: "let's make it Friday" replaces Thursday.
  const planned = new Set<string>();
  const seen = new Set<string>();
  const events = new Set<string>();
  for (const mail of mails) {
    const { row, mine: sent } = mail;
    const read = reading(mail, mine, today, until);
    const text = read.text;
    const thread = threadOf(row);
    const add = (c: Omit<Coming, "key" | "row" | "owed" | "read" | "invite"> & { key?: string; index: number; length: number }) => {
      const { index, length, ...rest } = c;
      const key = c.key ?? `${thread}:${dayKey(new Date(c.at * 1000))}`;
      if (skip.has(key) || seen.has(key)) return;
      seen.add(key);
      out.push({ ...rest, key, row, read: around(text, index, length), owed: [], invite: null });
    };
    // An invitation says its day itself. The newest word on an event counts: called off, or the person said no.
    const invite = read.invite();
    if (invite && invite.method !== "reply") {
      const event = `${row.accountId}:${invite.uid}`;
      planned.add(thread);
      if (events.has(event)) continue;
      events.add(event);
      const answer = answers.get(event) ?? elsewhere.get(invite.uid);
      // An all-day one ends at the midnight after its last day.
      const ahead = invite.at >= today || (invite.end ?? 0) > today;
      if (invite.method !== "cancel" && answer !== "no" && ahead && invite.at < until && !skip.has(event)) {
        const state = answer ? "" : invite.method === "request" && !sent ? ", not answered" : "";
        out.push({
          key: event, kind: "plan", at: Math.max(invite.at, today), end: invite.end, allDay: invite.allDay, what: invite.what, from: `${nameOf(row)}${answer === "maybe" ? ", you said maybe" : state}`,
          amount: null, where: invite.where || null, read: { before: "", said: `Invitation: ${invite.what}`, after: oneLine(text).slice(0, 90) },
          owed: read.pledges().filter((p) => p.yours), row, invite: { answer: answer ?? null, open: invite.method === "request" && !sent, file: invite },
        });
      }
      continue;
    }
    const paper = read.paper();
    if (paper) {
      const ahead = read.paperAhead();
      if (ahead && !planned.has(thread)) {
        planned.add(thread);
        const { kind, found } = ahead;
        const ref = kind === "booking" && paper.reference ? `, booking ${paper.reference}` : "";
        const when = kind === "booking" ? found.when : { at: startOfDay(found.when.at), end: null, allDay: true };
        // A ticket's price is paid; a bill's is still to pay.
        add({ ...when, what: bareSubject(row.subject), amount: kind === "booking" ? null : amountOf(paper), where: kind === "booking" ? read.where() : null, kind, from: `${nameOf(row)}${ref}`, index: found.index, length: found.said.length });
      }
      // An order or an invoice may still arrange something; a receipt's days are over.
      if (ahead || paper.kind === "Receipt" || paper.kind === "Payment") continue;
    }
    const pledges = openPledges(mail, mine, last.get(thread), now);
    const found = planned.has(thread) ? null : read.day();
    // What the mail wants by a day (idea 154) stands on that day, and the other day it names keeps its own line.
    const wanted = read.deadline();
    const deadline = wanted && wanted.when.at >= today && wanted.when.at < until && row.date >= (last.get(thread)?.mine ?? 0) && YOUR_MOVE.test(wanted.when.by ?? "") ? wanted : null;
    const sameDay = (a: number, b: number) => dayKey(new Date(a * 1000)) === dayKey(new Date(b * 1000));
    const from = out.length;
    if (found && !(deadline && sameDay(found.when.at, deadline.when.at))) {
      planned.add(thread);
      add({ ...found.when, kind: "plan", what: bareSubject(row.subject), from: sent ? "You wrote it" : nameOf(row), amount: null, where: read.where(), index: found.index, length: found.said.length });
    }
    const plan = out.length > from ? out[from] : null;
    if (plan) plan.owed = pledges.filter((p) => p.yours);
    let said = false;
    for (const p of pledges) {
      if (p.due == null || p.due < today || p.due >= until) continue;
      // "Lunch on Thursday at 12:30?" is the plan already.
      if (plan && sameDay(plan.at, p.due)) continue;
      const who = p.who === "You" ? (p.yours ? "You said you would" : "You asked") : p.asked ? `${p.who} asked you` : `${p.who} said they would`;
      const index = Math.max(0, text.indexOf(p.text.slice(0, 24)));
      if (deadline && sameDay(p.due, deadline.when.at)) said = true;
      add({ key: p.key, at: p.due, end: null, allDay: true, kind: p.yours ? "yours" : "theirs", who: p.who === "You" ? undefined : p.who, what: p.text, from: `${who}, ${bareSubject(row.subject)}`, amount: null, where: null, index, length: Math.min(p.text.length, text.length - index) });
    }
    if (deadline && !said) {
      add({ at: deadline.when.at, end: null, allDay: deadline.when.allDay, kind: "yours", who: callName(row.fromName, row.fromAddr), what: deadline.when.by!, from: `${callName(row.fromName, row.fromAddr)}, ${bareSubject(row.subject)}`, amount: null, where: null, index: deadline.index, length: deadline.said.length });
    }
  }
  return out.sort(byTime);
}

/** Soonest first; a day's all-day things before its hours. */
export const byTime = (a: Coming, b: Coming) => a.at - b.at || Number(b.allDay) - Number(a.allDay) || (a.row?.date ?? 0) - (b.row?.date ?? 0);

/** What runs at the same time as `c` (idea 162). Two things with no end are an hour each. */
export function clashes(c: { at: number; end: number | null; allDay: boolean; key?: string; free?: boolean }, others: Coming[]): Coming[] {
  if (c.allDay || c.free) return [];
  const end = (x: { at: number; end: number | null }) => x.end ?? x.at + 3600;
  return others.filter((o) => o.key !== c.key && !o.allDay && !o.free && o.at < end(c) && end(o) > c.at);
}

export type ComingDay = { day: string; date: Date; today: boolean; /** Said above the first day of a later month. */ month: string | null; rows: Coming[] };

export function comingDays(list: Coming[], now = new Date()): ComingDay[] {
  const days: ComingDay[] = [];
  let month = `${now.getFullYear()}-${now.getMonth()}`;
  for (const c of list) {
    const date = new Date(c.at * 1000);
    const day = dayKey(date);
    let last = days.at(-1);
    if (last?.day !== day) {
      const here = `${date.getFullYear()}-${date.getMonth()}`;
      const name = date.toLocaleDateString(undefined, { month: "long", ...(date.getFullYear() !== now.getFullYear() && date.getMonth() !== 0 ? { year: "numeric" } : {}) });
      last = { day, date, today: day === dayKey(now), month: here === month ? null : name, rows: [] };
      month = here;
      days.push(last);
    }
    last.rows.push(c);
  }
  return days;
}

/** A name short enough for the middle of a line: "Offsite" for "Offsite on Monday: the plan for the day", and what a
 * ticket is for. */
export function shortName(c: Pick<Coming, "what" | "kind">): string {
  const said = c.kind === "booking" && c.what.includes(": ") ? c.what.split(": ").slice(1).join(": ") : c.what.split(/[:,(?]|\s(?:on|at|for|with|in|u|na|za|sa)\s/i)[0].trim();
  const name = said.length > 2 ? said : c.what;
  return name.length > 34 ? `${name.slice(0, 32).trim()}…` : name;
}

/** Two things in one line: "Offsite, then Rail tickets", "Answer Priya, then Tomas". A question is said by who waits
 * for it, as its own words would be cut off. */
function firstThen(first: Coming, second: Coming): string {
  const verb = (c: Coming) => (c.who ? (c.kind === "yours" ? "Answer" : "Hear from") : "");
  const [a, b] = [verb(first), verb(second)];
  const then = b ? (a === b ? second.who : `${b.toLowerCase()} ${second.who}`) : shortName(second);
  return `${a ? `${a} ${first.who}` : shortName(first)}, then ${then}`;
}

const longWeekday = new Intl.DateTimeFormat(undefined, { weekday: "long" });
const WORDS = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
export type NextDay = { /** The first of that day, to open Coming up at. */ key: string; what: string; under: string; when: string };

/** The next days that hold something, a line each, for the morning (idea 146): three of the five from today on. */
export function nextDays(list: Coming[], now = Date.now()): NextDay[] {
  const days = comingDays(list.filter((c) => daysTo(c.at, now) <= 4 && (c.allDay || daysTo(c.at, now) > 0 || (c.end ?? c.at) * 1000 >= now)), new Date(now));
  return days.slice(0, 3).map(({ rows }) => {
    const [first, second] = rows;
    const timed = rows.find((c) => !c.allDay);
    const away = daysTo(first.at, now);
    const day = away === 0 ? "today" : away === 1 ? "tomorrow" : longWeekday.format(new Date(first.at * 1000));
    const when = !timed ? day : away === 0 ? clock(timed.at) : weekdayClock(timed.at);
    if (!second) {
      const bill = first.kind === "bill" && first.amount && first.row;
      return bill
        ? { key: first.key, what: `${callName(bill.fromName, bill.fromAddr)}, ${first.amount} due`, under: first.what, when }
        : { key: first.key, what: first.what, under: first.kind === "bill" ? `Due, ${first.from}` : first.from, when };
    }
    const together = rows.filter((c) => clashes(c, rows).length).length;
    const many = `${WORDS[rows.length] ?? rows.length} things ${away <= 1 ? day : `on ${day}`}`;
    return { key: first.key, what: firstThen(first, second), under: together ? `${many}, ${(WORDS[together] ?? String(together)).toLowerCase()} at the same time` : many, when };
  });
}
