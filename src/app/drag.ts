// Dragging rows onto the sidebar (docs/design/ui.md §4.1): a folder or a label, or Snoozed, Read later and the inbox.
// Drawn with pointer events: the system's own drag and drop belongs to files dropped on the window (Tauri).

import { createSignal } from "solid-js";
import type { ThreadRow } from "../api";
import { ROLE_NAMES } from "../components/Rail";
import { act, label, shelve } from "./actions";
import { rowKey } from "./rows";
import { docked, folders, rail, role, rows, selection, setRail, setSnoozing } from "./state";
import { panes } from "./panes";

/** What a place in the sidebar does with rows let go over it: `data-drop` on its row. */
export type Drop = { says: string; run: () => void };
export type Drag = { rows: ThreadRow[]; x: number; y: number; over: string | null; says: string; ok: boolean };
export const [drag, setDrag] = createSignal<Drag | null>(null);

/** Folders nothing is moved into by hand. */
const NOT_INTO = new Set(["sent", "drafts", "all"]);

/** What letting go of `hit` over `place` does, or why it does nothing. */
export function dropOn(place: string, hit: ThreadRow[]): Drop | string {
  const what = hit.length === 1 ? "" : `${hit.length} conversations `;
  const say = (verb: string, rest: string) => (what ? `${verb} ${what}${rest}` : `${verb} ${rest}`);
  if (place === "snoozed") return { says: "Snooze", run: () => setSnoozing(hit) };
  if (place === "later") return role() === "later" ? "Already here" : { says: "Read later", run: () => void shelve(hit) };
  if (place === "inbox") return hit.every((r) => folders().find((f) => f.id === r.folderId)?.role === "inbox") ? "Already here" : { says: say("Move", "to the inbox"), run: () => void act("inbox", hit) };
  const f = folders().find((f) => f.id === Number(place));
  if (!f || NOT_INTO.has(f.role)) return "Not here";
  if (hit.some((r) => r.accountId !== f.accountId)) return "Another account's folder";
  const name = ROLE_NAMES[f.role] ?? f.name;
  if (f.role === "label") return { says: say("Label", name), run: () => void label(hit, f, true) };
  if (hit.every((r) => r.folderId === f.id)) return "Already here";
  if (f.role === "trash" || f.role === "junk" || f.role === "archive") {
    const action = f.role;
    return { says: say("Move", `to ${name}`), run: () => void act(action, hit) };
  }
  return { says: say("Move", `to ${name}`), run: () => void act({ moveTo: f.id }, hit) };
}

/** Pixels the pointer moves with the button down before it is a drag and not a click. */
const SLACK = 6;
/** How long the pointer rests on a folded folder before it unfolds. */
const UNFOLD_MS = 600;

/** The mouse went down on a row: a drag begins once it moves away. */
export function startDrag(e: MouseEvent, row: ThreadRow) {
  if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || role() === "new_people") return;
  const from = { x: e.clientX, y: e.clientY };
  let slid = false;
  let resting: HTMLElement | null = null;
  let timer: number | undefined;
  const at = (x: number, y: number) => {
    const el = document.elementFromPoint(x, y);
    const folded = el?.closest(".rail")
      ? (el.closest<HTMLElement>('.rail-sub[aria-expanded="false"], .rail-head[aria-expanded="false"]') ??
        el.closest(".rail-tree-row")?.querySelector<HTMLElement>('.tree-toggle[aria-expanded="false"]') ??
        null)
      : null;
    if (folded !== resting) {
      clearTimeout(timer);
      resting = folded;
      if (folded) timer = window.setTimeout(() => folded.click(), UNFOLD_MS);
    }
    return el?.closest<HTMLElement>("[data-drop]")?.dataset.drop ?? null;
  };
  const move = (ev: MouseEvent) => {
    if (!drag() && Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < SLACK) return;
    if (!drag()) {
      document.documentElement.classList.add("dragging");
      // The folders have to be in sight: the sidebar slides over the list when it is closed or folded to icons.
      if ((!docked() || panes().icons) && !rail()) (slid = true), setRail(true);
    }
    const hit = selection().has(rowKey(row)) ? rows().filter((r) => selection().has(rowKey(r))) : [row];
    const over = at(ev.clientX, ev.clientY);
    const drop = over === null ? "" : dropOn(over, hit);
    setDrag({ rows: hit, x: ev.clientX, y: ev.clientY, over, says: typeof drop === "string" ? drop : drop.says, ok: typeof drop !== "string" });
  };
  const stop = () => {
    clearTimeout(timer);
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", up);
    window.removeEventListener("keydown", key, true);
    window.removeEventListener("blur", stop);
    document.documentElement.classList.remove("dragging");
    if (slid) setRail(false);
    setDrag(null);
  };
  const up = () => {
    const d = drag();
    stop();
    if (!d?.over) return;
    const drop = dropOn(d.over, d.rows);
    if (typeof drop !== "string") drop.run();
  };
  const key = (ev: KeyboardEvent) => {
    if (!drag()) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (ev.key === "Escape") stop();
  };
  window.addEventListener("mousemove", move);
  window.addEventListener("mouseup", up);
  window.addEventListener("keydown", key, true);
  window.addEventListener("blur", stop);
}
