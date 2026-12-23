// Find in the open conversation (Ctrl+F, docs/design/ui.md §4.2d): what is typed is looked for anywhere in a word,
// in every message, the folded ones too. Plain functions here, unit-tested in src/test/find.test.ts; the field is
// src/components/FindBar.tsx.

import { createSignal } from "solid-js";

/** The find field is open in the conversation's head. */
export const [finding, setFinding] = createSignal(false);
/** What was last looked for, kept while the window is open. */
export const [findText, setFindText] = createSignal("");

/** The field, so Ctrl+F pressed again selects what is in it. */
export const findBox: { input?: HTMLInputElement } = {};

/** Ctrl+F: the head turns into the field, holding the words selected in the mail when there are some. */
export function openFind(selected = "") {
  const words = selected.replace(/\s+/g, " ").trim();
  if (words && words.length <= 80) setFindText(words);
  setFinding(true);
  queueMicrotask(() => (findBox.input?.focus(), findBox.input?.select()));
}

const PLAIN: Record<string, string> = { đ: "d", ł: "l", ø: "o", ı: "i" };

/** `text` in small letters without their accents, each letter in the place it had: "čekam" is found by "cekam",
 * and a match's place in this text is its place in the mail. */
export function plainLetters(text: string): string {
  return text.replace(/[^ -~]|[A-Z]/g, (c) => {
    const small = c.toLowerCase();
    const bare = PLAIN[small] ?? small.normalize("NFD")[0];
    return bare?.length === c.length ? bare : c;
  });
}

/** Where `query` is in `text`: the start of each match, none over another. Any run of spaces is one space. */
export function findIn(text: string, query: string): [number, number][] {
  const want = plainLetters(query).trim();
  if (!want) return [];
  const pattern = new RegExp(
    want
      .split(/\s+/)
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("\\s+"),
    "g",
  );
  return [...plainLetters(text).matchAll(pattern)].map((m) => [m.index, m.index + m[0].length]);
}

/** One match: which message (by place), and which of the message's matches. */
export type Match = { message: number; nth: number };

/** Every match in reading order, from how many each message holds. */
export const matchesOf = (counts: number[]): Match[] => counts.flatMap((n, message) => Array.from({ length: n }, (_, nth) => ({ message, nth })));

/** What the field says: "2 of 5, in 3 messages", "5 in 3 messages" before the first step, "No matches". */
export function findSays(at: number, matches: Match[], query: string): string {
  if (!query.trim()) return "";
  if (!matches.length) return "No matches";
  const messages = new Set(matches.map((m) => m.message)).size;
  const where = messages > 1 ? `, in ${messages} messages` : "";
  return `${at + 1} of ${matches.length}${where}`;
}
