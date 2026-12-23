// The words searched for, lit up in a conversation opened from the results, so the reason it was found is in view.
// Drawn with the CSS Custom Highlight API like marks (marks.ts): the message's own markup is never touched.

import { findIn } from "./find";
import { docOf, windowOf } from "./frames";

/** The words a search looks for: filters (`from:ada`), left-out words (`-paid`) and OR dropped; a quoted phrase
 * stays whole. */
export function hitWords(query: string): string[] {
  const out: string[] = [];
  for (const m of query.matchAll(/(-?)(?:"([^"]*)"?|(\S+))/g)) {
    const [, minus, phrase, word] = m;
    if (minus || word === "OR") continue;
    if (word && /^[a-z_]+:/i.test(word)) continue;
    const text = (phrase ?? word ?? "").trim();
    if (text.length >= 2) out.push(text.toLowerCase());
  }
  return out;
}

/** Where any of `words` starts a word, or null for none. Search matches prefixes, so "inv" lights up "Invoice". */
function matcher(words: string[]): RegExp | null {
  if (!words.length) return null;
  const any = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${any})`, "giu");
}

/** `text` cut into plain runs and the runs that match, for a list row's subject, names and preview. */
export function litPieces(text: string, words: string[]): (string | { hit: string })[] {
  const pattern = matcher(words);
  if (!pattern) return [text];
  const out: (string | { hit: string })[] = [];
  let at = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    out.push({ hit: m[0] });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

type Highlights = { set(name: string, h: unknown): void; delete(name: string): void };

/** Every hit drawn, in reading order, and the one `N` / `P` (Shift+n / Shift+p) is on (-1 before the first step). */
let drawn: Range[] = [];
let at = -1;

/** No current hit in the window or frame `r` is in. */
function unmark(r: Range) {
  try {
    const w = r.startContainer.ownerDocument?.defaultView as unknown as { CSS?: { highlights?: Highlights } } | null;
    w?.CSS?.highlights?.delete("tern-hit-now");
  } catch {}
}

/** The current hit stands out from the rest (`tern-hit-now`), in the window or frame it is in. */
function markNow() {
  for (const r of drawn) unmark(r);
  const now = drawn[at];
  if (!now) return;
  try {
    const w = now.startContainer.ownerDocument?.defaultView as unknown as {
      CSS?: { highlights?: Highlights };
      Highlight?: new (...r: Range[]) => unknown;
    } | null;
    if (w?.CSS?.highlights && w.Highlight) {
      // Above the plain hits it overlaps.
      const h = new w.Highlight(now) as { priority?: number };
      h.priority = 1;
      w.CSS.highlights.set("tern-hit-now", h);
    }
  } catch {}
}

/** Steps to the next (or previous) word searched for in the open conversation and scrolls it into view; false when
 * none are lit. Wraps at the ends. */
export function jumpHit(step: 1 | -1, show: (r: Range) => void): boolean {
  if (!drawn.length) return false;
  at = (at + step + drawn.length) % drawn.length;
  markNow();
  show(drawn[at]);
  return true;
}

/** Where a card's words are: its frame's body for HTML mail, else its own. Null when its message is folded, or the
 * frame refuses (one on its way out). */
function rootOf(card: HTMLElement): { root: Node; window: Window } | null {
  // WebKit throws, rather than answering null, for a frame it no longer lets us into (one on its way out).
  try {
    const frame = card.querySelector<HTMLIFrameElement>("iframe.active") ?? card.querySelector<HTMLIFrameElement>("iframe");
    const root = frame ? docOf(frame)?.body : card.querySelector(".body");
    const w = frame ? windowOf(frame) : window;
    return root && w ? { root, window: w } : null;
  } catch {
    return null;
  }
}

/** The matches in a message's words, in its text's order, as `find` gives them for each run of text. */
function rangesIn(root: Node, find: (text: string) => Iterable<[number, number]>): Range[] {
  const out: Range[] = [];
  try {
    const doc = root.ownerDocument!;
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n as Text;
      if (text.parentElement?.closest("style, script, .fold")) continue;
      for (const [from, to] of find(text.data)) {
        const range = doc.createRange();
        range.setStart(text, from);
        range.setEnd(text, to);
        out.push(range);
      }
    }
  } catch {}
  return out;
}

/** Draws the ranges of each window as `tern-hit`, and clears the windows that have none. */
function paint(byWindow: Map<Window, Range[]>) {
  for (const [w, ranges] of byWindow) {
    // A mail's frame on its way out (the conversation closing) refuses access and throws; thrown here, in the
    // middle of an update, it stopped the window drawing the next conversation. It needs no clearing anyway.
    try {
      const api = w as unknown as { CSS?: { highlights?: Highlights }; Highlight?: new (...r: Range[]) => unknown };
      const reg = api.CSS?.highlights;
      if (!reg || !api.Highlight) continue;
      if (ranges.length) reg.set("tern-hit", new api.Highlight(...ranges));
      else reg.delete("tern-hit");
    } catch {}
  }
}

const cards = () => document.querySelectorAll<HTMLElement>(".card[data-message]");

/** Lights up `words` in every open message: a word where a word starts (search matches prefixes), a phrase as
 * written. An empty list clears them. */
export function drawHits(words: string[]) {
  const pattern = matcher(words);
  // Reading order: the frames come in the conversation's order, and each one's ranges in its text's order.
  const byWindow = new Map<Window, Range[]>([[window, []]]);
  const next: Range[] = [];
  for (const card of cards()) {
    const at = rootOf(card);
    if (!at) continue;
    const ranges = pattern ? rangesIn(at.root, (t) => [...t.matchAll(pattern)].map((m) => [m.index, m.index + m[0].length])) : [];
    byWindow.set(at.window, [...(byWindow.get(at.window) ?? []), ...ranges]);
    next.push(...ranges);
  }
  // Drawn again for the same words (a frame loaded, a message opened): the step keeps its place if it can.
  at = drawn.length && next.length === drawn.length ? at : -1;
  drawn = next;
  markNow();
  paint(byWindow);
}

/** Lights up what find looks for (src/find.ts) in every open message and says where, by message id: only what can
 * be seen, so nothing inside a folded quote. */
export function drawFound(query: string): Map<number, Range[]> {
  const byWindow = new Map<Window, Range[]>([[window, []]]);
  const out = new Map<number, Range[]>();
  for (const card of cards()) {
    const at = rootOf(card);
    if (!at) continue;
    const ranges = query.trim() ? rangesIn(at.root, (t) => findIn(t, query)).filter((r) => r.getClientRects().length > 0) : [];
    byWindow.set(at.window, [...(byWindow.get(at.window) ?? []), ...ranges]);
    out.set(Number(card.dataset.message), ranges);
  }
  if (!query.trim()) markFound(null);
  paint(byWindow);
  return out;
}

/** The match find is on stands out from the rest. */
export function markFound(range: Range | null) {
  if (drawn[at]) unmark(drawn[at]);
  drawn = range ? [range] : [];
  at = range ? 0 : -1;
  markNow();
}
