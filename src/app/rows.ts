// The conversation list's rows: how they are told apart across reloads, and how a reload keeps the ones that did
// not change. Plain functions, so they are unit-tested (src/test/rows.test.ts).

import type { MessageRow, ThreadRow } from "../api";

/** A conversation's identity across reloads: its newest message, and so the row's id, changes as mail arrives. */
export const keyOf = (r: MessageRow) => `${r.accountId}:${r.threadId}`;

/** A list row's unique identity: search results can hold several messages from one conversation, so each hit is
 * keyed by its message id; conversation lists keep keying by conversation. */
export const rowKey = (r: MessageRow & { searchHit?: boolean }) => (r.searchHit ? `m:${r.id}` : keyOf(r));

/** New people decides about people, not conversations: a row per sender, their newest conversation first and the
 * rest in `group`, so a choice reaches all they sent. */
export function people(rows: ThreadRow[]): ThreadRow[] {
  const by = new Map<string, ThreadRow>();
  for (const r of rows) {
    const who = `${r.accountId}:${r.fromAddr.toLowerCase()}`;
    const first = by.get(who);
    if (first) first.group = [...(first.group ?? []), r];
    else by.set(who, { ...r, group: [] });
  }
  return [...by.values()];
}

/** The rows and every conversation grouped under them. */
export const withGroups = (rows: ThreadRow[]) => rows.flatMap((r) => [r, ...(r.group ?? [])]);

/** `next`, with each row that did not change kept as the very object it was, so the list's <For> keeps its
 * element instead of making it again: during a backfill the list reloads many times a second. */
export function keepRows<T extends MessageRow & { searchHit?: boolean }>(old: T[], next: T[]): T[] {
  if (!old.length) return next;
  const before = new Map(old.map((r) => [rowKey(r), r]));
  return next.map((r) => {
    const was = before.get(rowKey(r));
    return was && sameRow(was, r) ? was : r;
  });
}

export function sameRow(a: object, b: object): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => {
    const x = (a as Record<string, unknown>)[k];
    const y = (b as Record<string, unknown>)[k];
    return x === y || (typeof x === "object" && typeof y === "object" && JSON.stringify(x) === JSON.stringify(y));
  });
}

/** A search's results with its best matches first, each of them once. */
export const withBest = (best: ThreadRow[], found: ThreadRow[]): ThreadRow[] => {
  // A handful of results is read at a glance, and the best ones on top already need no moving.
  if (!best.length || found.length < 8 || best.every((b) => found.findIndex((r) => r.id === b.id) < best.length && found.some((r) => r.id === b.id))) return found;
  const ids = new Set(best.map((r) => r.id));
  return [...best.map((r) => ({ ...r, best: true })), ...found.filter((r) => !ids.has(r.id))];
};

/** A search hit shown like a conversation row. `searchHit` gives it message-level identity in the results list. */
export const asRow = (m: MessageRow, searchHit = false): ThreadRow => ({
  ...m,
  snoozedUntil: null,
  count: 1,
  unread: m.seen ? 0 : 1,
  participants: [m.fromName || m.fromAddr],
  ...(searchHit ? { searchHit: true } : {}),
});
