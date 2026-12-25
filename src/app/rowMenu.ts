// A right-click on a row (docs/design/ui.md §4.1): the conversation's `…` menu, where the pointer is, for that row or
// for the selection it is in. It works on what was clicked, not on the conversation open beside the list.

import type { ThreadRow } from "../api";
import type { Binding } from "../keys";
import { keyLabel } from "../keys";
import { settings } from "../settings";
import { act, aimed, blockSender, inTrash, moveToSplit, mute, screen, senderHere, setAimed, startLabel, targets, toggleRead, toggleStar } from "./actions";
import { respond } from "./composing";
import { open } from "./conversation";
import type { MenuItem } from "./menu";
import { rowKey, withGroups } from "./rows";
import { choose, messages, palette, role, searching, selection, setFocus, setRuleFor, rows } from "./state";

/** Opens the menu's rows: the selection when the row is in it, else the row alone. */
export function aimAt(row: ThreadRow) {
  const chosen = selection().has(rowKey(row));
  setAimed(chosen ? rows().filter((r) => selection().has(rowKey(r))) : [row]);
  if (!chosen) setFocus(rows().indexOf(row));
}

/** The menu has closed. "Move to…" goes on in the palette, which keeps the rows it was given. */
export const aimDone = () => queueMicrotask(() => !palette() && setAimed(null));

/** The row's conversation open, and an answer to its newest message begun. */
async function answer(kind: "reply" | "replyAll" | "forward") {
  const [row] = targets();
  if (!row) return;
  await open(row, false);
  await respond(messages[messages.length - 1], kind);
}

export function rowMenu(all: Binding[]): MenuItem[] {
  const hit = aimed() ?? [];
  const one = hit.length === 1 ? hit[0] : null;
  const key = (k: string) => keyLabel(k);
  const by = (k: string) => all.find((b) => b.keys === k && b.context !== "conversation")?.run;
  const from = senderHere();
  const domain = from?.fromAddr.split("@")[1];
  const blocks: MenuItem[] =
    one && from && domain
      ? [
          { name: "From now on, for mail like this…", sub: "Sender", run: () => void setRuleFor({ mail: from }) },
          { name: `Block ${from.fromName || from.fromAddr}`, sub: "Sender", run: () => void blockSender(false) },
          { name: `Block everyone at ${domain}`, sub: "Sender", run: () => void blockSender(true) },
        ]
      : [];
  if (role() === "new_people" && !searching())
    return [
      { name: "Let them in", keys: key("y"), group: "screen", run: () => void screen(false) },
      { name: "Send them to Other", keys: key("O"), group: "screen", run: () => void screen(true) },
      { name: "Block them", keys: key("X"), group: "away", run: () => void blockSender(false, senderHere(), withGroups(targets())) },
    ];
  const split = settings.splitInbox && ["important", "bulk"].includes(role()) && !searching();
  return [
    ...(one
      ? [
          { name: "Reply", keys: key("r"), group: "answer", run: () => void answer("reply") },
          { name: "Reply all", group: "answer", run: () => void answer("replyAll") },
          { name: "Forward", group: "answer", run: () => void answer("forward") },
        ]
      : []),
    { name: "Done", keys: key("e"), group: "sort", run: () => void act("archive") },
    { name: "Snooze", keys: key("h"), group: "sort", run: () => void by("h")?.() },
    { name: role() === "later" ? "Back to the inbox" : "Read later", keys: key("L"), group: "sort", run: () => void by("L")?.() },
    { name: hit.every((r) => r.flagged) ? "Unstar" : "Star", keys: key("s"), group: "sort", run: () => void toggleStar() },
    { name: hit.some((r) => r.unread > 0) ? "Mark read" : "Mark unread", keys: key("u"), group: "sort", run: () => void toggleRead() },
    { name: "Move to…", group: "move", run: () => void choose("Move to…") },
    { name: "Label", keys: key("l"), group: "move", run: startLabel },
    { name: "Mute", keys: key("m"), group: "away", run: () => void mute() },
    { name: "Mark as spam", keys: key("!"), group: "away", run: () => void act("junk") },
    { name: !searching() && inTrash() ? "Delete permanently" : "Trash", keys: key("#"), group: "away", run: () => void act("trash") },
    ...(one ? [{ name: "Open in its own window", sub: "More", run: () => void by("Shift+Enter")?.() }] : []),
    ...(split ? [{ name: `Move sender to ${role() === "bulk" ? "Important" : "Other"}`, sub: "Sender", run: () => void moveToSplit(role() !== "bulk") }] : []),
    ...blocks,
  ];
}
