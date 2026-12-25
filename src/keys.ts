// One table of keys for the whole app (docs/design/ui.md §5). Each binding names its key, the context it works in,
// and what it does; the command palette lists the same table, so every key can be found there.

import { wasQuieted } from "./browserKeys";

/** Where the keyboard is: the conversation list, or an open conversation. */
export type Context = "list" | "conversation";

export type Binding = {
  /** As `keyName` writes it: "j", "J" (Shift+J), "Ctrl+k", "Enter", or a chord "g i". */
  keys: string;
  name: string;
  /** Works only here; anywhere when left out. */
  context?: Context;
  run: () => unknown;
  /** Other words the palette finds it by. */
  also?: string;
  /** Takes mail away: the palette never lights it by itself. */
  careful?: boolean;
  /** Left out of the palette (arrow-key twins of letter keys and the like). */
  hidden?: boolean;
  /** Acts again while the key is held. Only moving around does: a held `e` must not archive row after row. */
  repeat?: boolean;
};

/** A keydown as bindings name it. Shift shows in a letter's case ("J"); for named keys it is spelt out
 * ("Shift+Tab"). */
export function keyName(e: KeyboardEvent): string {
  const key = e.key.length === 1 && (e.ctrlKey || e.metaKey) ? e.key.toLowerCase() : e.key;
  if (e.ctrlKey || e.metaKey) return `Ctrl+${e.shiftKey && key.length === 1 ? key.toUpperCase() : key}`;
  if (e.shiftKey && key.length > 1) return `Shift+${key}`;
  return key;
}

/** How a binding's keys read on a keycap: "Shift J", "Ctrl K", "G then I". */
export function keyLabel(keys: string): string {
  if (keys.includes(" ")) return keys.split(" ").map((k) => k.toUpperCase()).join(" then ");
  const [mod, key] = keys.startsWith("Ctrl+")
    ? ["Ctrl ", keys.slice(5)]
    : keys.startsWith("Shift+")
      ? ["Shift ", keys.slice(6)]
      : ["", keys];
  const shift = key.length === 1 && key !== key.toLowerCase() ? "Shift " : "";
  const names: Record<string, string> = { ArrowDown: "↓", ArrowUp: "↑", Escape: "Esc", "\\": "\\" };
  return `${mod}${shift}${names[key] ?? (key.length === 1 ? key.toUpperCase() : key)}`;
}

/** Whether the event comes from somewhere typing happens, where single keys must not act. */
export function typing(e: KeyboardEvent): boolean {
  const t = e.target;
  if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return true;
  return t instanceof HTMLElement && t.isContentEditable;
}

/** Keys that work while typing and over a dialog too: the palette, quit, and the text size. */
const ANYWHERE = new Set(["Ctrl+k", "Ctrl+q", "Ctrl++", "Ctrl+=", "Ctrl+-", "Ctrl+0"]);

/**
 * A keydown handler for `bindings`. Chords: after a key that starts one ("g"), the next key completes it; anything
 * else cancels it. Bindings for the current context win over context-free ones with the same key.
 */
export function keyHandler(bindings: () => Binding[], context: () => Context, blocked: () => boolean, ran?: (b: Binding) => void) {
  let pending = "";
  return (e: KeyboardEvent) => {
    // Something nearer the keyboard (the compose editor) already handled it: Ctrl+K there is a link.
    if (e.defaultPrevented && !wasQuieted(e)) return;
    const name = keyName(e);
    const all = bindings();
    // A few work from anywhere, the search field included (`ANYWHERE`); everything else waits while a dialog is
    // open or someone is typing (Ctrl+A there selects the text, not every conversation).
    if (!ANYWHERE.has(name) && (blocked() || typing(e))) return;
    if (["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;
    // Enter or Space on a focused button in the companion presses it, not Reply all: its rows are reached with Tab.
    // Elsewhere a button keeps focus after a click, and Enter there still means the key's own action.
    const t = e.target;
    if (!pending && (e.key === "Enter" || e.key === " ") && t instanceof Element && t.closest(".companion :is(button, a[href])")) return;
    const keys = pending ? `${pending} ${name}` : name;
    pending = "";
    const fits = (b: Binding) => b.keys === keys && (!b.context || b.context === context());
    const found = all.find((b) => fits(b) && b.context) ?? all.find((b) => fits(b));
    if (found) {
      e.preventDefault();
      if (e.repeat && !found.repeat) return;
      found.run();
      ran?.(found);
      return;
    }
    if (all.some((b) => b.keys.startsWith(`${name} `))) {
      pending = name;
      e.preventDefault();
    }
  };
}

/** A binding's name without what follows " (" or ": " ("Done (archive)" → "Done"), for the ⋯ menu and the
 * shortcut sheet, where the full name is its tooltip (ideas 20, 21). */
export const shortName = (name: string) => name.split(/ \(|: /)[0];
/** What `shortName` leaves out, for the palette to say in grey and to search. */
export const nameDetail = (name: string) => name.slice(shortName(name).length).replace(/^(: | \()|\)$/g, "") || undefined;
