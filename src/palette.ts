// What the command palette lists and in what order (docs/design/ui.md §4.3): pure, so the order can be tested.

export type Command = {
  name: string;
  keys?: string;
  group?: string;
  run?: () => void;
  /** Said in grey after the name: what a short name leaves out, who a mail is with. */
  detail?: string;
  /** Other words it is found by, never shown: "archive" finds Done. */
  also?: string;
  /** Takes mail away (Trash, spam, a block): listed like the rest, but never the row that Enter runs until the
   * arrows or the pointer pick it (idea 167). */
  careful?: boolean;
  /** A command that needs a choice ("Move to…"): Enter or Tab shows these instead, under its name. */
  args?: () => Command[];
};

/** A row of the palette: the command, the letters that matched, and the heading over it. */
export type Match = { c: Command; at: number[]; group: string };

/**
 * How well `query` matches `text`, and where: a prefix beats letters that start words ("gti" → "Go To Inbox"),
 * which beat letters anywhere in order. Null when the letters are not all there.
 */
export function fuzzy(text: string, query: string): { score: number; at: number[] } | null {
  const t = text.toLowerCase();
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (!q) return { score: 0, at: [] };
  if (t.startsWith(q)) return { score: 3000 - t.length, at: [...q].map((_, i) => i) };
  // Each letter starts a word, or carries on straight after the letter before it.
  const wordStart = (i: number) => i === 0 || /[\s\-/—(.]/.test(t[i - 1]);
  let at: number[] = [];
  let next = 0;
  for (let i = 0; i < t.length && next < q.length; i++) {
    const follows = at.length > 0 && at[at.length - 1] === i - 1;
    if (t[i] === q[next] && (wordStart(i) || follows)) {
      at.push(i);
      next++;
    }
  }
  if (next === q.length) return { score: 2000 - t.length, at };
  at = [];
  next = 0;
  for (let i = 0; i < t.length && next < q.length; i++) {
    if (t[i] === q[next]) {
      at.push(i);
      next++;
    }
  }
  if (next < q.length) return null;
  return { score: 1000 - (at[at.length - 1] - at[0]) - t.length / 10, at };
}

const RECENT = 3;
/** The headings of the empty palette, in order; one not named here stands before the last. */
const ORDER = ["Go to", "Actions", "Saved searches", "Accounts", "Settings"];
const LAST = "Moving around";

/** Under the "Go to" heading a place is only its name. */
const inGroup = (c: Command): Command => (c.group === "Go to" ? { ...c, name: c.name.replace(/^Go to (?=\S)/, "") } : c);

/** Nothing typed yet: what can be done with the mail in hand, the last commands run, then everything by its group. */
export function starting(first: Command[], all: Command[], remembered: string[]): Match[] {
  const row = (c: Command, group: string): Match => ({ c: inGroup(c), at: [], group });
  const above = new Set(first.flatMap((c) => c.keys ?? []));
  const rest = all.filter((c) => !c.keys || !above.has(c.keys));
  const byName = new Map(rest.map((c) => [c.name, c]));
  const recent = remembered
    .flatMap((n) => byName.get(n) ?? [])
    .filter((c) => !c.careful)
    .slice(0, RECENT);
  const place = (c: Command) => {
    const at = ORDER.indexOf(c.group ?? "Actions");
    return c.group === LAST ? ORDER.length + 1 : at < 0 ? ORDER.length : at;
  };
  return [
    ...first.map((c) => row(c, c.group ?? "")),
    // The name whole: Recent mixes places with actions.
    ...recent.map((c): Match => ({ c, at: [], group: "Recent" })),
    ...rest
      .filter((c) => !recent.includes(c))
      .sort((a, b) => place(a) - place(b))
      .map((c) => row(c, c.group ?? "Actions")),
  ];
}

/** Words typed: the people and mail found for them, then the commands. A command whose name (or other word) starts
 * with what was typed goes first, so "set" stays Settings while a Seth is found; one that takes mail away never does. */
export function ranked(all: Command[], found: Command[], words: string, remembered: string[]): Match[] {
  const q = words.trim().toLowerCase();
  const scored = all
    .flatMap((c) => {
      const byName = fuzzy(c.name, q);
      const byWord = ` ${c.also ?? ""} ${c.detail ?? ""}`.toLowerCase().includes(` ${q}`) ? 1900 : 0;
      if (!byName && !byWord) return [];
      const m = byName && byName.score >= byWord ? byName : { score: byWord, at: byName && byName.score >= 1500 ? byName.at : [] };
      // A command run before gets a little ahead of an equal match.
      // Found by a word its row does not show: the row says it ("Done  archive").
      const word = !byName && !c.detail ? c.also?.split(" ").find((w) => w.toLowerCase().startsWith(q)) : undefined;
      return [{ c: word ? { ...c, detail: word } : c, at: m.at, score: m.score + (remembered.includes(c.name) ? 50 : 0) }];
    })
    .sort((a, b) => b.score - a.score);
  const leads = (c: Command) => !c.careful && (c.name.toLowerCase().startsWith(q) || ` ${c.also ?? ""}`.toLowerCase().includes(` ${q}`));
  const tight = scored.filter((m) => m.score >= 1500);
  const first = found.length ? tight.filter((m) => leads(m.c)) : [];
  const rest = tight.filter((m) => !first.includes(m));
  // Letters that only happen to come in order ("sno" in "Who fills your inbox") wait under their own heading, a few
  // at most (idea 35), and only while nothing better was found.
  const loose = found.length ? [] : scored.filter((m) => m.score < 1500);
  const under = (group: string) => (m: { c: Command; at: number[] }): Match => ({ c: m.c, at: m.at, group });
  const heading = found.length ? "Commands" : "";
  const hits = (c: Command) => {
    const m = fuzzy(c.name, q);
    const at = c.name.toLowerCase().indexOf(q);
    return at >= 0 ? [...q].map((_, i) => at + i) : m && m.score >= 1500 ? m.at : [];
  };
  return [
    ...first.map(under(heading)),
    ...found.map((c): Match => ({ c, at: hits(c), group: c.group ?? "" })),
    ...rest.map(under(heading)),
    ...(tight.length ? loose.slice(0, 3).map(under("Looser matches")) : loose.map(under(""))),
  ];
}

/** The row lit before anyone chose one: the first that is safe to run by habit, or none. */
export const firstLit = (rows: Match[]) => rows.findIndex((m) => !m.c.careful);
