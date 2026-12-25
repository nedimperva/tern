import { createSignal, type JSX, Show } from "solid-js";
import { sidebarKey } from "../app/panes";
import { docked } from "../app/state";
import { Icon } from "./Icon";
import { SyncButton } from "./SyncButton";

/** What a screen's Search holds and how its keys use it: `/` goes there, Esc empties it before it closes the screen. */
export function createFind() {
  const [typed, setTyped] = createSignal("");
  let field: HTMLInputElement | undefined;
  return {
    typed,
    setTyped,
    ref: (el: HTMLInputElement) => (field = el),
    inside: (e: Event) => e.target === field,
    /** Every word typed is somewhere in `text`. */
    matches: (text: string) => {
      const low = text.toLowerCase();
      return typed().trim().toLowerCase().split(/\s+/).every((w) => low.includes(w));
    },
    /** Takes the key when it is Search's. */
    key(e: KeyboardEvent): boolean {
      if (e.key === "Escape" && typed()) setTyped("");
      else if (e.key === "/" && e.target !== field) field?.focus();
      else return false;
      return true;
    },
  };
}

/** The head of a screen in the place of the list, the same on all of them (idea 158): its name and how many, then
 * Search, the screen's own tools and sync, as in the list's own head. */
export function ScreenHead(props: { title: string; count?: string | number; hint?: string; find: ReturnType<typeof createFind>; findHint: string; children?: JSX.Element }) {
  return (
    <header class="screen-head" classList={{ bare: docked() }} data-tauri-drag-region="deep">
      <Show when={!docked()}>
        <button type="button" class="icon-button" onClick={sidebarKey} title="Show the sidebar (Ctrl+\)" aria-label="Show the sidebar">
          <Icon name="panel-left" size={17} />
        </button>
      </Show>
      <h1>{props.title}</h1>
      <Show when={props.count}>
        <span class="count" title={props.hint}>
          {props.count}
        </span>
      </Show>
      <span class="spacer" />
      <label class="screen-find" title={`${props.findHint} (/)`}>
        <Icon name="search" size={15} />
        <input ref={props.find.ref} placeholder="Search" value={props.find.typed()} onInput={(e) => props.find.setTyped(e.currentTarget.value)} aria-label={props.findHint} />
      </label>
      {props.children}
      <SyncButton />
    </header>
  );
}
