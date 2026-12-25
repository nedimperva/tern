import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { keyLabel, shortName, type Binding } from "../keys";
import { fuzzy } from "../palette";
import { settings } from "../settings";

const PLACES: { context: Binding["context"]; title: string }[] = [
  { context: undefined, title: "Anywhere" },
  { context: "list", title: "In the list" },
  { context: "conversation", title: "In a conversation" },
];

/** `?`: every key, searchable. This sheet is the documentation (docs/design/ui.md §6). */
export function ShortcutSheet(props: { bindings: Binding[]; onClose: () => void }) {
  const [query, setQuery] = createSignal("");
  const shown = createMemo(() => {
    const q = query().trim();
    return props.bindings.filter((b) => !b.hidden && b.keys && (!q || fuzzy(b.name, q) || keyLabel(b.keys).toLowerCase() === q.toLowerCase()));
  });
  // More below: the sheet fades at its foot, as the palette does, rather than stop mid-row (idea 185).
  let body!: HTMLDivElement;
  const [more, setMore] = createSignal(false);
  const seeMore = () => setMore(body.scrollTop + body.clientHeight < body.scrollHeight - 2);
  createEffect(on(shown, () => queueMicrotask(seeMore)));

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    props.onClose();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a click beside the dialog closes it, as Esc does
    <div class="overlay" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div class="keys-sheet" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
        <input
          ref={(el) => queueMicrotask(() => el.focus())}
          placeholder="Find a shortcut"
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={onKeyDown}
        />
        <div class="sheet-body" ref={body} classList={{ more: more() }} onScroll={seeMore}>
          <For each={PLACES}>
            {(place) => (
              <Show when={shown().some((b) => b.context === place.context)}>
                <section>
                  <h3>{place.title}</h3>
                  <For each={shown().filter((b) => b.context === place.context)}>
                    {(b) => (
                      // Keys already in use step back; the ones never pressed stay bright (idea 136).
                      <div class="shortcut" classList={{ used: settings.keysUsed.includes(b.keys) }}>
                        <span title={shortName(b.name) === b.name ? undefined : b.name}>{shortName(b.name)}</span>
                        <span class="caps">
                          <For each={keyLabel(b.keys).split(" then ")}>
                            {(part, i) => (
                              <>
                                <Show when={i() > 0}>
                                  <span class="then">then</span>
                                </Show>
                                <kbd>{part}</kbd>
                              </>
                            )}
                          </For>
                        </span>
                      </div>
                    )}
                  </For>
                </section>
              </Show>
            )}
          </For>
        </div>
      </div>
    </div>
  );
}
