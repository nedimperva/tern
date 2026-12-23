// Which columns the main window shows and how wide they are: what the person set, fitted to the window (src/panes.ts).

import { createMemo, createRoot, createSignal } from "solid-js";
import { fitPanes, type Pane } from "../panes";
import { setSetting, settings } from "../settings";
import { keyOf } from "./rows";
import { aiSide, docked, focusMode, openRow, rail, rows, setRail, toggleSidebar, toolScreen, width } from "./state";

/** With the "auto" open mode, from this width an open conversation sits beside the list; narrower, it covers it. */
const SPLIT_WIDTH = 1200;
/** Below this width there is no room for the list beside a conversation, whatever the setting (§3). */
const MIN_SPLIT_WIDTH = 960;
/** Narrower, the companion slides over the conversation instead of taking a column (styles.css says so too). */
const COMPANION_WIDTH = 1181;

/** A column being dragged, before its width is kept. */
export const [dragging, setDragging] = createSignal<{ pane: Pane; to: number } | null>(null);

const shown = createRoot(() => {
  // A conversation opened from elsewhere (the morning screen, Ask your mail) that this list doesn't hold gets the
  // whole window: beside it the list would show nothing of it, often just its empty state.
  const inList = createMemo(() => {
    const open = openRow();
    return open !== null && rows().some((r) => keyOf(r) === keyOf(open));
  });
  const split = createMemo(
    () => !focusMode() && settings.openMode !== "full" && inList() && width() >= (settings.openMode === "split" ? MIN_SPLIT_WIDTH : SPLIT_WIDTH),
  );
  const companion = createMemo(() => openRow() !== null && (settings.companion || aiSide()));
  const panes = createMemo(() => {
    const now = dragging();
    const set = { side: settings.sideWidth, list: settings.listWidth, companion: settings.companionWidth };
    if (now) set[now.pane] = now.to;
    return fitPanes(width(), set, {
      side: docked(),
      list: split(),
      companion: companion() && width() >= COMPANION_WIDTH && !toolScreen(),
    });
  });
  return { split, companion, panes };
});
/** The list and the open conversation side by side. */
export const split = shown.split;
/** The companion, or a reply's AI sidebar in its place, is open. */
export const withCompanion = shown.companion;
export const companionColumn = () => withCompanion() && width() >= COMPANION_WIDTH;
export const panes = shown.panes;

const SETTING = { side: "sideWidth", list: "listWidth", companion: "companionWidth" } as const;
/** Keeps a column's width; 0 gives it back its own. */
export const setPaneWidth = (pane: Pane, to: number) => setSetting(SETTING[pane], to);

/** The sidebar's button and Ctrl+\. Folded to icons for the companion's sake, it opens over the list instead of
 * hiding for good. */
export const sidebarKey = () => (docked() && panes().icons ? setRail(!rail()) : toggleSidebar());
