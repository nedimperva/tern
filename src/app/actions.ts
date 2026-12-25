// What the keys do to conversations: done, trash, star, read, snooze, the shelf, splits, labels and mute. Each
// shows at once, then goes to the engine, and can be undone.

import { batch, createSignal } from "solid-js";
import { api, moves, type Action, type Applied, type Folder, type MessageRow, type ThreadRow } from "../api";
import { leave, pop, type Way } from "../motion";
import { ROLE_NAMES } from "../components/Rail";
import { countCleared } from "../zero";
import { keyOf } from "./rows";
import { close, fromScreen, open } from "./conversation";
import { unsubscribeTarget } from "../unsubscribe";
import { fromLink } from "./composing";
import { go, load, refresh } from "./list";
import {
  accounts,
  current,
  focus,
  folders,
  messages,
  openRow,
  role,
  rows,
  searching,
  selection,
  setFocus,
  setLabeling,
  setRows,
  setSelection,
  setSnoozing,
  setUnsubscribed,
  snoozing,
  target,
  unsubscribed,
} from "./state";
import { showToast } from "./toast";
import { remember } from "./recent";
import { until } from "../times";

const DONE: Record<Exclude<Action, object>, string> = {
  archive: "Archived",
  trash: "Moved to Trash",
  junk: "Marked as spam",
  inbox: "Moved to Inbox",
  markRead: "Marked read",
  markUnread: "Marked unread",
  star: "Starred",
  unstar: "Unstarred",
};

export const folderName = (f: Folder | undefined) => (f ? ROLE_NAMES[f.role] ?? f.name : "folder");
export const accountOf = (id: number) => accounts().find((a) => a.id === id)?.email ?? "";
/** One of the person's addresses: an account's own or one of its aliases. */
export const isMine = (addr: string) => {
  const key = addr.trim().toLowerCase();
  return accounts().some((a) => a.email.toLowerCase() === key || (a.aliases ?? []).some((x) => x.email.toLowerCase() === key));
};

/** Whether the list on show is Trash (unified or one account's Trash folder). */
export const inTrash = () => {
  const t = target();
  if ("role" in t) return t.role === "trash";
  return "folder" in t && folders().find((f) => f.id === t.folder)?.role === "trash";
};
const isTrashRow = (r: ThreadRow) => folders().find((f) => f.id === r.folderId)?.role === "trash";

/** The rows a right-click's menu is about, while it is open (rowMenu.ts). */
export const [aimed, setAimed] = createSignal<ThreadRow[] | null>(null);

/** What an action applies to: what was right-clicked, the selection if there is one, else the open conversation or
 * the focused row. */
export function targets(): ThreadRow[] {
  const pointed = aimed();
  if (pointed) return pointed;
  const chosen = selection();
  if (chosen.size) return rows().filter((r) => chosen.has(keyOf(r)));
  const one = openRow() ?? current();
  return one ? [one] : [];
}

/** Takes conversations off the list at once (they moved away); focus goes to the row that takes their place. They
 * leave the way they went (motion.ts). */
function dropRows(hit: ThreadRow[], way: Way = "fade") {
  leave(hit, way);
  const keys = new Set(hit.map(keyOf));
  const first = rows().findIndex((r) => keys.has(keyOf(r)));
  const left = rows().filter((r) => !keys.has(keyOf(r)));
  const wasOpen = openRow() && keys.has(keyOf(openRow()!));
  const next = Math.min(first < 0 ? focus() : first, Math.max(0, left.length - 1));
  batch(() => {
    setRows(left);
    setFocus(next);
    setSelection(new Set<string>());
  });
  // Opened from Coming up, Files and the like: finished, it goes back there, not on to the next in the list.
  if (wasOpen && fromScreen()) close();
  // The open mail leaves the way its row did, and the next one fades in after it (idea 83).
  else if (wasOpen) void open(left[next], undefined, way === "right" ? "gone-right" : way === "left" ? "gone-left" : way === "up" ? "gone-up" : "switch");
}

// What snoozing from the one-at-a-time run does once a time is picked: that card leaves the run.
let afterSnooze: (() => void) | null = null;
export const snoozeThen = (then: (() => void) | null) => (afterSnooze = then);

/** Snoozes the conversations the picker was opened for. Snoozing is Tern's alone, so Undo is immediate. */
export async function snoozeUntil(due: number) {
  const hit = snoozing() ?? [];
  setSnoozing(null);
  if (!hit.length) return;
  afterSnooze?.();
  afterSnooze = null;
  const ids = hit.map((r) => r.id);
  const snoozedView = role() === "snoozed";
  if (!snoozedView) dropRows(hit, "up");
  try {
    await api.snooze(ids, due);
  } catch (e) {
    showToast(String(e), []);
    void load();
    return;
  }
  if (snoozedView) void load();
  const what = hit.length === 1 ? "Snoozed" : `Snoozed ${hit.length} conversations`;
  remember(`${what}: ${hit[0].subject || "no subject"}`, hit);
  showToast(`${what} until ${until(due)}`, [], undefined, async () => {
    await api.unsnooze(ids);
    void load();
  });
}

/** Brings one mail back at `due`: snoozed like any other, from wherever it is now. Snoozed mail waits in the inbox, so
 * an archived one goes there first (its undo puts both back). */
export async function remindAt(m: MessageRow, due: number, says = "Comes back") {
  try {
    const away = !["inbox"].includes(folders().find((f) => f.id === m.folderId)?.role ?? "");
    const token = away ? (await api.applyConversations([m.id], "inbox", { folder: m.folderId })).token : [];
    await api.snooze([m.id], due);
    showToast(`${says} ${until(due)}`, token, () => void api.unsnooze([m.id]).then(() => load()), token.length ? undefined : async () => (await api.unsnooze([m.id]), void load()));
    void load();
  } catch (e) {
    showToast(String(e), []);
  }
}

export const onShelf = () => role() === "later";
/** Puts the target conversations on the Read later shelf (Shift+L), or, on the shelf, back in the inbox. */
export async function shelve(hit = targets()) {
  if (!hit.length) return;
  const ids = hit.map((r) => r.id);
  const on = !onShelf();
  dropRows(hit, "up");
  try {
    await api.readLater(ids, on);
  } catch (e) {
    return showToast(String(e), []);
  }
  const said = hit.length === 1 ? (on ? "On the Read later shelf" : "Back in the inbox") : `${hit.length} conversations ${on ? "on the Read later shelf" : "back in the inbox"}`;
  remember(said, hit);
  showToast(said, [], undefined, async () => {
    await api.readLater(ids, !on);
    void load();
  });
}

/** Brings snoozed conversations back now (Shift+H). */
export async function wake() {
  const hit = targets().filter((r) => r.snoozedUntil != null);
  if (!hit.length) return;
  if (role() === "snoozed") dropRows(hit);
  await api.unsnooze(hit.map((r) => r.id));
  showToast(hit.length === 1 ? "Back in the inbox" : `${hit.length} conversations back in the inbox`, []);
  void load();
}

/** Moves the senders of the target conversations to Other (or Important); their later mail follows. */
export async function moveToSplit(other: boolean) {
  const hit = targets();
  if (!hit.length) return;
  const ids = hit.map((r) => r.id);
  const shown = role();
  if ((other && shown === "important") || (!other && shown === "bulk")) dropRows(hit);
  await splitSenders(ids, hit.map((r) => r.fromName || r.fromAddr), other);
}

/** New people: lets the senders of the target conversations in (Important), or sends them to Other. Either way
 * they leave New people, and their later mail goes straight there. */
export async function screen(other: boolean) {
  const hit = targets();
  if (!hit.length) return;
  dropRows(hit);
  await splitSenders(hit.map((r) => r.id), hit.map((r) => r.fromName || r.fromAddr), other);
  void refresh(false);
}

/** Sends the senders of these messages to Other (or Important) and says so; Undo puts them back. */
export async function splitSenders(ids: number[], names: string[], other: boolean, undone?: () => void) {
  await api.setSplit(ids, other);
  const senders = [...new Set(names)];
  const who = senders.length === 1 ? senders[0] : `${senders.length} senders`;
  showToast(`${who}: ${other ? "Other" : "Important"} from now on`, [], undefined, async () => {
    await api.setSplit(ids, !other);
    undone?.();
    void load();
  });
}

/** The folders a found conversation is moved out of: where its matches are, but not the person's own copies in Sent
 * while there is another. */
function foundIn(r: ThreadRow): number[] {
  const all = [r.folderId, ...(r.folders ?? [])];
  const others = all.filter((id) => folders().find((f) => f.id === id)?.role !== "sent");
  return others.length ? others : all;
}

/** Shows the change at once, then tells the engine. Every action can be undone for five seconds. */
/** Returns the undo token, empty if nothing was done. */
export async function act(action: Action, hit = targets(), announce = true): Promise<number[]> {
  if (!hit.length) return [];
  const keys = new Set(hit.map(keyOf));
  const permanent = action === "trash" && ((!searching() && inTrash()) || hit.every(isTrashRow));
  if (moves(action)) {
    dropRows(hit, action === "archive" ? "right" : action === "trash" || action === "junk" ? "left" : "fade");
    // Done or moved away from the shelf: off it, so it does not hide again if it comes back to the inbox.
    if (onShelf()) void api.readLater(hit.map((r) => r.id), false);
  } else {
    const patch = (r: ThreadRow): ThreadRow =>
      action === "markRead"
        ? { ...r, unread: 0, seen: true }
        : action === "markUnread"
          ? { ...r, unread: Math.max(1, r.unread), seen: false }
          : { ...r, flagged: action === "star" };
    setRows(rows().map((r) => (keys.has(keyOf(r)) ? patch(r) : r)));
    if (action === "star") pop(hit);
  }
  try {
    let token: number[] = [];
    let drafts: number[] = [];
    const take = (applied: Applied) => ((token = token.concat(applied.token)), (drafts = drafts.concat(applied.drafts)));
    if (searching()) {
      // Done takes a conversation out of the inbox, whichever of its mails the words are in.
      if (action === "archive") take(await api.applyConversations(hit.map((r) => r.id), action, { role: "inbox" }));
      // Else search spans folders: batch hits by folder so bulk actions queue one outbox op per folder instead of one
      // per row (and avoid firing dozens of sequential reloads/moves).
      if (!token.length) {
        const byFolder = new Map<number, number[]>();
        for (const r of hit)
          for (const folder of moves(action) ? foundIn(r) : [r.folderId]) byFolder.set(folder, [...(byFolder.get(folder) ?? []), r.id]);
        for (const [folder, ids] of byFolder) take(await api.applyConversations(ids, action, { folder }));
      }
    } else {
      take(await api.applyConversations(hit.map((r) => r.id), action, target()));
    }
    const done =
      typeof action === "object"
        ? `Moved to ${folderName(folders().find((f) => f.id === action.moveTo))}`
        : permanent
          ? "Deleted permanently"
          : DONE[action];
    // Deleted drafts were discarded, not queued: undo brings them back alongside the queued work.
    const undoDrafts = drafts.length
      ? async () => {
          if (token.length) await api.undo(token);
          for (const id of drafts) await api.undoDiscard(id);
          void load();
        }
      : undefined;
    // What leaves the inbox counts for Inbox Zero's Flock and Your migration; an undo takes it off again.
    const cleared = !searching() && moves(action) && action !== "inbox" && ["inbox", "important", "bulk", "new_people"].includes(role()) ? hit.length : 0;
    countCleared(cleared);
    const uncount = cleared ? () => countCleared(-cleared) : undefined;
    // One conversation is named, so the pill says which one went (idea 18).
    const said = hit.length === 1 ? `${done}: ${hit[0].subject || "no subject"}` : `${done} (${hit.length} conversations)`;
    if (announce) showToast(said, token, uncount, undoDrafts);
    // Moves are what people later look for (idea 137); Done and Trash can be put back from where they went.
    if (announce && moves(action) && !permanent) remember(said, hit, action === "archive" ? { role: "archive" } : action === "trash" ? { role: "trash" } : undefined);
    return token;
  } catch (e) {
    showToast(String(e), []);
    void load();
    return [];
  }
}

/** Every unread conversation in the list read, the pages not loaded yet too. Search results are left as they are:
 * there, "all" would be a guess. */
export async function markAllRead() {
  if (searching()) return;
  setRows(rows().map((r) => (r.unread ? { ...r, unread: 0, seen: true } : r)));
  try {
    const applied = await api.markAllRead(target());
    showToast(applied.token.length ? "Marked all read" : "Nothing unread here", applied.token);
  } catch (e) {
    showToast(String(e), []);
    void load();
  }
}

/** Star when any of the targets lacks one, else take the stars off. */
export const toggleStar = () => act(targets().every((r) => r.flagged) ? "unstar" : "star");
/** Mark read when anything is unread, else mark unread. */
export const toggleRead = () => act(targets().some((r) => r.unread > 0) ? "markRead" : "markUnread");

/** The labels of a Gmail account (their folders); other accounts have none. */
export const labelsOf = (accountId: number) => folders().filter((f) => f.accountId === accountId && f.role === "label");

export function startLabel() {
  const hit = targets();
  if (!hit.length) return;
  if (!labelsOf(hit[0].accountId).length) return showToast("Labels are for Gmail accounts", []);
  setLabeling(hit);
}

export async function label(hit: ThreadRow[], f: Folder, add: boolean) {
  setLabeling(null);
  // Only the conversations of the label's account; the picker shows one account's labels.
  const mine = hit.filter((r) => r.accountId === f.accountId);
  const keys = new Set(mine.map(keyOf));
  const patch = (r: ThreadRow) => {
    const now = (r.labels ?? []).filter((l) => l !== f.name);
    return { ...r, labels: add ? [...now, f.name].sort() : now };
  };
  setRows(rows().map((r) => (keys.has(keyOf(r)) ? patch(r) : r)));
  try {
    const applied = await api.labelConversations(mine.map((r) => r.id), f.id, add);
    const what = mine.length === 1 ? "" : ` (${mine.length} conversations)`;
    showToast(add ? `Labelled ${f.name}${what}` : `Removed ${f.name}${what}`, applied.token, () => void refresh());
  } catch (e) {
    showToast(String(e), []);
    void refresh();
  }
}

/** Mutes the target conversations: out of the inbox now, and later replies skip it. */
export async function mute() {
  const hit = targets();
  if (!hit.length) return;
  const ids = hit.map((r) => r.id);
  await api.mute(ids, true);
  const token = await act("archive", hit, false);
  const back = () => api.mute(ids, false);
  showToast(
    hit.length === 1 ? "Muted" : `Muted ${hit.length} conversations`,
    token,
    back,
    token.length ? undefined : async () => (await back(), void load()),
  );
}

/** Who "the sender" is: in an open conversation, the newest one who wrote in it and isn't you (the companion's
 * person); in the list, the focused conversation's newest sender. */
export function senderHere(): MessageRow | undefined {
  const pointed = aimed();
  if (pointed) return pointed[0];
  if (openRow()) return [...messages].reverse().find((m) => !isMine(m.fromAddr));
  return targets()[0];
}

/** Blocks a sender (or everyone at their domain): mail from them that comes later is read and archived as it
 * arrives, and the target conversations go to Done (in the list, those they sent). One undo puts both back.
 * Nothing tells the sender. */
export async function blockSender(wholeDomain = false, from = senderHere(), hit = targets()) {
  const sender = from && (await api.senderOf(from.id));
  if (!from || !sender) return;
  const addr = wholeDomain ? `@${sender.domain}` : sender.addr;
  const before = wholeDomain ? sender.domainChoice : sender.addressChoice;
  const mine = (r: ThreadRow) => (wholeDomain ? r.fromAddr.toLowerCase().endsWith(addr) : r.fromAddr.toLowerCase() === addr);
  await api.setSender(sender.accountId, addr, "blocked");
  const token = await act("archive", openRow() ? hit : hit.filter(mine), false);
  const back = () => api.setSender(sender.accountId, addr, before);
  const who = wholeDomain ? `everyone at ${sender.domain}` : from.fromName || from.fromAddr;
  showToast(`Blocked ${who}`, token, back, token.length ? undefined : async () => (await back(), void load()));
}

/** Ctrl+U: leaves the open conversation's mailing list. With one-click (RFC 8058) the request is queued like any
 * change and the conversation goes to Done, one undo for both; otherwise the list's page opens in the browser, or
 * its address in compose. */
export async function unsubscribe() {
  const list = [...messages].reverse().find((m) => unsubscribeTarget(m.listUnsubscribe));
  const target = unsubscribeTarget(list?.listUnsubscribe ?? null);
  if (!list || !target || unsubscribed().startsWith("Unsubscribed")) return;
  const who = list.fromName || list.fromAddr;
  const token = list.oneClick ? await api.unsubscribe(list.id).catch(() => null) : null;
  if (token) {
    setUnsubscribed(`Unsubscribed from ${who}.`);
    const done = await act("archive", targets(), false);
    showToast(`Unsubscribed from ${who}`, [...token, ...done], () => setUnsubscribed(""));
  } else if ("web" in target) {
    api.openUrl(target.web);
    setUnsubscribed("Unsubscribe page opened in your browser.");
  } else {
    fromLink(target.mail);
    setUnsubscribed("Unsubscribe mail started.");
  }
}

/** The inbox of the account at this place in the account list (Ctrl+1 … Ctrl+9). */
export function switchAccount(index: number) {
  const account = accounts()[index];
  const inbox = account && folders().find((f) => f.accountId === account.id && f.role === "inbox");
  if (inbox) go({ folder: inbox.id });
}

/** Discards a problem, and says so when later changes to the same messages had to go with it. */
export async function discardProblem(id: number) {
  const later = await api.discardProblem(id);
  if (later === null) showToast("A later change to these messages is being sent. Try again in a moment.", []);
  else if (later > 0) showToast(later === 1 ? "A later change to these messages went too." : `${later} later changes to these messages went too.`, []);
  void refresh();
}

export async function restartToUpdate() {
  try {
    await api.restartToUpdate();
  } catch (e) {
    showToast(`The update didn't install: ${e}`, []);
  }
}

/** Splits the open conversation at the message the keys are on: it and what follows become their own (idea 110).
 * Local only, with an undo; the shape outlasts a resync. */
export async function splitHere(at: MessageRow | undefined) {
  if (!at) return;
  try {
    const undoIt = await api.splitConversation(at.id);
    showToast("Split into its own conversation", [], () => load(), () => api.undoThreadMoves(undoIt).then(() => load()));
    load();
  } catch (e) {
    showToast(String(e), []);
  }
}

/** Joins the selected conversations into one, the focused (or first) one's (idea 110). */
export async function joinSelected() {
  const hit = targets();
  if (hit.length < 2) return showToast("Select the conversations to join first (x)", []);
  const first = current() && hit.some((r) => keyOf(r) === keyOf(current()!)) ? current()! : hit[0];
  try {
    const undoIt = await api.joinConversations([first.id, ...hit.filter((r) => r !== first).map((r) => r.id)]);
    setSelection(new Set<string>());
    showToast(`Joined ${hit.length} conversations`, [], () => load(), () => api.undoThreadMoves(undoIt).then(() => load()));
    load();
  } catch (e) {
    showToast(String(e), []);
  }
}
