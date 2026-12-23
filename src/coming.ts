// Coming up (docs/design/ui.md §4.7c): the days still ahead that the person's mail names, each with the sentence it
// came from: plans, what was promised by a day, bills, bookings and renewals. Read on this computer with the same
// finders the companion uses (`facts.ts`, `promises.ts`, `paper.ts`). Plain functions, tested in
// src/test/coming.test.ts.

import type { MessageRow } from "./api";
import { dayKey } from "./dateRange";
import { findWhenSaid, findWhere } from "./facts";
import { type Answer, readInvite } from "./invite";
import { moneyText, readPaper } from "./paper";
import { own, type Pledge, promisesIn } from "./promises";

export type ComingKind = "plan" | "yours" | "theirs" | "bill" | "booking" | "renewal";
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
  amount: string | null;
  where: string | null;
  /** The sentence it was read in, with the words that say it marked, and what stands around them. */
  read: { before: string; said: string; after: string };
  /** What the person owes from the same mail. */
  owed: Pledge[];
  row: MessageRow;
};
export type Source = { row: MessageRow; text: string; mine: boolean; invite?: string | null };

/** How far back mail is read, and how far ahead a day may lie, in days. */
export const LOOK_BACK = 90;
const LOOK_AHEAD = 400;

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

/** The first day still ahead that `text` names. Looks past the ones that are over. */
function dayAhead(text: string, sent: number, from: number, to: number) {
  let offset = 0;
  for (let i = 0; i < 4 && offset < text.length; i++) {
    const found = findWhenSaid(text.slice(offset), sent);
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

/** Everything ahead in these mails (newest first), by day. `now` in seconds. */
export function comingIn(mails: Source[], mine: (addr: string) => boolean, skip: ReadonlySet<string>, now: number, answers: ReadonlyMap<string, Answer> = new Map()): Coming[] {
  const today = new Date(now * 1000).setHours(0, 0, 0, 0) / 1000;
  const until = today + LOOK_AHEAD * 86_400;
  const out: Coming[] = [];
  // A conversation's newest mail that names a day has the word: "let's make it Friday" replaces Thursday.
  const planned = new Set<string>();
  const seen = new Set<string>();
  const events = new Set<string>();
  for (const { row, text: whole, mine: sent, invite: file } of mails) {
    const text = own(whole);
    const thread = `${row.accountId}:${row.threadId}`;
    const said = { id: row.id, fromAddr: row.fromAddr, fromName: row.fromName, bodyText: text, snippet: row.snippet, date: row.date };
    const add = (c: Omit<Coming, "key" | "row" | "owed" | "read"> & { key?: string; index: number; length: number }) => {
      const { index, length, ...rest } = c;
      const key = c.key ?? `${thread}:${dayKey(new Date(c.at * 1000))}`;
      if (skip.has(key) || seen.has(key)) return;
      seen.add(key);
      out.push({ ...rest, key, row, read: around(text, index, length), owed: [] });
    };
    // An invitation says its day itself. The newest word on an event counts: called off, or the person said no.
    const invite = readInvite(file);
    if (invite && invite.method !== "reply") {
      const event = `${row.accountId}:${invite.uid}`;
      planned.add(thread);
      if (events.has(event)) continue;
      events.add(event);
      const answer = answers.get(event);
      if (invite.method !== "cancel" && answer !== "no" && (invite.end ?? invite.at) >= today && invite.at < until && !skip.has(event)) {
        const state = answer ? "" : invite.method === "request" && !sent ? ", not answered" : "";
        out.push({
          key: event, kind: "plan", at: Math.max(invite.at, today), end: invite.end, allDay: invite.allDay, what: invite.what, from: `${nameOf(row)}${answer === "maybe" ? ", you said maybe" : state}`,
          amount: null, where: invite.where || null, read: { before: "", said: `Invitation: ${invite.what}`, after: oneLine(text).slice(0, 90) },
          owed: promisesIn([said], mine).filter((p) => p.yours), row,
        });
      }
      continue;
    }
    const paper = sent ? null : readPaper(row.subject, text, row.hasAttachments);
    if (paper) {
      const amount = paper.amount != null && paper.currency ? moneyText(paper.amount, paper.currency) : null;
      const base = { what: bareSubject(row.subject), amount, end: null, allDay: true, where: null };
      const renews = lineAhead(text, RENEW_LINE, row.date, today, until);
      const due = renews ? null : lineAhead(text, DUE_LINE, row.date, today, until);
      const trip = renews || due || paper.kind !== "Booking" ? null : dayAhead(text, row.date, today, until);
      const found = renews ?? due ?? trip;
      if (found && !planned.has(thread)) {
        planned.add(thread);
        const kind = renews ? "renewal" : due ? "bill" : "booking";
        const ref = kind === "booking" && paper.reference ? `, booking ${paper.reference}` : "";
        const when = kind === "booking" ? found.when : { at: found.when.at, end: null, allDay: true };
        // A ticket's price is paid; a bill's is still to pay.
        add({ ...base, ...when, amount: kind === "booking" ? null : amount, where: kind === "booking" ? findWhere(text) : null, kind, from: `${nameOf(row)}${ref}`, index: found.index, length: found.said.length });
      }
      // An order or an invoice may still arrange something; a receipt's days are over.
      if (found || paper.kind === "Receipt" || paper.kind === "Payment") continue;
    }
    const pledges = promisesIn([said], mine);
    const found = planned.has(thread) ? null : dayAhead(text, row.date, today, until);
    const from = out.length;
    if (found) {
      planned.add(thread);
      add({ ...found.when, kind: "plan", what: bareSubject(row.subject), from: sent ? "You wrote it" : nameOf(row), amount: null, where: findWhere(text), index: found.index, length: found.said.length });
      if (out.length > from) out[from].owed = pledges.filter((p) => p.yours && p.message === row.id);
    }
    for (const p of pledges) {
      if (p.due == null || p.due < today || p.due >= until) continue;
      // "Lunch on Thursday at 12:30?" is the plan already.
      if (found && dayKey(new Date(found.when.at * 1000)) === dayKey(new Date(p.due * 1000))) continue;
      const asked = p.text.endsWith("?") || /^(please|molim)/i.test(p.text);
      const who = p.who === "You" ? (p.yours ? "You said you would" : "You asked") : asked ? `${p.who} asked you` : `${p.who} said they would`;
      const index = Math.max(0, text.indexOf(p.text.slice(0, 24)));
      add({ key: p.key, at: p.due, end: null, allDay: true, kind: p.yours ? "yours" : "theirs", what: p.text, from: `${who}, ${bareSubject(row.subject)}`, amount: null, where: null, index, length: Math.min(p.text.length, text.length - index) });
    }
  }
  return out.sort((a, b) => a.at - b.at || a.row.date - b.row.date);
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
