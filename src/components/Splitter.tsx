// A column's edge: drag it to make the column wider or narrower, double-click for its own width (docs/design/ui.md §3).

import { createSignal } from "solid-js";
import { dragging, panes, setDragging, setPaneWidth } from "../app/panes";
import { width } from "../app/state";
import { dragged, LIMITS, type Pane } from "../panes";
import { settings } from "../settings";

const NAMES: Record<Pane, string> = { side: "Width of the sidebar", list: "Width of the list", companion: "Width of the companion" };

export function Splitter(props: { pane: Pane; shown: { side: boolean; list: boolean; companion: boolean } }) {
  const [y, setY] = createSignal(0);
  const now = () => panes()[props.pane];
  /** What the column and the mail share: the window without the other columns. */
  const rest = () => (["side", "list", "companion"] as const).reduce((n, p) => (p === props.pane || !props.shown[p] ? n : n - panes()[p]), width());
  // The companion is on the right: its edge moves the other way.
  const way = () => (props.pane === "companion" ? -1 : 1);
  const at = () => (props.pane === "side" ? now() : props.pane === "list" ? (props.shown.side ? panes().side : 0) + now() : width() - now());

  const start = (e: PointerEvent & { currentTarget: HTMLElement }) => {
    if (e.button) return;
    e.preventDefault();
    const el = e.currentTarget;
    const from = e.clientX;
    const was = now();
    let moved = false;
    el.setPointerCapture(e.pointerId);
    document.documentElement.classList.add("resizing");
    const move = (ev: PointerEvent) => {
      if (Math.abs(ev.clientX - from) > 2) moved = true;
      if (moved) setDragging({ pane: props.pane, to: dragged(props.pane, was + way() * (ev.clientX - from), rest()) });
    };
    const end = () => {
      el.removeEventListener("pointermove", move);
      document.documentElement.classList.remove("resizing");
      const last = dragging();
      if (last) setPaneWidth(props.pane, last.to);
      setDragging(null);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("lostpointercapture", end, { once: true });
  };
  const onKey = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -16, ArrowRight: 16 }[e.key];
    if (e.key === "Home") setPaneWidth(props.pane, 0);
    else if (step) setPaneWidth(props.pane, dragged(props.pane, now() + way() * step, rest()));
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a separator that is dragged and takes keys; <hr> cannot be either
    <div
      class="splitter"
      classList={{ on: dragging()?.pane === props.pane }}
      role="separator"
      aria-orientation="vertical"
      aria-label={NAMES[props.pane]}
      aria-valuenow={now()}
      aria-valuemin={LIMITS[props.pane][0]}
      aria-valuemax={LIMITS[props.pane][1]}
      tabIndex={0}
      style={{ left: `${at()}px`, "--y": `${y()}px` }}
      data-tip={settings[props.pane === "side" ? "sideWidth" : props.pane === "list" ? "listWidth" : "companionWidth"] ? "Drag to resize, double-click to reset" : "Drag to resize"}
      onPointerEnter={(e) => setY(e.clientY)}
      onPointerDown={start}
      onDblClick={() => setPaneWidth(props.pane, 0)}
      onKeyDown={onKey}
    >
      <i />
    </div>
  );
}
