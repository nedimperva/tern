// What the main window shows, as signals the rest of src/app reads and writes. One window, so one copy, kept at
// module level like settings.ts and day.ts; App.tsx lays it out.

import { batch, createSignal } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type {
  Account,
  Folder,
  MessageRow,
  OutboxProblem,
  OutboxWaiting,
  Rule,
  Signature,
  SyncProgress,
  SyncState,
  Target,
  ThreadMessage,
  ThreadRow,
} from "../api";
import type { Certificate } from "../certificate";
import type { ComposeInit } from "../components/Compose";
import type { Context } from "../keys";
import { deck, screen } from "../day";
import { shift } from "../motion";
import { setSetting, settings } from "../settings";

export const [accounts, setAccounts] = createSignal<Account[]>([]);
// Every account's signatures, for compose; read again when settings close.
export const [signatures, setSignatures] = createSignal<Signature[]>([]);
export const [syncStates, setSyncStates] = createSignal<Record<number, SyncState>>({});
/** The refused certificate behind an account's "certificate" state. */
export const [certificates, setCertificates] = createSignal<Record<number, Certificate | null>>({});
export const [progress, setProgress] = createSignal<SyncProgress[]>([]);
export const [folders, setFolders] = createSignal<Folder[]>([]);
export const [splitUnread, setSplitUnread] = createSignal<[number, number]>([0, 0]);
/** Conversations waiting in New people (the screener). */
export const [newPeople, setNewPeople] = createSignal(0);
/** Snoozed conversations and the Read later shelf, for the sidebar (idea 159). */
export const [putAway, setPutAway] = createSignal<[number, number]>([0, 0]);
export const [problems, setProblems] = createSignal<OutboxProblem[]>([]);
export const [waiting, setWaiting] = createSignal<OutboxWaiting[]>([]);
export const [ready, setReady] = createSignal(false);
export const [online, setOnline] = createSignal(navigator.onLine);
// A downloaded update waiting for "Restart to update" (AppImage and Windows builds only).
export const [update, setUpdate] = createSignal<string | null>(null);

// Where Tern opens and `g i` goes: the Important split, or the whole inbox with splits off.
export const home = (): Target => ({ role: settings.splitInbox ? "important" : "inbox" });
export const [target, setTarget] = createSignal<Target>(home());
export const [query, setQuery] = createSignal("");
export const [rows, setRows] = createSignal<ThreadRow[]>([]);
/** Which list `rows` were read for: a switch keeps the old rows until the new ones come, so an empty list waits for
 * its own (an empty tab before the inbox flashed Inbox Zero). */
export const listKey = () => JSON.stringify([target(), query().trim()]);
export const [listed, setListed] = createSignal("");
export const [focus, setFocus] = createSignal(0);
export const [selection, setSelection] = createSignal<ReadonlySet<string>>(new Set());
// Some mail has headers only, so words in its body were not searched.
export const [partial, setPartial] = createSignal(false);

// The open conversation, by key, and the row it was opened from (kept if the row leaves the list).
export const [openRow, setOpenRow] = createSignal<ThreadRow | null>(null);
// Sync reloads the open conversation on every change. Reconciling by id keeps unchanged messages as they are,
// so their HTML frames are not rebuilt (which flickered, most visibly on Windows).
const [messagesStore, setMessagesStore] = createStore<ThreadMessage[]>([]);
export const messages = messagesStore;
// The draft open in an inline reply is not shown again as a message above it (owner, 2026-11-02): it is being
// written right there. It comes back as "Draft · R to continue" once compose closes.
let thread: ThreadMessage[] = [];
const [replyDraft, setReplyDraftId] = createSignal<number | null>(null);
const shown = () => {
  const id = replyDraft();
  return id == null ? thread : thread.filter((m) => m.draftId !== id);
};
export const setMessages = (t: ThreadMessage[]) => {
  thread = t;
  setMessagesStore(reconcile(shown(), { key: "id" }));
};
/** The inline reply's saved draft, or null when there is none open. */
export const setReplyDraft = (id: number | null) => {
  if (id === replyDraft()) return;
  setReplyDraftId(id);
  setMessagesStore(reconcile(shown(), { key: "id" }));
};
export const [messageFocus, setMessageFocus] = createSignal(0);
export const [expanded, setExpanded] = createSignal<ReadonlySet<number>>(new Set());
// Whether the open conversation is muted, for "Unmute" in the palette.
export const [openMuted, setOpenMuted] = createSignal(false);
/** What unsubscribing from the open conversation's list did, for its button; empty until then. */
export const [unsubscribed, setUnsubscribed] = createSignal("");

export const [width, setWidth] = createSignal(window.innerWidth);
// The rail sliding over the list: the sidebar's place in a narrow window, or with the sidebar turned off.
export const [rail, setRail] = createSignal(false);
/** From this width the sidebar can stay beside the list and an open conversation (§3). */
export const SIDEBAR_WIDTH = 1100;
// Focus mode: the open conversation over the whole window, list hidden, until F again. Kept for the session.
export const [focusMode, setFocusMode] = createSignal(false);
export const [compose, setCompose] = createSignal<ComposeInit | null>(null);
// New mail folded into a corner card while the person reads; a new compose always opens unfolded.
export const [composeMin, setComposeMin] = createSignal(false);
export const [palette, setPalette] = createSignal(false);
// Opens the palette straight in one command's choices (g l → "Go to folder …").
export const [paletteStart, setPaletteStart] = createSignal<string | undefined>();
export const choose = (command: string) => batch(() => (setPaletteStart(command), setPalette(true)));
export const [setup, setSetup] = createSignal(false);
export const [reviewing, setReviewing] = createSignal(false);
export const [sheet, setSheet] = createSignal(false);
// The file shown in the attachment viewer, if any.
export const [viewing, setViewing] = createSignal<{ message: ThreadMessage; index: number } | null>(null);
// Which settings section is open, if any.
export const [settingsOpen, setSettingsOpen] = createSignal<string | null>(null);
/** The conversations the snooze picker is choosing a time for. */
export const [snoozing, setSnoozing] = createSignal<ThreadRow[] | null>(null);
// `l`: the conversations a Gmail label goes on or comes off.
export const [labeling, setLabeling] = createSignal<ThreadRow[] | null>(null);
export const [perf, setPerf] = createSignal(false);
// A few useful keys in the status strip once the keyboard has been still for a moment.
export const [idle, setIdle] = createSignal(false);

/** Tern draws the window's own buttons on Windows only, at the end of the rightmost column's head. On Linux the
 * window manager handles the window (Hyprland draws no frame and ignores minimize and maximize). There is no title
 * bar on either: each column has its own head, the same on both (canvas "Tern toolbar directions", B). */
export const ownWindowButtons = !navigator.userAgent.includes("Linux");

/** The sidebar sits beside the list now: turned on, room for it, and not in focus mode. */
export const docked = () => settings.sidebar && width() >= SIDEBAR_WIDTH && !focusMode();
/** The title bar's button and Ctrl+\: in a wide window they keep the sidebar open or closed for good; in a
 * narrow one they slide the rail over the list. */
export const toggleSidebar = () =>
  width() >= SIDEBAR_WIDTH && !focusMode() ? (setRail(false), setSetting("sidebar", !settings.sidebar)) : setRail(!rail());

/** The companion beside the open conversation (`i`, `Ctrl+.`). */
/** The companion slides in at the right edge and back out (idea 86). */
export const toggleCompanion = () => shift("side", () => setSetting("companion", !settings.companion));
export const showCompanion = () => {
  if (!settings.companion) shift("side", () => setSetting("companion", true));
};
/** Where the companion's Details are drawn: the open conversation fills it, as the facts, contents and marks are
 * its own (ConversationView portals them in). */
export const [detailsSlot, setDetailsSlot] = createSignal<HTMLElement | null>(null);

/** An inline reply's AI sidebar is open: it takes the companion's column while it is (one panel on the right). */
export const [aiSide, setAiSide] = createSignal(false);
/** Where that sidebar is drawn; App puts it in the companion's place and Compose portals into it. */
export const [aiSlot, setAiSlot] = createSignal<HTMLElement | null>(null);

/** The search box, for `/`. */
export const searchBox: { input?: HTMLInputElement } = {};

export const current = () => rows()[focus()];
export const context = (): Context => (openRow() ? "conversation" : "list");
/** The keyboard is somewhere in the reply under the conversation (or its AI sidebar). Only then does the reply take
 * the keys: clicked away from, the conversation's and the list's keys work again (owner, 2026-11-02). */
const replyFocused = () => !!document.activeElement?.closest(".inline-reply, .ai-side");
const overAll = () =>
  screen() || deck() !== null || reviewing() || palette() || sheet() || settingsOpen() !== null || (compose() !== null && !composeMin() && (!compose()!.inline || replyFocused())) || setup() || rail() || snoozing() !== null || labeling() !== null ||
  viewing() !== null || askingMail() || eml() !== null || ruleFor() !== null;
/** Something is over the list and takes the keys. */
export const dialog = () => overAll() || toolScreen() !== null;
/** The screen shown is this one, with nothing open over it: the keys are its. */
export const hasKeys = (place: Place) => toolScreen() === place && !overAll() && !document.querySelector(".sync-panel");
export const searching = () => query().trim() !== "";
/** All files (`g f`, idea 108), Paper trail (`g $`, idea 115), Waiting (`g w`) or Coming up (`g c`): a screen in the place of the list and the open
 * mail, which stay as they were behind it. One at a time. */
export const [toolScreen, setToolScreen] = createSignal<"files" | "paper" | "waiting" | "coming" | null>(null);
export const filesOpen = () => toolScreen() === "files";
export const paperOpen = () => toolScreen() === "paper";
export const setFilesOpen = (on: boolean) => setToolScreen(on ? "files" : null);
export const setPaperOpen = (on: boolean) => setToolScreen(on ? "paper" : null);
/** Where the open mail was opened from, when it was one of these screens (idea 156): Esc goes back there, to the same
 * row, and not to the inbox. The screen waits behind the mail until then. */
export type Place = "files" | "paper" | "waiting" | "coming" | "morning";
export const [cameFrom, setCameFrom] = createSignal<{ place: Place; thread: string } | null>(null);
/** A screen is up, or waits behind a mail opened from it. */
export const kept = (place: Place) => toolScreen() === place || cameFrom()?.place === place;
/** The screen was opened from the morning, and Esc goes back there. */
export const [fromMorning, setFromMorning] = createSignal(false);
/** Counts changes to the mail, for the screens that read more than the list (Waiting, Coming up). */
export const [mailTick, setMailTick] = createSignal(0);
/** "From now on" is open, starting from this mail, or changing the `rule` that already sorts it. */
export const [ruleFor, setRuleFor] = createSignal<{ mail: MessageRow; rule?: Rule } | null>(null);
/** Counts changes to the rules, for what shows them beside a mail. */
export const [rulesTick, setRulesTick] = createSignal(0);
/** A `.eml` file being shown (idea 132), by path. */
export const [eml, setEml] = createSignal<string | null>(null);
/** Ask your mail is open (`A`, package 17 F). */
export const [askingMail, setAskingMail] = createSignal(false);
/** A question to open Ask your mail with (from the palette's fallback); taken once. */
export const [askFirst, setAskFirst] = createSignal("");
/** The role of the list on show ("" for a folder or label). */
export const role = () => {
  const t = target();
  return "role" in t ? t.role : "";
};
