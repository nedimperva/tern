// How wide the window's columns are (docs/design/ui.md §3): what the person dragged them to, fitted to the window so
// the open mail always has room to be read. Plain numbers here, unit-tested in src/test/panes.test.ts.

/** The narrowest and widest a column is dragged to. */
export const LIMITS = { side: [180, 360], list: [280, 520], companion: [320, 520] } as const;
export type Pane = keyof typeof LIMITS;

/** Under this much mail beside the companion, the sidebar folds to icons. */
const FOLD_UNDER = 480;
/** What the mail gets back from the list and the companion once the sidebar has folded. */
const COMFORT = 620;
/** Dragging a column never leaves the mail less than this. */
export const MAIL_MIN = 420;
/** The sidebar as icons. */
export const ICONS_W = 52;

export type Fitted = { side: number; list: number; companion: number; icons: boolean };

/** A column's own width: 0 in the settings. The companion grows a little with the window: at 340 px the person
 * card's numbers and names were cut short. */
export const ownWidth = (pane: Pane, window: number) =>
  pane === "side" ? 240 : pane === "list" ? 340 : Math.round(Math.min(400, Math.max(360, window * 0.26)));

const between = (n: number, [low, high]: readonly [number, number]) => Math.max(low, Math.min(high, Math.round(n)));

/** The columns' widths in a window `window` wide. `set` is what the person dragged them to (0: never did); `shown`
 * is which of them take a column now. */
export function fitPanes(window: number, set: Record<Pane, number>, shown: Record<Pane, boolean>): Fitted {
  const want = (p: Pane) => between(set[p] || ownWidth(p, window), LIMITS[p]);
  let side = want("side");
  let list = want("list");
  let companion = want("companion");
  const mail = (sideW: number) => window - (shown.side ? sideW : 0) - (shown.list ? list : 0) - (shown.companion ? companion : 0);
  // Only with all three beside the mail: with two, hiding one is a key away and nothing folds on its own.
  const icons = shown.side && shown.list && shown.companion && mail(side) < FOLD_UNDER;
  if (icons) side = ICONS_W;
  const giveWay = (goal: number, all: boolean) => {
    if (shown.companion && (all || !set.companion)) companion = Math.max(LIMITS.companion[0], companion - Math.max(0, goal - mail(side)));
    if (shown.list && (all || !set.list)) list = Math.max(LIMITS.list[0], list - Math.max(0, goal - mail(side)));
  };
  // Widths the person set stay as set while the mail can still be read beside them.
  if (icons) giveWay(COMFORT, false);
  giveWay(MAIL_MIN, true);
  return { side, list, companion, icons };
}

/** The width a drag to `to` gives a column: within its limits, and leaving the mail (or the list) its room. */
export function dragged(pane: Pane, to: number, rest: number): number {
  const [low, high] = LIMITS[pane];
  return between(to, [low, Math.max(low, Math.min(high, rest - MAIL_MIN))]);
}
