// The conversation list's rows: how they are told apart across reloads, and how a reload keeps the ones that did
// not change. Plain functions, so they are unit-tested (src/test/rows.test.ts).

import type { MessageRow, ThreadRow } from "../api";

/** A conversation's identity across reloads: its newest message, and so the row's id, changes as mail arrives. */
export const keyOf = (r: MessageRow) => `${r.accountId}:${r.threadId}`;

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
export function keepRows<T extends MessageRow>(old: T[], next: T[]): T[] {
  if (!old.length) return next;
  const before = new Map(old.map((r) => [keyOf(r), r]));
  return next.map((r) => {
    const was = before.get(keyOf(r));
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

/** A search's results, a row for each conversation (idea 169): the newest mail that matched leads it, and `folders` is
 * where the others are. `shown`: the rows above, which take the matches of theirs that come later. */
export function oneEach(found: ThreadRow[], shown: ThreadRow[] = []): ThreadRow[] {
  const by = new Map(shown.map((r) => [keyOf(r), r]));
  for (const r of found) {
    const first = by.get(keyOf(r));
    if (!first) by.set(keyOf(r), r);
    else if (first.folderId !== r.folderId && !first.folders?.includes(r.folderId))
      by.set(keyOf(r), { ...first, folders: [...(first.folders ?? []), r.folderId] });
  }
  return [...by.values()];
}

/** A search's results with its best matches first, each conversation once. */
export const withBest = (best: ThreadRow[], found: ThreadRow[]): ThreadRow[] => {
  const at = new Map(found.map((r, i) => [keyOf(r), i]));
  // A handful of results is read at a glance, and the best ones on top already need no moving.
  if (!best.length || found.length < 8 || best.every((b) => (at.get(keyOf(b)) ?? best.length) < best.length)) return found;
  const led = new Set(best.map(keyOf));
  const others = (b: ThreadRow) => {
    const r = found[at.get(keyOf(b)) ?? -1];
    return r ? [r.folderId, ...(r.folders ?? [])].filter((f) => f !== b.folderId) : [];
  };
  return [...best.map((b) => ({ ...b, folders: others(b), best: true })), ...found.filter((r) => !led.has(keyOf(r)))];
};

/** A mail shown like a conversation row, before its conversation is read. */
export const asRow = (m: MessageRow): ThreadRow => ({
  ...m,
  snoozedUntil: null,
  count: 1,
  unread: m.seen ? 0 : 1,
  participants: [m.fromName || m.fromAddr],
});
