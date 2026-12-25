// Search box filter chip parsing: splits known filters (`from:ada`, `subject:"weekly sync"`, `-in:archive`) into
// chips once completed by whitespace, while leaving typed words and mid-string spaces untouched.

const FILTER_KEYS = new Set([
  "from",
  "to",
  "cc",
  "with",
  "subject",
  "filename",
  "is",
  "has",
  "in",
  "label",
  "before",
  "after",
  "newer_than",
  "newer",
  "older_than",
  "older",
  "larger",
  "smaller",
]);

type Span = { start: number; end: number; text: string };

/** Scans whitespace-delimited tokens while keeping quoted phrases (and quoted filter values like `subject:"a b"`)
 * together as one token, even while the closing quote is still being typed. */
function scan(input: string): Span[] {
  const out: Span[] = [];
  let i = 0;
  while (i < input.length) {
    while (i < input.length && /\s/.test(input[i])) i++;
    if (i >= input.length) break;
    const start = i;
    let quoted = false;
    while (i < input.length) {
      const ch = input[i];
      if (ch === '"') quoted = !quoted;
      else if (/\s/.test(ch) && !quoted) break;
      i++;
    }
    out.push({ start, end: i, text: input.slice(start, i) });
  }
  return out;
}

/** Whether `token` is a complete, known search filter (balanced quotes, non-empty value). */
export function isFilterToken(token: string): boolean {
  const body = token.startsWith("-") ? token.slice(1) : token;
  const colon = body.indexOf(":");
  if (colon <= 0) return false;
  const key = body.slice(0, colon).toLowerCase();
  const value = body.slice(colon + 1);
  if (!FILTER_KEYS.has(key) || !value) return false;
  let quotes = 0;
  for (const ch of value) if (ch === '"') quotes++;
  if (quotes % 2 !== 0) return false;
  return value.replaceAll('"', "").trim().length > 0;
}

/** Splits a search query into completed filter chips and the remaining free-text words, preserving spacing in the
 * typed words so editing mid-string never jumps the cursor or eats spaces. */
export function splitSearch(query: string): { chips: string[]; words: string } {
  const spans = scan(query);
  if (!spans.length) return { chips: [], words: query };
  const trailingSpace = /\s$/.test(query);
  const chipSpans: Span[] = [];
  for (let i = 0; i < spans.length; i++) {
    const isLast = i === spans.length - 1;
    if (isFilterToken(spans[i].text) && (!isLast || trailingSpace)) {
      chipSpans.push(spans[i]);
    }
  }
  if (!chipSpans.length) return { chips: [], words: query };
  // Fast path: every chip sits in a contiguous prefix (the common case), so words are the exact tail substring.
  const allLeading = chipSpans.every((c, idx) => c === spans[idx]);
  if (allLeading) {
    const after = query.slice(chipSpans[chipSpans.length - 1].end);
    return {
      chips: chipSpans.map((c) => c.text),
      words: after.startsWith(" ") ? after.slice(1) : after.trimStart(),
    };
  }
  // A filter was just completed after some words: remove only the chip spans and their single following separator.
  let words = "";
  let pos = 0;
  for (const c of chipSpans) {
    let before = query.slice(pos, c.start);
    let end = c.end;
    if (query[end] === " ") end++;
    else if (before.endsWith(" ")) before = before.slice(0, -1);
    words += before;
    pos = end;
  }
  words += query.slice(pos);
  return { chips: chipSpans.map((c) => c.text), words };
}

/** Updates the free-text part of the query while keeping existing chips intact (including when the text is cleared
 * by Backspace). */
export function setSearchWords(currentQuery: string, text: string): string {
  const { chips } = splitSearch(currentQuery);
  if (!chips.length) return text;
  if (!text) return `${chips.join(" ")} `;
  return `${chips.join(" ")} ${text}`;
}

/** Removes one filter chip while keeping the rest and the typed words. */
export function dropSearchChip(currentQuery: string, chip: string): string {
  const { chips, words } = splitSearch(currentQuery);
  const idx = chips.lastIndexOf(chip);
  const left = idx >= 0 ? [...chips.slice(0, idx), ...chips.slice(idx + 1)] : chips;
  if (!left.length) return words;
  if (!words) return `${left.join(" ")} `;
  return `${left.join(" ")} ${words}`;
}

/** Adds or removes a quick filter chip while keeping typed words intact. */
export function toggleSearchFilter(currentQuery: string, token: string): string {
  const { chips, words } = splitSearch(currentQuery);
  const left = chips.includes(token) ? chips.filter((c) => c !== token) : [...chips, token];
  if (!left.length) return words;
  if (!words) return `${left.join(" ")} `;
  return `${left.join(" ")} ${words}`;
}
