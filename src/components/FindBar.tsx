// Find in the open conversation: the pane's head turned into a field (docs/design/ui.md §4.2d). Matches in open
// messages are lit where they are; one in a folded message counts too, and stepping to it opens the message.

import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount } from "solid-js";
import type { ThreadMessage } from "../api";
import { findBox, findIn, findSays, findText, matchesOf, setFinding, setFindText, type Match } from "../find";
import { drawFound, markFound } from "../hits";
import { showRange } from "../marks";
import { Icon } from "./Icon";

/** At most this many ticks at the edge: past it they would only be a bar. */
const TICKS = 150;

export function FindBar(props: {
  messages: ThreadMessage[];
  /** A message's own words, without the quote it carries or its signature. */
  words: (m: ThreadMessage) => string;
  /** Changes whenever a message's body is drawn again. */
  drawn: () => unknown;
  /** The message the keys are on: the search starts there. */
  from: number;
  onOpen: (index: number) => void;
}) {
  const query = () => findText();
  // The matches lit in the open messages, by message id; a folded one has none and is counted from its words.
  const [lit, setLit] = createSignal<Map<number, Range[]>>(new Map());
  const texts = new WeakMap<ThreadMessage, string>();
  const wordsOf = (m: ThreadMessage) => {
    let t = texts.get(m);
    if (t === undefined) texts.set(m, (t = m.bodyLoaded ? props.words(m) : m.snippet));
    return t;
  };
  const matches = createMemo(() => matchesOf(props.messages.map((m) => lit().get(m.id)?.length ?? findIn(wordsOf(m), query()).length)));
  /** The match in hand. */
  const [hand, setHand] = createSignal<Match | null>(null);
  const at = () => {
    const here = hand();
    return here ? matches().findIndex((m) => m.message === here.message && m.nth === here.nth) : -1;
  };

  /** Shows a match, once its message is open and drawn. */
  let wanted: Match | null = null;
  const show = (m: Match) => {
    setHand(m);
    const id = props.messages[m.message]?.id;
    const range = id === undefined ? undefined : lit().get(id)?.[m.nth];
    if (range) {
      wanted = null;
      markFound(range);
      showRange(range);
    } else {
      wanted = m;
      markFound(null);
      if (id !== undefined && !lit().has(id)) props.onOpen(m.message);
    }
  };
  const step = (by: 1 | -1) => {
    const all = matches();
    if (!all.length) return;
    const here = at();
    show(all[here < 0 ? 0 : (here + by + all.length) % all.length]);
  };

  // Ticks at the pane's edge, one per match in view of the scroll bar.
  const [ticks, setTicks] = createSignal<{ y: number; on: boolean }[]>([]);
  let bar!: HTMLDivElement;
  const place = () => {
    const pane = bar.closest<HTMLElement>(".conversation-pane");
    if (!pane) return;
    const box = pane.getBoundingClientRect();
    const head = bar.offsetHeight;
    const room = pane.clientHeight - head - 12;
    const here = hand();
    const out: { y: number; on: boolean }[] = [];
    props.messages.forEach((m, i) => {
      for (const [nth, r] of (lit().get(m.id) ?? []).entries()) {
        if (out.length >= TICKS) return;
        const frame = r.startContainer.ownerDocument?.defaultView?.frameElement;
        const top = r.getBoundingClientRect().top + (frame ? frame.getBoundingClientRect().top : 0) - box.top + pane.scrollTop;
        out.push({ y: head + 6 + (top / Math.max(1, pane.scrollHeight)) * room, on: here?.message === i && here.nth === nth });
      }
    });
    setTicks(out);
  };

  const redraw = () => {
    const found = drawFound(query());
    setLit(found);
    if (wanted) {
      const id = props.messages[wanted.message]?.id;
      const ranges = id === undefined ? undefined : found.get(id);
      if (ranges?.length) show({ ...wanted, nth: Math.min(wanted.nth, ranges.length - 1) });
    } else {
      const here = hand();
      const id = here ? props.messages[here.message]?.id : undefined;
      markFound((id !== undefined && here && found.get(id)?.[here.nth]) || null);
    }
    place();
  };
  let frame = 0;
  const later = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(redraw);
  };
  createEffect(on(() => [props.drawn(), props.messages.map((m) => m.id).join()], later));
  createEffect(on(hand, () => queueMicrotask(place), { defer: true }));

  // A new search starts at the message in hand: the first match there or after it, a folded message's only when no
  // open one has any.
  let typed: number | undefined;
  createEffect(
    on(query, () => {
      setHand(null);
      wanted = null;
      clearTimeout(typed);
      later();
      if (!query().trim()) return;
      typed = window.setTimeout(() => {
        const all = matches();
        const open = all.filter((m) => lit().has(props.messages[m.message]?.id));
        const pool = open.length ? open : all;
        const first = pool.find((m) => m.message >= props.from) ?? pool[0];
        if (first) show(first);
      }, 180);
    }),
  );

  const close = () => setFinding(false);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
    else if (e.key === "Enter" || e.key === "F3" || (e.ctrlKey && e.key.toLowerCase() === "g")) step(e.shiftKey ? -1 : 1);
    else if (e.key === "ArrowDown") step(1);
    else if (e.key === "ArrowUp") step(-1);
    else if (e.ctrlKey && e.key.toLowerCase() === "f") findBox.input?.select();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  onMount(() => window.addEventListener("resize", later));
  onCleanup(() => {
    window.removeEventListener("resize", later);
    cancelAnimationFrame(frame);
    clearTimeout(typed);
    findBox.input = undefined;
    drawFound("");
  });

  const says = () => findSays(at(), matches(), query());
  return (
    // biome-ignore lint/a11y/useSemanticElements: <search> is newer than some of the web views Tern runs in
    <div class="find-bar" role="search" ref={bar}>
      <label class="find-field">
        <Icon name="search" size={15} />
        <input
          ref={(el) => (findBox.input = el)}
          type="text"
          aria-label="Find in this conversation"
          placeholder="Find in this conversation"
          spellcheck={false}
          value={query()}
          onInput={(e) => setFindText(e.currentTarget.value)}
          onKeyDown={onKey}
        />
        <span class="says" aria-live="polite">
          {says()}
        </span>
      </label>
      <button type="button" class="tool" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!matches().length} onClick={() => step(-1)}>
        <Icon name="chevron-up" size={16} />
      </button>
      <button type="button" class="tool" aria-label="Next match" title="Next match (Enter)" disabled={!matches().length} onClick={() => step(1)}>
        <Icon name="chevron-down" size={16} />
      </button>
      <button type="button" class="tool" aria-label="Close find" title="Close find (Esc)" onClick={close}>
        <Icon name="x" size={16} />
      </button>
      <div class="find-ticks" aria-hidden="true">
        <For each={ticks()}>{(t) => <i classList={{ on: t.on }} style={{ top: `${t.y}px` }} />}</For>
      </div>
    </div>
  );
}
