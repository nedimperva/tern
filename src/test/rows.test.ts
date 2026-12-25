import { describe, expect, it } from "vitest";
import type { ThreadRow } from "../api";
import { asRow, keepRows, keyOf, oneEach, people, sameRow, withBest, withGroups } from "../app/rows";

const row = (over: Partial<ThreadRow> = {}): ThreadRow =>
  ({
    id: 1,
    accountId: 1,
    threadId: "t10",
    folderId: 1,
    uid: 1,
    subject: "Hello",
    fromName: "Ada",
    fromAddr: "ada@example.com",
    date: 100,
    seen: false,
    flagged: false,
    snippet: "",
    hasAttachments: false,
    labels: ["Work"],
    snoozedUntil: null,
    count: 2,
    unread: 1,
    participants: ["Ada"],
    ...over,
  }) as ThreadRow;

describe("keyOf", () => {
  it("names the conversation, not its newest message", () => {
    expect(keyOf(row({ id: 1 }))).toBe(keyOf(row({ id: 2 })));
    expect(keyOf(row({ accountId: 2 }))).not.toBe(keyOf(row()));
  });
});

describe("keepRows", () => {
  it("keeps the old object for a row that did not change, labels compared by value", () => {
    const old = [row(), row({ threadId: "t11" })];
    const next = [row(), row({ threadId: "t11", unread: 0 })];
    const kept = keepRows(old, next);
    expect(kept[0]).toBe(old[0]);
    expect(kept[1]).toBe(next[1]);
  });

  it("takes a new message in the conversation as a change", () => {
    const old = [row()];
    const kept = keepRows(old, [row({ id: 2, date: 200 })]);
    expect(kept[0]).not.toBe(old[0]);
  });

  it("returns the new rows as they are when there were none", () => {
    const next = [row()];
    expect(keepRows([], next)).toBe(next);
  });
});

describe("sameRow", () => {
  it("sees a field more or less as a change", () => {
    expect(sameRow({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(sameRow({ a: [1] }, { a: [1] })).toBe(true);
  });
});

describe("asRow", () => {
  it("shows a search hit as a one-message conversation", () => {
    const hit = asRow({ ...row(), seen: true, fromName: "" });
    expect(hit).toMatchObject({ count: 1, unread: 0, snoozedUntil: null, participants: ["ada@example.com"] });
  });
});

describe("oneEach", () => {
  it("shows a conversation once, led by its newest match, and remembers where the others are", () => {
    const found = [row({ id: 12, threadId: "a", folderId: 3 }), row({ id: 11, threadId: "a", folderId: 1 }), row({ id: 10, threadId: "b" }), row({ id: 9, threadId: "a", folderId: 1 })];
    const got = oneEach(found);
    expect(got.map((r) => r.id)).toEqual([12, 10]);
    expect(got[0].folders).toEqual([1]);
    expect(got[1]).toBe(found[2]);
  });
  it("adds a page under the rows above it", () => {
    const above = [row({ id: 12, threadId: "a", folderId: 1 })];
    const got = oneEach([row({ id: 8, threadId: "a", folderId: 1 }), row({ id: 7, threadId: "c" })], above);
    expect(got.map((r) => r.id)).toEqual([12, 7]);
    expect(got[0]).toBe(above[0]);
  });
});

describe("withBest", () => {
  const found = Array.from({ length: 10 }, (_, i) => row({ id: 100 - i, threadId: `t${i}` }));
  it("puts the best matches first, each result once", () => {
    const got = withBest([found[6], row({ id: 5, threadId: "old" })], found);
    expect(got.map((r) => r.id).slice(0, 4)).toEqual([94, 5, 100, 99]);
    expect(got).toHaveLength(11);
    expect(got.filter((r) => r.best).map((r) => r.id)).toEqual([94, 5]);
  });
  it("leaves a short list, or one that starts with them, as it is", () => {
    expect(withBest([found[6]], found.slice(3))).toHaveLength(7);
    expect(withBest([found[1], found[0]], found)).toBe(found);
  });
});

describe("people", () => {
  it("makes a row per sender, newest first, the rest grouped under it", () => {
    const rows = [
      row({ id: 3, threadId: "t3", fromAddr: "Ada@example.com" }),
      row({ id: 2, threadId: "t2", fromAddr: "bo@example.com" }),
      row({ id: 1, threadId: "t1", fromAddr: "ada@example.com" }),
      row({ id: 4, threadId: "t4", accountId: 2, fromAddr: "ada@example.com" }),
    ];
    const grouped = people(rows);
    expect(grouped.map((r) => r.id)).toEqual([3, 2, 4]);
    expect(grouped[0].group?.map((r) => r.id)).toEqual([1]);
    expect(withGroups(grouped).map((r) => r.id)).toEqual([3, 1, 2, 4]);
  });
});
