// What the mail asks, by when, and who owes an answer: read once for every place that says so (the morning, the dots in
// the list, the one-at-a-time run, Waiting, Coming up, the sidebar's counts, an invitation's "The same day", the snooze
// calendar), so they all say the same. All from this computer.

import { batch, createEffect, createMemo, createRoot, createSignal, on, onCleanup } from "solid-js";
import { api, type ThreadRow, type WaitingMail } from "../api";
import { bareSubject, type Coming, comingIn, LOOK_BACK, readAll, type Source, threadOf } from "../coming";
import { dayKey } from "../dateRange";
import { screen, start } from "../day";
import type { Answer } from "../invite";
import { callName } from "../names";
import { type Needs, needsIn } from "../needs";
import { settings } from "../settings";
import { clock, daysTo } from "../times";
import { type Waiting, WAITING_DAYS, waitingGroups, waitingIn, waitingKey } from "../waiting";
import { isMine } from "./actions";
import { hasCalendars } from "./calendars";
import { mailTick, toolScreen } from "./state";

const now = () => Math.floor(Date.now() / 1000);

async function aheadSources(): Promise<Source[]> {
  const since = now() - LOOK_BACK * 86_400;
  const [people, papers] = await Promise.all([api.aheadCandidates(since), api.paperCandidates(since)]);
  const byId = new Map<number, Source>();
  for (const { text, mine, invite, ...row } of people) byId.set(row.id, { row, text, mine, invite });
  for (const [row, text] of papers) if (!byId.has(row.id)) byId.set(row.id, { row, text, mine: false });
  return [...byId.values()].sort((a, b) => b.row.date - a.row.date);
}

const [sources, setSources] = createSignal<Source[] | null>(null);
/** What the person answered, by account and event: `accountId:uid`. */
const [answers, setAnswers] = createSignal<ReadonlyMap<string, Answer>>(new Map());
export { answers };
const [asked, setAsked] = createSignal<WaitingMail[] | null>(null);
const [putAway, setPutAway] = createSignal<ThreadRow[]>([]);
/** The snoozed conversations, the next to come back first. */
export const snoozed = putAway;
// Nudged just now: gone at once, before the copy in Sent is back.
const [nudged, setNudged] = createSignal<ReadonlySet<string>>(new Set());
/** Why nothing could be read, for a screen that has nothing else to show. */
export const [aheadError, setAheadError] = createSignal("");

/** The one of Coming up that is open, by key: the morning and an invitation open the screen at it. */
export const [comingAt, setComingAt] = createSignal<string | null>(null);

export const answerKey = (accountId: number, uid: string) => `${accountId}:${uid}`;

/** Keeps an answer to an invitation, and shows it everywhere at once; null takes it back. */
export async function keepAnswer(accountId: number, uid: string, answer: Answer | null) {
  const next = new Map(answers());
  if (answer) next.set(answerKey(accountId, uid), answer);
  else next.delete(answerKey(accountId, uid));
  setAnswers(next);
  await api.setInviteAnswer(accountId, uid, answer);
}

export const setNudgedFor = (key: string, on: boolean) => {
  const next = new Set(nudged());
  if (on) next.add(key);
  else next.delete(key);
  setNudged(next);
};

let running: Promise<void> | null = null;
let stale = false;
let readAt = 0;

/** Reads it all again. A second ask while one runs waits for a fresh one after it. */
export function readAhead(): Promise<void> {
  if (running) {
    stale = true;
    return running;
  }
  running = (async () => {
    do {
      stale = false;
      try {
        const [mails, given, waits, away] = await Promise.all([
          aheadSources(),
          api.inviteAnswers(),
          api.waitingCandidates(now() - WAITING_DAYS * 86_400),
          api.listThreads({ role: "snoozed" }, null, 500),
        ]);
        await readAll(mails, isMine, now(), () => new Promise((r) => setTimeout(r)));
        batch(() => {
          setAnswers(new Map(given.map((a) => [answerKey(a.accountId, a.uid), a.answer])));
          setAsked(waits);
          setPutAway(away);
          setSources(mails);
          setAheadError("");
        });
      } catch (e) {
        setAheadError(String(e));
      }
    } while (stale);
    readAt = Date.now();
    running = null;
  })();
  return running;
}

// Made on first use: made on loading this file, they would read signals of files that load after it.
let made: { dayNotes: () => ReadonlyMap<string, string[]>; backBy: () => ReadonlyMap<string, number>; coming: () => Coming[] | null; waitingList: () => Waiting[] | null; waitingBy: () => ReadonlyMap<string, Waiting>; needs: () => Needs | null } | undefined;
const store = () =>
  (made ??= createRoot(() => {
    const done = createMemo(() => new Set(settings.promisesDone));
    const coming = createMemo(() => {
      const mails = sources();
      return mails && comingIn(mails, isMine, new Set([...settings.comingHidden, ...settings.promisesDone]), now(), answers());
    });
    const waitingList = createMemo(() => {
      const mails = asked();
      return mails && waitingIn(mails, new Set(settings.waitingLetGo), now()).filter((w) => !nudged().has(waitingKey(w)));
    });
    const needs = createMemo(() => {
      const s = start();
      const mails = sources();
      return s && mails && coming() ? needsIn(s.needYou, mails, coming()!, isMine, done(), now()) : null;
    });
    const waitingBy = createMemo(() => new Map((waitingList() ?? []).map((w) => [threadOf(w), w])));
    const backBy = createMemo(() => new Map(putAway().flatMap((r) => (r.snoozedUntil == null ? [] : [[threadOf(r), r.snoozedUntil] as const]))));
    const dayNotes = createMemo(() => {
      const on = new Map<string, string[]>();
      const add = (at: number, said: string) => {
        const key = dayKey(new Date(at * 1000));
        on.set(key, [...(on.get(key) ?? []), said]);
      };
      for (const c of coming() ?? []) add(c.at, `${c.kind === "bill" && c.row ? callName(c.row.fromName, c.row.fromAddr) : c.what}${c.amount ? `, ${c.amount} due` : c.allDay ? "" : `, ${clock(c.at)}`}`);
      for (const r of putAway()) if (r.snoozedUntil != null) add(r.snoozedUntil, `${bareSubject(r.subject)} comes back, ${clock(r.snoozedUntil)}`);
      return on;
    });
    return { dayNotes, backBy, coming, waitingList, waitingBy, needs };
  }));

/** The days ahead the mail names; null until read. */
export const coming = () => store().coming();
/** Who owes the person an answer, as the Waiting screen lists it; null until read. */
export const waitingList = () => store().waitingList();
/** The same, longest first, without those whose reminder is still to ring. */
export const waitingNow = () => waitingGroups(waitingList() ?? [], now()).flatMap((g) => g.rows).filter((w) => w.remind == null || w.remind <= now());
/** The one about this conversation, if it waits. */
export const waitingFor = (r: { accountId: number; threadId: string } | null | undefined) => (r ? store().waitingBy().get(threadOf(r)) : undefined);
/** When a conversation comes back, if it is snoozed or has a reminder (idea 163). */
export const backAt = (r: { accountId: number; threadId: string } | null | undefined) => (r ? store().backBy().get(threadOf(r)) : undefined);
/** How many of them, for the sidebar. A calendar can hold a year of meetings, so with one it is the next seven days. */
export const comingCount = () => ({
  count: () => (hasCalendars() ? (coming() ?? []).filter((c) => daysTo(c.at) < 7) : (coming() ?? [])).length,
  counts: hasCalendars() ? "in the next 7 days" : "ahead",
});
/** What is on each day still ahead, by `dayKey`: Coming up, and the snoozed mail that returns then (idea 164). */
export const dayNotes = () => store().dayNotes();
/** What needs the person, and how much came in that asks nothing; null until read. */
export const needs = () => store().needs();
export const needRows = (): ThreadRow[] => needs()?.list.map((n) => n.row) ?? [];

/** Reads it on starting and again as mail comes and goes. App runs this once. */
export function watchAhead() {
  let timer: number | undefined;
  // A screen that shows it waits for nothing; behind them, a burst of changes is read once.
  const watched = () => screen() || toolScreen() === "waiting" || toolScreen() === "coming";
  const soon = (least: number) => {
    clearTimeout(timer);
    timer = window.setTimeout(() => void readAhead(), watched() ? 0 : Math.max(least, readAt + 5000 - Date.now()));
  };
  soon(1500);
  createEffect(on(mailTick, () => soon(0), { defer: true }));
  // A day begins while Tern stays open.
  const hourly = window.setInterval(() => soon(0), 3_600_000);
  onCleanup(() => (clearTimeout(timer), clearInterval(hourly)));
}
