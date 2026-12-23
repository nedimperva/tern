import { createEffect, createSignal, Index, type JSX, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { type MenuItem, type MenuLine, menuLines } from "../app/menu";
import { Icon } from "./Icon";

/** The lines of a menu, and the keys while it is open: the arrows, Enter and Esc belong to it; any other key closes
 * it and then does what it always does. A press outside closes it too. */
function Lines(props: { items: () => MenuItem[]; onClose: () => void; label: string; style?: JSX.CSSProperties; right?: boolean }) {
  const [pointed, setPointed] = createSignal(0);
  /** The submenu open beside its line, and the item the keys are on in it (-1: still on the line itself). */
  const [sub, setSub] = createSignal<string | null>(null);
  const [subAt, setSubAt] = createSignal(-1);
  const lines = () => menuLines(props.items());
  const held = () => lines().find((l) => l.name === sub() && l.held)?.held ?? [];
  let list!: HTMLDivElement;
  const buttons: HTMLButtonElement[] = [];
  const subButtons: HTMLButtonElement[] = [];
  // Focus follows the pointed item, so a screen reader says each one.
  createEffect(() => {
    const at = pointed();
    const inSub = sub() !== null ? subAt() : -1;
    queueMicrotask(() => (inSub >= 0 ? subButtons[inSub] : buttons[at])?.focus({ preventScroll: true }));
  });
  const pick = (item: MenuItem) => {
    props.onClose();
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
    if (e.key === "Escape") inSub ? leave() : props.onClose();
    else if (e.key === "ArrowDown" || e.key === "j") step(1);
    else if (e.key === "ArrowUp" || e.key === "k") step(-1);
    else if (e.key === "ArrowRight" && line?.held) enter(line);
    else if (e.key === "ArrowLeft") leave();
    else if (e.key === "Enter" && inSub) pick(held()[subAt()]);
    else if (e.key === "Enter" && line?.held) enter(line);
    else if (e.key === "Enter" && line?.item) pick(line.item);
    else return props.onClose();
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  // The button that opened it closes it itself.
  const onOutside = (e: PointerEvent) => !(list.closest(".action-menu") ?? list).contains(e.target as Node) && props.onClose();
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("pointerdown", onOutside, true);
  onCleanup(() => {
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("pointerdown", onOutside, true);
  });

  return (
    <div class="menu-list" role="menu" aria-label={props.label} ref={list} style={props.style}>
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
              <div class="menu-list sub" classList={{ right: props.right }} role="menu" aria-label={line().name}>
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
  );
}

/** The conversation's `…` menu (docs/design/ui.md §4.2): what people reach for first, each with its key, so a mouse
 * user can find them and learn the keys on the way; the rest in three short submenus. */
export function ActionMenu(props: { items: () => MenuItem[] }) {
  const [open, setOpen] = createSignal(false);
  let root!: HTMLDivElement;
  let trigger!: HTMLButtonElement;
  const close = () => {
    // Closing gives the focus back to the button.
    if (open() && root.contains(document.activeElement)) trigger.focus();
    setOpen(false);
  };
  return (
    <div class="action-menu" ref={root}>
      <button ref={trigger} class="link more" onClick={() => setOpen(!open())} aria-label="More actions" aria-haspopup="menu" aria-expanded={open()} title="More actions">
        <Icon name="more" size={18} />
      </button>
      <Show when={open()}>
        <Lines items={props.items} onClose={close} label="More actions" />
      </Show>
    </div>
  );
}

/** The same menu where the pointer is: a right-click on a row. */
export function PointerMenu(props: { x: number; y: number; items: () => MenuItem[]; label: string; onClose: () => void }) {
  const [place, setPlace] = createSignal({ x: props.x, y: props.y, right: true });
  let box!: HTMLDivElement;
  const before = document.activeElement as HTMLElement | null;
  const close = () => {
    if (box.contains(document.activeElement)) before?.focus({ preventScroll: true });
    props.onClose();
  };
  // Inside the window: up or to the left of the pointer where there is no room below or beside it.
  onMount(() => {
    const r = box.querySelector(".menu-list")!.getBoundingClientRect();
    const x = Math.max(8, Math.min(props.x, window.innerWidth - r.width - 8));
    const y = props.y + r.height + 8 > window.innerHeight ? Math.max(8, props.y - r.height) : props.y;
    setPlace({ x, y, right: x + r.width + 240 < window.innerWidth });
  });
  return (
    <Portal>
      <div class="action-menu at-pointer" ref={box} style={{ left: `${place().x}px`, top: `${place().y}px` }}>
        <Lines items={props.items} onClose={close} label={props.label} right={place().right} />
      </div>
    </Portal>
  );
}
