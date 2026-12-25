// The window's keys, and the two lists made from them: the conversation's `…` menu and the command palette.
// App wraps each in a memo.

import { sidebarKey } from "./panes";
import { api } from "../api";
import { askReplies, suggestions, summon } from "../ai";
import type { MenuItem } from "./menu";
import type { Command } from "../palette";
import { selectedText, switchReading } from "../components/ConversationView";
import { ROLE_NAMES, targetOf } from "../components/Rail";
import { openScreen } from "../day";
import { keyLabel, nameDetail, shortName, type Binding } from "../keys";
import { openFind } from "../find";
import { jumpHit } from "../hits";
import { jumpMark, showRange } from "../marks";
import { glide } from "../motion";
import { aiOn, omarchyAvailable, setSetting, settings, stepTextSize, type Settings } from "../settings";
import {
  accountOf,
  act,
  aimed,
  blockSender,
  folderName,
  inTrash,
  markAllRead,
  moveToSplit,
  mute,
  restartToUpdate,
  screen,
  senderHere,
  shelve,
  startLabel,
  switchAccount,
  targets,
  toggleRead,
  toggleStar,
  unsubscribe,
  wake,
  joinSelected,
  splitHere,
} from "./actions";
import { moveMessage, open, toggleMessage, unmute, viewFiles } from "./conversation";
import { newMessage, reply, respond } from "./composing";
import { escape, extend, go, isSaved, load, move, nextSplit, runSearch, toggleSaved, toggleSelected } from "./list";
import { keyOf, withGroups } from "./rows";
import { hasCalendars } from "./calendars";
import { taskHere, todoistOn } from "./tasks";
import { exportable, exportList, exportName, importMbox, saveEml } from "./files";
import {
  accounts,
  choose,
  context,
  current,
  focus,
  focusMode,
  folders,
  home,
  messageFocus,
  messages,
  openMuted,
  openRow,
  palette,
  perf,
  problems,
  role,
  rows,
  searchBox,
  selection,
  setExpanded,
  setFocusMode,
  setPalette,
  setPerf,
  setReviewing,
  setSelection,
  setFilesOpen,
  setEml,
  setPaperOpen,
  setRuleFor,
  setToolScreen,
  setSettingsOpen,
  setSetup,
  setAskingMail,
  setSheet,
  setSnoozing,
  searching,
  toggleCompanion,
  update,
} from "./state";
import { late, paused } from "./status";
import { showToast, undo } from "./toast";
import { doneLine, putBack, recent, whereNow } from "./recent";

export const bindings = (): Binding[] => [
  { keys: "j", name: "Next conversation", run: () => move(1), repeat: true },
  { keys: "k", name: "Previous conversation", run: () => move(-1), repeat: true },
  { keys: "ArrowDown", name: "Next conversation", run: () => move(1), hidden: true, repeat: true },
  { keys: "ArrowUp", name: "Previous conversation", run: () => move(-1), hidden: true, repeat: true },
  { keys: "PageDown", name: "Down a page", run: () => move(15), hidden: true, repeat: true },
  { keys: "PageUp", name: "Up a page", run: () => move(-15), hidden: true, repeat: true },
  { keys: "Home", name: "First conversation", run: () => move(-focus()), hidden: true },
  { keys: "End", name: "Last conversation", run: () => move(rows().length), hidden: true },
  { keys: "Enter", name: "Open conversation", context: "list", run: () => open(current()) },
  { keys: "o", name: "Open conversation", context: "list", run: () => open(current()), hidden: true },
  { keys: "Shift+Enter", name: "Open in its own window", run: () => void inWindow() },
  { keys: "Escape", name: "Back", run: escape },
  { keys: "e", name: "Done", also: "archive", run: () => act("archive") },
  { keys: "E", name: "Not done (back to Inbox)", run: () => act("inbox") },
  { keys: "!", name: "Mark as spam", also: "junk", careful: true, run: () => act("junk") },
  { keys: "m", name: "Mute", run: mute },
  { keys: "#", name: !searching() && inTrash() ? "Delete permanently" : "Move to Trash", also: "delete remove bin", careful: true, run: () => act("trash") },
  { keys: "Delete", name: !searching() && inTrash() ? "Delete permanently" : "Move to Trash", run: () => act("trash"), hidden: true },
  { keys: "s", name: "Star or unstar", run: toggleStar },
  { keys: "u", name: "Mark read or unread", run: toggleRead },
  { keys: "U", name: "Mark all read here", context: "list", run: () => void markAllRead() },
  { keys: "x", name: "Select conversation", context: "list", run: () => toggleSelected() },
  { keys: "J", name: "Select and move down", context: "list", run: () => extend(1), repeat: true },
  { keys: "K", name: "Select and move up", context: "list", run: () => extend(-1), repeat: true },
  { keys: "Ctrl+a", name: "Select all", context: "list", run: () => setSelection(new Set(rows().map(keyOf))) },
  { keys: "n", name: "Next message", context: "conversation", run: () => moveMessage(1), repeat: true },
  { keys: "p", name: "Previous message", context: "conversation", run: () => moveMessage(-1), repeat: true },
  { keys: "o", name: "Expand or collapse message", context: "conversation", run: () => toggleMessage(messageFocus()) },
  { keys: "Ctrl+f", name: "Find in this conversation", context: "conversation", run: () => openFind(selectedText()) },
  { keys: "Ctrl+f", name: "Search", context: "list", run: () => searchBox.input?.focus(), hidden: true },
  { keys: "]", name: "Next mark", context: "conversation", run: () => jumpMark(1), repeat: true },
  // Beside n and p, which step through messages.
  { keys: "N", name: "Next word searched for", context: "conversation", run: () => jumpHit(1, (r) => showRange(r)), repeat: true },
  { keys: "P", name: "Previous word searched for", context: "conversation", run: () => jumpHit(-1, (r) => showRange(r)), repeat: true },
  { keys: "B", name: "Reading view or the original look", context: "conversation", run: switchReading },
  { keys: "Ctrl+u", name: "Unsubscribe from this list", context: "conversation", run: () => void unsubscribe() },
  { keys: "i", name: "The companion: the person, what's in the mail, promises and files", context: "conversation", run: toggleCompanion },
  ...(todoistOn()
    ? [
        {
          keys: "t",
          name: "Add a task to Todoist from this conversation",
          context: "conversation" as const,
          run: taskHere,
        },
      ]
    : []),
  { keys: "I", name: "Show or hide the person's counts in the companion", context: "conversation", run: () => setSetting("companionCounts", !settings.companionCounts) },
  { keys: "[", name: "Previous mark", context: "conversation", run: () => jumpMark(-1), repeat: true },
  { keys: "Enter", name: "Reply all", context: "conversation", run: () => respond(messages[messageFocus()], "replyAll") },
  { keys: "f", name: "Forward", context: "conversation", run: () => respond(messages[messageFocus()], "forward") },
  { keys: "O", name: "Expand all messages", context: "conversation", run: () => glide(() => setExpanded(new Set(messages.map((m) => m.id)))) },
  { keys: "r", name: "Reply (or continue the draft)", context: "conversation", run: reply },
  { keys: "v", name: "View attachments", context: "conversation", run: viewFiles },
  ...(role() === "new_people"
    ? [
        { keys: "y", name: "Let them in (Important)", context: "list" as const, run: () => void screen(false) },
        { keys: "O", name: "Send them to Other", context: "list" as const, run: () => void screen(true) },
        // Blocking takes all they sent to Done, not only the row's newest conversation.
        { keys: "X", name: "Block them", careful: true, context: "list" as const, run: () => void blockSender(false, senderHere(), withGroups(targets())) },
      ]
    : []),
  ...(aiOn("summaries", messages[0]?.accountId)
    ? [{ keys: "S", name: "Summarize with AI", context: "conversation" as const, run: summon }]
    : []),
  ...(aiOn("replies", messages[0]?.accountId)
    ? [{ keys: "q", name: "Suggest replies with AI", context: "conversation" as const, run: askReplies }]
    : []),
  ...suggestions().map((text, i) => ({
    keys: String(i + 1),
    name: `Reply: ${text}`,
    context: "conversation" as const,
    run: () => respond(messages[messages.length - 1], "reply", undefined, text),
    hidden: true,
  })),
  { keys: "F", name: focusMode() ? "Show the list again" : "Focus mode (hide the list)", context: "conversation", run: () => setFocusMode(!focusMode()) },
  { keys: "z", name: "Undo", run: undo },
  { keys: "h", name: "Snooze", run: () => targets().length > 0 && setSnoozing(targets()) },
  { keys: "L", name: "Read later (on the shelf: back to the inbox)", run: () => void shelve() },
  { keys: "l", name: "Label", run: startLabel },
  { keys: "H", name: "Back from snooze now", run: () => void wake() },
  { keys: "c", name: "Compose", run: newMessage },
  { keys: "/", name: "Search", run: () => searchBox.input?.focus() },
  { keys: "Tab", name: "Next split", context: "list", run: () => nextSplit(1) },
  { keys: "Shift+Tab", name: "Previous split", context: "list", run: () => nextSplit(-1) },
  { keys: "g i", name: "Go to Inbox", run: () => go(home()) },
  { keys: "g o", name: "Start of the day: what waits on you", run: () => void openScreen() },
  ...(settings.screener ? [{ keys: "g n", name: "Go to New people", run: () => go({ role: "new_people" }) }] : []),
  { keys: "g h", name: "Go to Snoozed", run: () => go({ role: "snoozed" }) },
  { keys: "g r", name: "Go to Read later", run: () => go({ role: "later" }) },
  { keys: "g m", name: "Go to Marks (what you marked and noted)", run: () => go({ role: "marked" }) },
  { keys: "g f", name: "All files: every attachment, by kind", run: () => setFilesOpen(true) },
  { keys: "g $", name: "Paper trail: receipts, invoices and orders", run: () => setPaperOpen(true) },
  { keys: "g w", name: "Waiting for a reply: what you asked and nobody answered", run: () => setToolScreen("waiting") },
  { keys: "g c", name: "Coming up: the days ahead your mail names", run: () => setToolScreen("coming") },
  { keys: "g s", name: "Go to Starred", run: () => go({ role: "starred" }) },
  { keys: "g e", name: "Go to Done (Archive)", run: () => go({ role: "archive" }) },
  { keys: "g t", name: "Go to Sent", run: () => go({ role: "sent" }) },
  { keys: "g d", name: "Go to Drafts", run: () => go({ role: "drafts" }) },
  { keys: "g a", name: "Go to All Mail", run: () => go({ role: "all" }) },
  { keys: "g !", name: "Go to Spam", run: () => go({ role: "junk" }) },
  { keys: "g l", name: "Go to folder…", run: () => choose("Go to folder…") },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
    keys: `Ctrl+${n}`,
    name: `Go to account ${n}`,
    run: () => switchAccount(n - 1),
    hidden: true,
  })),
  { keys: "g ;", name: "Edit snippets", run: () => setSettingsOpen("Snippets") },
  { keys: "?", name: "Keyboard shortcuts", run: () => setSheet(true) },
  ...(settings.ai.enabled && settings.ai.summaries && settings.ai.accounts.length
    ? [{ keys: "A", name: "Ask your mail: a question about all of it, with AI", run: () => setAskingMail(true) }]
    : []),
  { keys: "Ctrl+,", name: "Settings", run: () => setSettingsOpen("Appearance") },
  { keys: "Ctrl+q", name: "Quit Tern", run: () => void api.quit() },
  { keys: "", name: paused() ? "Resume sync" : "Pause sync", run: () => void api.setSyncPaused(!paused()) },
  ...(update() ? [{ keys: "", name: `Restart to update to ${update()}`, run: restartToUpdate }] : []),
  { keys: "Ctrl+P", name: "Performance overlay", run: () => setPerf(!perf()) },
  { keys: "Ctrl+\\", name: "Show or hide the sidebar", run: sidebarKey },
  { keys: "Ctrl+.", name: "Show or hide the companion", run: toggleCompanion },
  { keys: "Ctrl++", name: "Larger text", run: () => sayTextSize(1) },
  // The same key without Shift, on the keyboards where + is over =.
  { keys: "Ctrl+=", name: "Larger text", run: () => sayTextSize(1), hidden: true },
  { keys: "Ctrl+-", name: "Smaller text", run: () => sayTextSize(-1) },
  { keys: "Ctrl+0", name: "Text at its own size", run: () => sayTextSize(0) },
  { keys: "Ctrl+k", name: "Command palette", run: () => setPalette(!palette()), hidden: true },
];

const sayTextSize = (by: 1 | -1 | 0) => showToast(`Text size ${stepTextSize(by)} %`, []);

/** The open or focused conversation in a window of its own (idea 123). */
async function inWindow() {
  const r = aimed()?.[0] ?? openRow() ?? current();
  if (r) await api.openWindow(r.id, r.subject || "(no subject)").catch((e) => showToast(String(e), []));
}

/** The conversation's `…` menu: its actions in the order people reach for them, each with its key. */
// The everyday twelve in groups with a gap between them (idea 21): answer, sort it, put it away. The rest wait in
// View, Sender and More, so the menu never scrolls (canvas "Tern quieter screens", 8).
const MENU_KEYS: [string, Partial<MenuItem>][] = [
  ["r", { group: "answer" }],
  ["Enter", { group: "answer" }],
  ["f", { group: "answer" }],
  ["e", { group: "sort" }],
  ["h", { group: "sort" }],
  ["L", { group: "sort" }],
  ["s", { group: "sort" }],
  ["u", { group: "sort" }],
  ["m", { group: "away" }],
  ["!", { group: "away" }],
  ["#", { group: "away" }],
  ["F", { sub: "View" }],
  ["Ctrl+f", { sub: "View" }],
  ["O", { sub: "View" }],
  ["Shift+Enter", { sub: "View" }],
  ["v", { sub: "More" }],
];
export const menu = (all: Binding[]) => {
  const items: MenuItem[] = MENU_KEYS.flatMap(([k, where]) => {
    const b = all.find((b) => b.keys === k && (!b.context || b.context === "conversation"));
    if (!b || (k === "v" && !messages.some((m) => m.attachments.length))) return [];
    return [{ name: shortName(b.name), keys: keyLabel(b.keys), ...where, run: () => void b.run() }];
  });
  // The last of its group: marking unread, then moving.
  items.splice(items.findIndex((i) => i.group === "away"), 0, { name: "Move to…", group: "sort", run: () => void choose("Move to…") });
  items.push(...[...fromNowOn(), ...blocking()].map((b) => ({ ...b, sub: "Sender" })));
  // The message the keys are on, else the newest: its source from the server, as a file.
  const m = messages[messageFocus()] ?? messages[messages.length - 1];
  // Not the first message: splitting there would change nothing.
  if (m && messages.indexOf(m) > 0) items.push({ name: "Split the conversation here", sub: "More", run: () => void splitHere(m) });
  if (m) items.push({ name: "Save as .eml", sub: "More", run: () => void saveEml(m.id) });
  return items;
};

/** A rule from this mail: the dialog, not a key, since it is made once and then forgotten. */
const fromNowOn = (): MenuItem[] => {
  const r = senderHere();
  return r ? [{ name: `From now on, for mail like this…`, run: () => setRuleFor({ mail: r }) }] : [];
};

/** Block the sender, or everyone at their domain: in the menu and the palette, with no key (`B` reads). */
const blocking = (): MenuItem[] => {
  const r = senderHere();
  const domain = r?.fromAddr.split("@")[1];
  if (!r || !domain) return [];
  return [
    { name: `Block ${r.fromName || r.fromAddr}`, run: () => void blockSender(false) },
    { name: `Block everyone at ${domain}`, run: () => void blockSender(true) },
  ];
};

const SCREENS = ["g w", "g c", "g o"];
/** Quicker by key than by name: these end the palette's list (idea 168). */
const moving = (b: Binding) => b.repeat || b.keys === "Escape" || (b.keys === "Enter" && b.context === "list");

/** The command palette: every key that works here, then what has no key. */
export const commands = (all: Binding[]): Command[] => [
  ...all
    .filter((b) => !b.hidden && !b.keys.startsWith("Ctrl+,") && b.keys !== "g l" && (!b.context || b.context === context()))
    // The screens that say what waits and what comes lead their group.
    .sort((a, b) => Number(SCREENS.includes(b.keys)) - Number(SCREENS.includes(a.keys)))
    .map((b) => ({
      name: shortName(b.name),
      detail: nameDetail(b.name),
      also: b.also,
      careful: b.careful,
      keys: keyLabel(b.keys),
      group: b.keys.startsWith("g ") ? "Go to" : moving(b) ? "Moving around" : "Actions",
      run: () => void b.run(),
    })),
  ...(searching() ? [{ name: isSaved() ? "Forget this search" : "Save this search", group: "Actions", run: toggleSaved }] : []),
  ...settings.savedSearches.map((q) => ({ name: q, group: "Saved searches", run: () => runSearch(q) })),
  ...(settings.splitInbox
    ? [
        { name: "Move sender to Other", group: "Actions", run: () => void moveToSplit(true) },
        { name: "Move sender to Important", group: "Actions", run: () => void moveToSplit(false) },
      ]
    : []),
  ...fromNowOn().map((b) => ({ ...b, group: "Actions" })),
  ...blocking().map((b) => ({ ...b, group: "Actions", careful: true })),
  ...(exportable() ? [{ name: `Export ${exportName()} as mbox`, group: "Actions", run: () => void exportList() }] : []),
  { name: "Import an mbox file…", group: "Actions", run: () => void importMbox() },
  { name: "Open an .eml file…", group: "Actions", run: () => void api.pickFiles().then((p) => p[0] && setEml(p[0])) },
  ...(selection().size > 1 ? [{ name: `Join the ${selection().size} selected into one conversation`, group: "Actions", run: () => void joinSelected() }] : []),
  ...(openRow() && messages.length > 1 && messageFocus() > 0
    ? [{ name: "Split the conversation at this message", group: "Actions", run: () => void splitHere(messages[messageFocus()]) }]
    : []),
  ...(recent().length
    ? [
        {
          // Where things went, after the undo window (idea 137): each opens the mail where it is now.
          name: "Recently done…",
          group: "Go to",
          args: () =>
            recent().flatMap((d) => [
              {
                name: doneLine(d),
                run: () =>
                  void whereNow(d).then((row) => {
                    if (row) return open(row, false);
                    showToast("That mail is no longer here", []);
                  }),
              },
              ...(d.from ? [{ name: `Put back in the Inbox: ${d.rows.length === 1 ? d.rows[0].subject || "no subject" : `${d.rows.length} conversations`}`, run: () => void putBack(d).then(() => (showToast("Back in the Inbox", []), load())) }] : []),
            ]),
        },
      ]
    : []),
  {
    name: "Move to…",
    group: "Actions",
    args: () => {
      // Folders of the accounts the conversations are in, except where they are now.
      const hit = targets();
      const accountIds = new Set(hit.map((r) => r.accountId));
      const here = new Set(hit.map((r) => r.folderId));
      return folders()
        .filter((f) => accountIds.has(f.accountId) && !here.has(f.id))
        .map((f) => ({
          name: accounts().length > 1 ? `${folderName(f)} — ${accountOf(f.accountId)}` : folderName(f),
          run: () => void act({ moveTo: f.id }, hit),
        }));
    },
  },
  {
    name: "Go to folder…",
    keys: keyLabel("g l"),
    group: "Go to",
    args: () =>
      folders().map((f) => ({
        name: accounts().length > 1 ? `${folderName(f)} — ${accountOf(f.accountId)}` : folderName(f),
        run: () => go(targetOf(f)),
      })),
  },
  {
    name: "Switch account…",
    keys: "Ctrl 1–9",
    group: "Accounts",
    args: () => accounts().map((a, i) => ({ name: a.email, keys: `Ctrl ${i + 1}`, run: () => switchAccount(i) })),
  },
  {
    name: "Mood…",
    group: "Settings",
    args: () =>
      (
        [
          ["system", "Follow the system"],
          ["light", "Dawn"],
          ["dark", "Dusk"],
          ["sea", "Night Sea"],
          ...(omarchyAvailable() ? [["omarchy", "Follow Omarchy"]] : []),
        ] as [Settings["theme"], string][]
      ).map(([t, name]) => ({ name, run: () => setSetting("theme", t) })),
  },
  { name: "Settings", keys: keyLabel("Ctrl+,"), group: "Settings", run: () => setSettingsOpen("Appearance") },
  { name: "Who fills your inbox", group: "Settings", run: () => setSettingsOpen("Senders") },
  { name: hasCalendars() ? "Choose your calendars" : "Connect Google Calendar", group: "Settings", run: () => setSettingsOpen("Calendars") },
  ...(openRow() && openMuted() ? [{ name: "Unmute conversation", group: "Actions", run: () => void unmute() }] : []),
  { name: "Add account", group: "Accounts", run: () => setSetup(true) },
  ...(problems().length || late().length
    ? [{ name: problems().length ? "Review changes that didn't go through" : "Review changes waiting to go out", run: () => setReviewing(true) }]
    : []),
  // With one account, the folders its keys already go to are not said twice.
  ...folders()
    .filter((f) => accounts().length > 1 || !["inbox", "sent", "drafts", "archive", "all", "junk"].includes(f.role))
    .map((f) => ({
      group: "Go to",
      name: `Go to ${ROLE_NAMES[f.role] ?? f.name}`,
      detail: accounts().length > 1 ? accounts().find((a) => a.id === f.accountId)?.email : undefined,
      run: () => go({ folder: f.id }),
    })),
];
