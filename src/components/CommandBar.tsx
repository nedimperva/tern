import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { type Command, firstLit, type Match, ranked, starting } from "../palette";
import { Icon } from "./Icon";

const RECENT_KEY = "tern.palette.recent";

/** The last commands run, newest first. Kept in this window's storage; losing it costs nothing. */
function recent(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
  } catch {
    return [];
  }
}

function remember(name: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([name, ...recent().filter((n) => n !== name)].slice(0, 8)));
  } catch {
    // Private storage off: the palette works, it just forgets.
  }
}

/** Shows `text` with the matched letters marked. */
function Marked(props: { text: string; at: number[] }) {
  const set = () => new Set(props.at);
  return (
    <span>
      <For each={[...props.text]}>{(ch, i) => (set().has(i()) ? <mark>{ch}</mark> : ch)}</For>
    </span>
  );
}

const keyOf = (c: Command) => `${c.group ?? ""}|${c.name}|${c.detail ?? ""}`;

/** Ctrl+K: people, mail and every command, found by typing a few letters (docs/design/ui.md §4.3). */
export function CommandBar(props: {
  commands: Command[];
  onClose: () => void;
  /** What can be done with the mail in hand: the top of the list before anything is typed (idea 168). */
  first?: Command[];
  /** The people and mail for the words typed (idea 167). */
  find?: (words: string) => Promise<Command[]>;
  /** Open in this command's choices. */
  start?: string;
  /** What to offer when no command matches the words typed: search the mail for them, ask about them (idea 36). */
  fallback?: (words: string) => Command[];
}) {
  const [query, setQuery] = createSignal("");
  // The row picked with the arrows or the pointer; until then the first one that is safe to run is lit.
  const [picked, setPicked] = createSignal<string>();
  // The command whose choices are showing, if any (argument mode, §4.3).
  const [parent, setParent] = createSignal<Command | null>(props.commands.find((c) => c.name === props.start && c.args) ?? null);
  const [found, setFound] = createSignal<{ words: string; rows: Command[] }>({ words: "", rows: [] });
  const remembered = recent();
  const words = () => query().trim();
  const finding = () => !parent() && !!props.find && words().length > 1 && found().words !== words();

  // People and mail come from the store a moment after the typing; what was found for fewer letters stays meanwhile,
  // so the list does not jump on every key.
  let timer: number | undefined;
  createEffect(
    on(query, () => {
      window.clearTimeout(timer);
      const q = words();
      if (parent() || !props.find || q.length < 2) return void setFound({ words: q, rows: [] });
      timer = window.setTimeout(() => {
        const done = (rows: Command[]) => {
          if (q !== words() || parent()) return;
          setFound({ words: q, rows });
          if (pressed) (pressed = false), run(matches()[index()]?.c);
        };
        props.find!(q).then(done, () => done([]));
      }, 80);
    }),
  );
  onCleanup(() => window.clearTimeout(timer));
  /** Enter came before the people and mail did: the first row runs when they are here. */
  let pressed = false;

  const matches = createMemo((): Match[] => {
    const q = words();
    const choices = parent()?.args?.();
    if (choices) return q ? ranked(choices, [], q, remembered) : choices.map((c) => ({ c, at: [], group: "" }));
    if (!q) return starting(props.first ?? [], props.commands, remembered);
    const rows = ranked(props.commands, found().rows, q, remembered);
    return rows.length || finding() ? rows : (props.fallback?.(q) ?? []).map((c) => ({ c, at: [], group: "" }));
  });
  const index = createMemo(() => {
    const key = picked();
    const at = key == null ? -1 : matches().findIndex((m) => keyOf(m.c) === key);
    return at >= 0 ? at : firstLit(matches());
  });
  const pick = (i: number) => {
    const m = matches()[Math.max(0, Math.min(i, matches().length - 1))];
    if (m) setPicked(keyOf(m.c));
  };
  const typed = (value: string) => ((pressed = false), batch(() => (setQuery(value), setPicked(undefined))));

  /** Run again from Recent: by the name it has in the whole list, whatever the top of the list calls it. */
  const note = (c: Command) => {
    const known = props.commands.find((k) => k.name === c.name || (c.keys && k.keys === c.keys) || (c.group === "Go to" && k.name === `Go to ${c.name}`));
    if (known) remember(known.name);
  };
  const enter = (c: Command) => {
    note(c);
    batch(() => (setParent(c), typed("")));
  };

  const run = (c?: Command) => {
    if (!c) return;
    if (c.args) return enter(c);
    if (!parent()) note(c);
    props.onClose();
    c.run?.();
  };

  let rowsEl!: HTMLUListElement;
  // More rows below the last one in sight: the list fades out at its foot rather than stop mid-row (idea 99).
  const [more, setMore] = createSignal(false);
  const seeMore = () => setMore(rowsEl.scrollTop + rowsEl.clientHeight < rowsEl.scrollHeight - 2);
  createEffect(on(matches, () => queueMicrotask(seeMore)));
  /** The highlighted row in sight after an arrow key, its group's heading too when it is the group's first. */
  const reveal = () =>
    queueMicrotask(() => {
      const row = rowsEl.querySelector<HTMLElement>("li.active");
      const head = row?.previousElementSibling;
      if (head?.classList.contains("cmd-group")) head.scrollIntoView({ block: "nearest" });
      row?.scrollIntoView({ block: "nearest" });
    });

  const onKeyDown = (e: KeyboardEvent) => {
    // Esc steps back out of a command's choices before it closes the palette.
    if (e.key === "Escape") parent() && !props.start ? batch(() => (setParent(null), typed(""))) : props.onClose();
    else if (e.key === "Tab" && matches()[index()]?.c.args) enter(matches()[index()].c);
    else if (e.key === "ArrowDown" || (e.key === "n" && e.ctrlKey)) (pick(index() + 1), reveal());
    else if (e.key === "ArrowUp" || (e.key === "p" && e.ctrlKey)) (pick(index() - 1), reveal());
    else if (e.key === "Enter") finding() && picked() == null && !matches()[index()]?.c.name.toLowerCase().startsWith(words().toLowerCase()) ? (pressed = true) : run(matches()[index()]?.c);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a click beside the dialog closes it, as Esc does
    <div class="overlay" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div class="command-bar" role="dialog" aria-modal="true" aria-label="Commands">
        <div class="head">
          <Icon name="search" size={16} />
          <Show when={parent()}>
            <span class="context">{parent()!.name.replace(/\s?…$/, "")}</span>
          </Show>
          <input
            ref={(el) => queueMicrotask(() => el.focus())}
            placeholder={parent() ? "Choose" : "Type a name, a word or a command"}
            value={query()}
            onInput={(e) => typed(e.currentTarget.value)}
            onKeyDown={onKeyDown}
          />
        </div>
        <ul ref={rowsEl} classList={{ more: more() }} onScroll={seeMore}>
          <For each={matches()} fallback={<li class="none">{finding() ? "Looking…" : "Nothing matches"}</li>}>
            {(m, i) => (
              <>
                <Show when={m.group && m.group !== (matches()[i() - 1]?.group ?? "")}>
                  <li class="cmd-group">{m.group}</li>
                </Show>
                <li
                  classList={{ active: i() === index() }}
                  // Only a pointer that moves picks a row: a list that changes under a resting one does not.
                  onMouseMove={(e) => (e.movementX || e.movementY) && setPicked(keyOf(m.c))}
                  onMouseDown={() => run(m.c)}
                >
                  <span class="cmd-name">
                    <Marked text={m.c.name} at={m.at} />
                    <Show when={m.c.detail}>
                      <span class="cmd-detail">{m.c.detail}</span>
                    </Show>
                  </span>
                  <Show when={m.c.keys}>
                    <span class="caps">
                      <For each={m.c.keys!.split(" then ")}>
                        {(part, k) => (
                          <>
                            <Show when={k() > 0}>
                              <span class="then">then</span>
                            </Show>
                            <kbd>{part}</kbd>
                          </>
                        )}
                      </For>
                    </span>
                  </Show>
                </li>
              </>
            )}
          </For>
        </ul>
      </div>
    </div>
  );
}
