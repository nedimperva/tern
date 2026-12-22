import { createEffect, createSignal, Index, onCleanup, Show } from "solid-js";
import { type MenuItem, type MenuLine, menuLines } from "../app/menu";
import { Icon } from "./Icon";

/** The conversation's `…` menu (docs/design/ui.md §4.2): what people reach for first, each with its key, so a mouse
 * user can find them and learn the keys on the way; the rest in three short submenus. While it is open the arrows,
 * Enter and Esc belong to it. */
export function ActionMenu(props: { items: () => MenuItem[] }) {
  const [open, setOpen] = createSignal(false);
  const [pointed, setPointed] = createSignal(0);
  /** The submenu open beside its line, and the item the keys are on in it (-1: still on the line itself). */
  const [sub, setSub] = createSignal<string | null>(null);
  const [subAt, setSubAt] = createSignal(-1);
  const lines = () => menuLines(props.items());
  const held = () => lines().find((l) => l.name === sub() && l.held)?.held ?? [];
  let root!: HTMLDivElement;
  let trigger!: HTMLButtonElement;
  const buttons: HTMLButtonElement[] = [];
  const subButtons: HTMLButtonElement[] = [];
  // Focus follows the pointed item, so a screen reader says each one; closing gives it back to the button.
  // A microtask later: the items are drawn after `open` turns true.
  createEffect(() => {
    if (!open()) return;
    const at = pointed();
    const inSub = sub() !== null ? subAt() : -1;
    queueMicrotask(() => (inSub >= 0 ? subButtons[inSub] : buttons[at])?.focus());
  });

  const close = () => {
    if (open() && root.contains(document.activeElement)) trigger.focus();
    setOpen(false);
    setSub(null);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("pointerdown", onOutside, true);
  };
  const pick = (item: MenuItem) => {
    close();
    item.run();
  };
  /** Opens a line's submenu; `at` 0 puts the keys on its first item. */
  const enter = (line: MenuLine, at = 0) => {
    setSub(line.name);
    setSubAt(at);
  };
  const leave = () => {
    setSub(null);
    setSubAt(-1);
  };
  const onKey = (e: KeyboardEvent) => {
    const inSub = sub() !== null && subAt() >= 0;
    const count = inSub ? held().length : lines().length;
    const step = (by: number) => {
      if (inSub) return setSubAt((subAt() + by + count) % count);
      leave();
      setPointed((pointed() + by + count) % count);
    };
    const line = lines()[pointed()];
    if (e.key === "Escape") inSub ? leave() : close();
    else if (e.key === "ArrowDown" || e.key === "j") step(1);
    else if (e.key === "ArrowUp" || e.key === "k") step(-1);
    else if (e.key === "ArrowRight" && line?.held) enter(line);
    else if (e.key === "ArrowLeft") leave();
    else if (e.key === "Enter" && inSub) pick(held()[subAt()]);
    else if (e.key === "Enter" && line?.held) enter(line);
    else if (e.key === "Enter" && line?.item) pick(line.item);
    // Any other key closes the menu and then does what it always does.
    else return close();
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const onOutside = (e: PointerEvent) => !root.contains(e.target as Node) && close();
  const toggle = () => {
    if (open()) return close();
    setPointed(0);
    leave();
    setOpen(true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onOutside, true);
  };
  onCleanup(close);

  return (
    <div class="action-menu" ref={root}>
      <button ref={trigger} class="link more" onClick={toggle} aria-label="More actions" aria-haspopup="menu" aria-expanded={open()} title="More actions">
        <Icon name="more" size={18} />
      </button>
      <Show when={open()}>
        <div class="menu-list" role="menu" aria-label="More actions">
          {/* By place, not by item: the items are made afresh as the conversation changes, and new buttons would
              take the focus away from the one pointed at. */}
          <Index each={lines()}>
            {(line, i) => (
              <div class="menu-line" classList={{ first: i > 0 && lines()[i - 1]?.group !== line().group }}>
                <button
                  ref={(el) => (buttons[i] = el)}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  classList={{ pointed: i === pointed() }}
                  aria-haspopup={line().held ? "menu" : undefined}
                  aria-expanded={line().held ? sub() === line().name : undefined}
                  onPointerEnter={() => {
                    setPointed(i);
                    line().held ? enter(line(), -1) : leave();
                  }}
                  onClick={() => (line().held ? enter(line()) : pick(line().item!))}
                >
                  <span>{line().name}</span>
                  <Show when={line().item?.keys}>
                    <kbd>{line().item!.keys}</kbd>
                  </Show>
                  <Show when={line().held}>
                    <Icon name="chevron-right" size={13} />
                  </Show>
                </button>
                <Show when={line().held && sub() === line().name}>
                  <div class="menu-list sub" role="menu" aria-label={line().name}>
                    <Index each={held()}>
                      {(item, k) => (
                        <button
                          ref={(el) => (subButtons[k] = el)}
                          type="button"
                          role="menuitem"
                          tabIndex={-1}
                          classList={{ pointed: k === subAt() }}
                          onPointerEnter={() => setSubAt(k)}
                          onClick={() => pick(item())}
                        >
                          <span>{item().name}</span>
                          <Show when={item().keys}>
                            <kbd>{item().keys}</kbd>
                          </Show>
                        </button>
                      )}
                    </Index>
                  </div>
                </Show>
              </div>
            )}
          </Index>
        </div>
      </Show>
    </div>
  );
}
