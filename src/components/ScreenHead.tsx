import { type JSX, Show } from "solid-js";
import { sidebarKey } from "../app/panes";
import { docked } from "../app/state";
import { Icon } from "./Icon";

/** The head of a screen in the place of the list: the way to the sidebar and back, its name and how many. */
export function ScreenHead(props: { title: string; count?: number; note?: string; onClose: () => void; children?: JSX.Element }) {
  return (
    <header class="screen-head" data-tauri-drag-region="deep">
      <Show when={!docked()}>
        <button type="button" class="icon-button" onClick={sidebarKey} title="Show the sidebar (Ctrl+\)" aria-label="Show the sidebar">
          <Icon name="panel-left" size={17} />
        </button>
      </Show>
      <button type="button" class="icon-button" onClick={props.onClose} title="Back to the mail (Esc)" aria-label="Back to the mail">
        <Icon name="arrow-left" size={17} />
      </button>
      <h1>{props.title}</h1>
      <Show when={props.count}>
        <span class="count">{props.count}</span>
      </Show>
      <Show when={props.note}>
        <span class="count">{props.note}</span>
      </Show>
      <span class="spacer" />
      {props.children}
    </header>
  );
}
