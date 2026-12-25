// The UI's only door to the engine. Inside Tauri it calls the Rust commands; in a plain browser (`npm run dev`) it
// answers from a fake mailbox, so the UI can be worked on without an account.

import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Certificate } from "./certificate";
import { codeAsHtml } from "./htmlSignature";
import type { BackupData } from "./backup";

/** The start of the day: what came in since the person was last here and what needs them (see `day_start`). */
export type DayStart = {
  since: number;
  newSince: number;
  needYou: ThreadRow[];
  /** The ones that wait from before the last two weeks: how many, and from when to when (Unix seconds). */
  older: { count: number; from: number; to: number };
  back: ThreadRow[];
  waiting: ThreadRow[];
  rest: number;
  /** The Read later shelf, then lists that wrote since; minutes is null while only the headers are here. */
  toRead: (ThreadRow & { minutes: number | null })[];
};
/** An AI summary of a conversation (package 10): one line, then the points under it. */
/** A message in another language (idea 122); `text` is empty when it was in that language already. */
/** A `.eml` file as the viewer shows it; `html` is cleaned already. */
export type EmlView = {
  path: string;
  subject: string;
  fromName: string;
  fromAddr: string;
  to: string;
  cc: string;
  date: number;
  text: string | null;
  html: string | null;
  attachments: string[];
};
/** Where messages were before a split or join, handed back for Undo. */
export type ThreadUndo = { moves: [number, string][]; split: [string, string] | null };
export type AiTranslation = { text: string; cached: boolean; sentChars: number };
export type AiSummary = { line: string; facts: AiFact[]; points: string[]; cached: boolean };
/** A summary's fact, for a chip: the nearest date that matters, what is asked of you, or what was decided. */
export type AiFact = { kind: "due" | "asked" | "decided"; text: string };
/** An answer about a conversation: `messages` are the ids its [n] count by, oldest first; what was sent, for the
 * receipt under it. */
export type AiAnswer = { text: string; messages: number[]; sentChars: number; route: { provider: AiProvider; model: string } };
/** A line of a summary over many conversations, with the newest message of each it rests on. */
export type AiPoint = { text: string; messages: number[] };
/** An mbox import that was queued: its undo token, the folder it goes to, how many messages. */
export type Imported = { token: number; folder: string; total: number };
/** How an mbox export went. */
export type Exported = { written: number; missing: number; stopped: boolean; path: string };
/** What came in overnight, in a few lines, and what was sent to get it. */
export type AiOvernight = { points: AiPoint[]; conversations: number; sentChars: number; route: { provider: AiProvider; model: string } };
/** A local Paper trail candidate handed to the AI to verify. */
export type AiPaperCandidate = { id: number; kind: string; amount: number | null; currency: string | null };
/** The AI's verdict on one Paper trail candidate: drop it, or keep it with verified kind and amount. */
export type AiPaperVerdict = { id: number; keep: boolean; kind: string | null; amount: number | null; currency: string | null; reason: string };
export type AiPaperCheck = { verdicts: AiPaperVerdict[]; checked: number; skipped: number; sentChars: number; route: { provider: AiProvider; model: string } };
/** One suggested reply: a few words on what it does, and the reply. */
export type AiSuggestion = { label: string; text: string };
/** A style just learned, with made-up notes written plainly and in that style, shown once. */
export type AiLearned = {
  style: AiStyle;
  preview: { notes: string; plain: string; yours: string; pickedUp: string[] } | null;
};
/** Tokens spent today (UTC) and the answers kept, by kind ("summary", "replies", "style"). */
export type AiStats = { tokensToday: number; kept: Record<string, number> };
/** Who answers AI requests, with the person's own key. */
export type AiProvider = "anthropic" | "openai" | "gemini";
/** How someone writes from an account, learned from their sent mail when they asked. */
export type AiStyle = { accountId: number; note: string; samples: number; updated: number };
/** A passage marked while reading, with an optional note; `message` is its message in the conversation asked. */
export type Mark = { id: number; message: number; text: string; note: string; created: number };
/** What Write with AI sends: the person's own text so far (may be empty), what they ask now, the conversation it
 * answers (by Message-ID; the quote when that is not here), the talk so far, and whether it is new mail. */
export type AiWriteInput = {
  accountId: number;
  draft: string;
  request: string;
  inReplyTo: string | null;
  replyingTo: string | null;
  turns: { request: string; wrote: string }[];
  newMail: boolean;
  /** "In your style" unticked: this answer goes without the style note. */
  plain?: boolean;
};
/** Someone the AI named in new mail, as said ("Tom"), and who that is in the contacts on this computer. */
/** `stranger`: an address the AI wrote that is neither a contact nor typed by the person; never added by itself. */
export type AiRecipient = { asked: string; address: string | null; name: string; others: Contact[]; stranger: boolean };
/** What Write with AI wrote: the text, and for new mail its subject and people. */
export type AiWritten = { body: string; subject: string | null; to: AiRecipient[]; cc: AiRecipient[] };

/** "tls": encrypted from the first byte (IMAP 993, SMTP 465). "starttls": upgraded before sign-in (IMAP 143, SMTP 587). */
export type Security = "tls" | "starttls";
export type AccountConfig = {
  email: string;
  displayName: string;
  /** A short name to tell accounts apart ("Work"); empty shows the name, then the address. Not on the From line. */
  label?: string;
  username: string;
  imapHost: string;
  imapPort: number;
  imapSecurity: Security;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: Security;
  /** "google": signed in with Google in the browser, no password. Missing means a password. */
  auth?: "password" | "google";
  /** Other addresses it sends as, through the same server (an iCloud custom domain, an alias). */
  aliases?: Alias[];
};
/** An extra From address of an account; an empty name uses the account's. */
export type Alias = { email: string; name: string };
export type Account = AccountConfig & { id: number };
/** What a `mailto:` link fills in. */
export type Mailto = { to: string[]; cc: string[]; bcc: string[]; subject: string; body: string };
/** A settings file picked for import (Settings → Backup). A sealed one stays in the engine until its passphrase. */
export type PickedSettings = { text: string | null; locked: boolean };
/** A secret a sealed backup holds, by name only, and whether this computer has its own (then kept). */
export type HeldSecret = { name: string; here: boolean };
/** What a sealed backup holds, once opened: its settings part, and its secrets by name. Nothing is taken yet. */
export type UnlockedSettings = { text: string; accounts: HeldSecret[]; aiKeys: HeldSecret[]; todoist: HeldSecret | null };
/** The secrets that go in a backup, one by one: accounts by address, AI keys by provider (tern_core::backup::SecretPicks). */
export type SecretPicks = { accounts: string[]; aiKeys: AiProvider[]; todoist: boolean };
/** Which kinds of secrets to take out of a backup (tern_core::backup::SecretParts). */
export type SecretParts = { accounts: boolean; aiKeys: boolean; todoist: boolean };
/** What taking a backup's secrets did: what was added, and what was kept because this computer had its own. */
export type RestoredSecrets = { added: string[]; present: string[]; aiKeys: string[]; aiKept: string[]; todoist: "added" | "kept" | null };
/** What restoring a backup's database parts added; `missing` are accounts it names that aren't here. */
export type RestoredData = { senders: number; notes: number; styles: number; missing: string[] };
/** Mail a notification was about. */
/** Saved text that compose inserts after `;shortcut`; `{first_name}` and the like are filled in there. It can be
 * kept to one account, and can also set the subject (when compose has none) and add people to Cc. `used` and
 * `lastUsed` (Unix seconds) are counted by the engine. */
export type Snippet = {
  id: number;
  shortcut: string;
  name: string;
  body: string;
  accountId: number | null;
  subject: string | null;
  cc: string[];
  used: number;
  lastUsed: number | null;
};
/** One of an account's signatures: plain text, with `html` when it has formatting. An account has at most one for
 * new mail and one for replies and forwards. */
export type Signature = {
  id: number;
  accountId: number;
  name: string;
  body: string;
  html: string | null;
  /** `html` is the person's own, pasted from another mail app: it goes out as it is, under the text. */
  custom?: boolean;
  forNew: boolean;
  forReply: boolean;
};

/** How far one account's download has come: messages here against the server's counts, and how many have their
 * text (what search reads in full). */
export type SyncProgress = {
  accountId: number;
  have: number;
  total: number;
  /** Folders not checked yet, whose size is unknown. */
  unchecked: number;
  withText: number;
  messages: number;
};

export type NewMail = { id: number; accountId: number; threadId: string; subject: string };
export type Folder = { id: number; accountId: number; name: string; role: string; unread: number };
export type MessageRow = {
  id: number;
  accountId: number;
  folderId: number;
  threadId: string;
  subject: string;
  fromName: string;
  fromAddr: string;
  date: number;
  snippet: string;
  seen: boolean;
  flagged: boolean;
  hasAttachments: boolean;
};

/** Where a sender's mail goes: what the person chose for the address or its domain, else what the headers give. */
export type SenderState = "important" | "other" | "blocked";
/** Who sent a message, and where their mail goes. `addressChoice` and `domainChoice` are null where nothing was chosen. */
export type Sender = {
  accountId: number;
  addr: string;
  domain: string;
  state: SenderState;
  addressChoice: SenderState | null;
  domainChoice: SenderState | null;
  /** Their mail waits in New people: nothing was chosen about them yet. */
  waiting: boolean;
};
/** A choice made about a sender: `addr` is an address, or `@domain` for everyone there. `since` is 0 for old ones. */
export type SenderChoice = { accountId: number; addr: string; name: string; state: SenderState; since: number };
/** A sender and how much they wrote lately. `newest` is their newest message, for `setSplit`. */
export type SenderVolume = {
  accountId: number;
  addr: string;
  name: string;
  count: number;
  newest: number;
  listUnsubscribe: string | null;
  other: boolean;
};
/** Someone to write to, from the mail on this computer. */
export type Contact = { email: string; name: string; /** The person has written to them before. */ written?: boolean };
export type ContactCard = { email: string; name: string; sent: number; received: number; recent: MessageRow[] };
/** The companion's facts about a person, from this computer. */
export type PersonFacts = {
  email: string;
  /** Messages from them in each of the last 12 months, oldest first. */
  months: number[];
  /** Their first message here (Unix seconds); 0 when none is. */
  since: number;
  conversations: number;
  /** Someone else at their domain you've written to. */
  knownAtDomain: string | null;
  /** Their newest message came through a mailing list. */
  list: boolean;
  /** Of their latest messages (up to 10), how many there are and how many were opened. */
  latest: number;
  opened: number;
  /** One message of each of their unread conversations in an inbox. */
  unopened: number[];
  /** Your note on them, kept only here. */
  note: string;
};
/** A calendar of a Google account; `shown` once it is ticked in Settings → Calendars. */
export type Calendar = { id: string; name: string; colour: string; shown: boolean };
/** `readAt`: when it was last read, in seconds; `problem`: why it can't be read any more, in words, and whether signing
 * in again helps. */
export type CalendarAccount = { email: string; readAt: number | null; problem: string | null; signInAgain: boolean; calendars: Calendar[] };
/** An event on a ticked calendar. An all-day one runs from midnight in UTC to the midnight after its last day. */
export type CalendarEvent = {
  id: string;
  uid: string;
  start: number;
  end: number;
  allDay: boolean;
  title: string;
  place: string;
  link: string;
  answer: "yes" | "maybe" | "no" | null;
  free: boolean;
  account: string;
  calendar: string;
  calendarName: string;
  colour: string;
};
export type TodoistProject = { id: string; name: string; inbox: boolean };
/** What the task box sends. */
export type TaskInput = {
  title: string;
  due?: string | null;
  projectId?: string | null;
  label?: string | null;
  note?: string | null;
  /** The ask or promise it was made from (`promises.ts` key). */
  source?: string | null;
};
/** A task the AI proposes for the task box; `due` as Todoist reads it, empty when none. */
export type TaskSuggestion = { title: string; due: string; note: string; sentChars: number; route: { provider: AiProvider; model: string } };
/** A task made from a conversation; `url` once Todoist has it. */
export type TaskRow = { id: number; title: string; due: string | null; url: string | null; done: boolean; source: string | null };
/** A file exchanged with a person, from any conversation. */
export type PersonFile = {
  messageId: number;
  accountId: number;
  threadId: string;
  subject: string;
  date: number;
  /** You sent it to them. */
  mine: boolean;
  index: number;
  name: string;
  mime: string;
  size: number;
  /** Who sent the message, by name else address. */
  from: string;
};
export type ThreadMessage = MessageRow & {
  messageId: string | null;
  toAddrs: string;
  bodyText: string | null;
  bodyHtml: string | null;
  /** False while only the headers are here; opening the message asks for the body, and "mail-changed" follows. */
  bodyLoaded: boolean;
  attachments: { name: string; mime: string; size: number }[];
  /** Set when this is a draft being written in Tern. */
  draftId: number | null;
  /** The List-Unsubscribe header, raw: `<mailto:…>, <https://…>`. */
  listUnsubscribe: string | null;
  /** The list offers one-click unsubscribe (RFC 8058): `unsubscribe` queues it. */
  oneClick: boolean;
  /** The calendar part of an invitation, read by `src/invite.ts`. */
  invite?: string | null;
};
/** One conversation in a list: its newest message in the listed folder(s), and the whole conversation's totals. */
export type ThreadRow = MessageRow & {
  count: number;
  unread: number;
  flagged: boolean;
  /** Who wrote in it, first to last, each once; "me" for the account itself. At most four. */
  participants: string[];
  /** When a snoozed conversation comes back (Unix seconds). */
  snoozedUntil: number | null;
  /** A follow-up on a sent message came due with no reply: pinned at the top of the inbox until done. */
  followUp?: boolean;
  /** Gmail labels on any of its messages. */
  labels?: string[];
  /** New people shows a row per person: their newest conversation, with the others they started in `group`. */
  group?: ThreadRow[];
  /** Found by searching the server, its text not here yet. */
  fromServer?: boolean;
  /** Who its newest message went to, when the person wrote it: Sent says "To Priya". */
  sentTo?: string[];
  /** Where a search's other matches in the same conversation are, for what is done to the whole of it. */
  folders?: number[];
  /** One of the best matches, which lead a search's results. */
  best?: boolean;
};
/** Where an account's sync stands. */
export type SyncState = "connecting" | "syncing" | "idle" | "offline" | "certificate" | "auth-failed" | "paused";
/** That, with the server's certificate when it was refused ("certificate"). */
export type SyncReport = { state: SyncState; certificate: Certificate | null };
/** "junk" marks spam; "inbox" is Mark Not Done; `moveTo` takes a folder id (folders of other accounts are skipped). */
export type Action =
  | "archive"
  | "trash"
  | "junk"
  | "inbox"
  | { moveTo: number }
  | "markRead"
  | "markUnread"
  | "star"
  | "unstar";
/** Whether the action moves mail to another folder, so the list it is in loses it. */
export const moves = (a: Action) => typeof a === "object" || a === "archive" || a === "trash" || a === "junk" || a === "inbox";
/** A folder, every folder with a role (the unified inbox), or a Gmail label (its folder's id). */
/** What leads a search's results. `more`: only the newest matches were counted, so the counts are at least that. */
export type SearchBest = {
  rows: MessageRow[];
  person: { name: string; email: string; count: number } | null;
  label: { name: string; count: number } | null;
  files: number;
  more: boolean;
};
/** "From now on": mail that fits every part given goes to `place`, read or starred if asked. An empty part fits any. */
export type Rule = {
  id: number;
  accountId: number;
  /** An address, or "@domain" for everyone there. */
  from: string;
  /** Words that all stand in the subject. */
  subject: string;
  /** One of the person's own addresses the mail was sent to. */
  to: string;
  attachment: boolean;
  place: "inbox" | "archive" | { folder: string };
  read: boolean;
  star: boolean;
  created: number;
};
/** What a rule would have caught in the last year: how many, since when, the newest, and those still in the inbox. */
export type RuleCatch = { count: number; since: number | null; newest: MessageRow[]; inbox: number[] };
/** A conversation the person wrote last in: that mail's words, who it went to, and when it comes back if they asked. */
export type WaitingMail = ThreadRow & { text: string; to: Contact[]; remind: number | null };
/** A recent mail that may name a day still to come. */
export type AheadMail = MessageRow & { text: string; mine: boolean; invite?: string | null };
/** What the person said to an invitation; `uid` is the event's own id. */
export type InviteAnswer = { accountId: number; uid: string; answer: "yes" | "maybe" | "no" };
export type Target = { folder: number } | { role: string } | { label: number };
export type Cursor = { date: number; id: number };
/** A file attached to a draft (Tern's own copy). */
export type OutgoingAttachment = {
  path: string;
  name: string;
  mime: string;
  size: number;
  /** A picture put in the text, named there as `cid:…`. */
  cid?: string;
};
/** Where a forwarded message is on the server; its attachments go along when the forward is sent. */
export type ForwardOf = { folder: string; uid: number; validity: number | null; messageId: string | null };
export type Draft = {
  /** Sent as this alias of the account; missing or not one of its aliases sends as the account's address. */
  from?: string | null;
  attachments?: OutgoingAttachment[];
  forwardOf?: ForwardOf | null;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  /** The same message as rich text; `body` is its plain-text version. */
  html?: string | null;
  inReplyTo?: string | null;
  references?: string[];
  /** The HTML signature (Signature.custom) shown under the text, and what goes out with it in place. */
  htmlSignature?: number | null;
  outBody?: string | null;
  outHtml?: string | null;
  /** An answer to an invitation, for the organiser's calendar. */
  calendar?: string | null;
};
export type ReplyKind = "reply" | "replyAll" | "forward";
/** A draft as compose last saved it. */
export type DraftRecord = { id: number; accountId: number; draft: Draft & { messageId?: string | null }; updatedAt: number };
/** How a reply or forward starts; the UI writes the quote header in the person's language. */
export type ReplyInit = {
  accountId: number;
  /** The alias the message went to (or came from), to answer from; null answers from the account's address. */
  from: string | null;
  to: string[];
  cc: string[];
  subject: string;
  inReplyTo: string | null;
  references: string[];
  quoteFrom: string;
  quoteDate: number;
  quoteText: string;
  quoteTo: string;
  quoteCc: string;
  forwardOf: ForwardOf | null;
};
export type Preset = {
  imapHost: string;
  imapPort: number;
  imapSecurity: Security;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: Security;
  note: string | null;
};
export type Applied = { token: number[]; accounts: number[]; drafts: number[] };
/** Settings → About. */
/** `updates`: this copy installs its own updates (the AppImage, Windows), so the update channel applies. */
export type About = { version: string; logFile: string; details: string; updates: boolean };
/** Queued work Tern stopped retrying: it waits for the person to retry or discard it. */
export type OutboxProblem = {
  id: number;
  accountId: number;
  what: string;
  attempts: number;
  lastError: string;
  gaveUpAt: number;
  /** A send that broke off after the server got the message: it may have gone out already. */
  maybeSent: boolean;
};
/** Work on its way to the server: in the undo window, waiting for the connection, or between tries. */
export type OutboxWaiting = {
  id: number;
  accountId: number;
  what: string;
  /** Unix seconds of the next try. */
  notBefore: number;
  attempts: number;
  /** Why the last try failed; empty if none did. */
  lastError: string;
  /** The sync worker has it in hand right now. */
  sending: boolean;
  /** False while it is being sent, or when later changes depend on it. */
  canDiscard: boolean;
  /** Sent later on purpose: `notBefore` is the time picked. */
  scheduled: boolean;
  /** A scheduled send whose time passed while Tern was closed; it waits for Send now or Edit. */
  held: boolean;
};

/** Send later and a follow-up reminder, both Unix seconds. */
export type SendOptions = { at?: number | null; followUp?: number | null };

export interface Api {
  accounts(): Promise<Account[]>;
  /** The name on mail sent from the account; empty sends the address alone. */
  setAccountName(id: number, name: string): Promise<void>;
  /** Sets the account's label (see Account.label); returns what was kept. */
  setAccountLabel(id: number, label: string): Promise<string>;
  /** Replaces the account's other From addresses; returns what was kept (trimmed, each once). */
  setAccountAliases(id: number, aliases: Alias[]): Promise<Alias[]>;
  folders(): Promise<Folder[]>;
  preset(email: string): Promise<Preset | null>;
  addAccount(config: AccountConfig, password: string): Promise<Account>;
  /** Whether this build has a Google client for "Continue with Google". */
  googleAvailable(): Promise<boolean>;
  /** Signs in with Google in the browser: adds the account, or switches an existing one (`hint`) to it. */
  googleSignIn(name: string, hint?: string): Promise<Account>;
  /** A new password for an account whose server refuses the old one; checked against the server first. */
  setPassword(id: number, password: string): Promise<void>;
  /** Removes the account and everything Tern keeps of it. The server keeps its mail. */
  removeAccount(id: number): Promise<void>;
  /** Bytes of downloaded attachments and inline images kept on disk. */
  receivedCacheSize(): Promise<number>;
  /** A message's source as the server holds it ("Show original"), downloaded and not kept. */
  messageSource(id: number): Promise<string>;
  clearReceivedCache(): Promise<void>;
  list(target: Target, before: Cursor | null, limit: number): Promise<MessageRow[]>;
  /** Conversations with a message in `target`, newest first; `before` is the last row's (date, id). */
  listThreads(target: Target, before: Cursor | null, limit: number): Promise<ThreadRow[]>;
  /** The rows these conversations (`accountId:threadId`) have in `target`; one not in it now is left out. */
  threadsIn(target: Target, keys: string[]): Promise<ThreadRow[]>;
  /** An action on whole conversations, each named by its row's message id. */
  applyConversations(ids: number[], action: Action, target: Target): Promise<Applied>;
  /** Every unread message in the list marked read, loaded or not. */
  markAllRead(target: Target): Promise<Applied>;
  /** Puts a Gmail label (its folder's id) on these conversations, or takes it off; undo like any action. */
  labelConversations(ids: number[], label: number, add: boolean): Promise<Applied>;
  thread(id: number): Promise<ThreadMessage[]>;
  /** Search with filters (see crates/tern-core/src/query.rs). `partial`: words were not looked for in mail without its text. */
  search(query: string, before: Cursor | null, limit: number): Promise<{ rows: MessageRow[]; partial: boolean; hasMore: boolean }>;
  /** The conversations of these messages as list rows, each led by the message given, in the order given. */
  conversationsOf(ids: number[]): Promise<ThreadRow[]>;
  /** How many conversations a search finds in all (ideas 107, 169). */
  searchCount(query: string): Promise<number>;
  /** The best matches of a search, and the person, label and files among what it finds. */
  searchBest(query: string): Promise<SearchBest>;
  /** These messages as rows, where they are now. */
  messageRows(ids: number[]): Promise<MessageRow[]>;
  /** Each account's server searched for the query's words where mail isn't all here; what it found, newest first. */
  searchServer(query: string): Promise<MessageRow[]>;
  /** A message's source from the server, saved where the person picks; false if they cancelled. */
  saveEml(id: number): Promise<boolean>;
  /** A folder or a search's results as one mbox file; null if the person cancelled the save dialog. */
  exportMbox(folder: number | null, query: string | null, name: string): Promise<Exported | null>;
  exportStop(): Promise<void>;
  /** An mbox file the person picks, uploaded into a new folder of this account; null if they cancelled. */
  importMbox(account: number): Promise<Imported | null>;
  /** How far an export is; returns a function that stops listening. */
  onExportProgress(f: (p: { done: number; total: number }) => void): () => void;
  apply(ids: number[], action: Action): Promise<Applied>;
  undo(token: number[]): Promise<boolean>;
  /** Queues a send; `delay` is the undo window in seconds; `draftId` when it was a saved draft. */
  send(accountId: number, draft: Draft, delay?: number, draftId?: number | null, options?: SendOptions): Promise<number[]>;
  /** A scheduled send goes now (also one held after Tern was closed). */
  sendNow(id: number): Promise<void>;
  /** Saves compose's contents; returns the draft id. `uploadNow` when compose closes. */
  saveDraft(id: number | null, accountId: number, draft: Draft, uploadNow: boolean): Promise<number>;
  draft(id: number): Promise<DraftRecord | null>;
  /** The draft a message row stands for, if it is one being written in Tern. */
  draftForMessage(id: number): Promise<DraftRecord | null>;
  discardDraft(id: number): Promise<void>;
  undoDiscard(id: number): Promise<boolean>;
  /** A refused send, back as a draft to fix. */
  problemToDraft(id: number): Promise<DraftRecord>;
  /** People to suggest for what is typed in a recipient field, best first. */
  contacts(query: string): Promise<{ email: string; name: string }[]>;
  /** A person's card: counts, and your latest conversations with them. */
  contactCard(email: string): Promise<ContactCard>;
  /** The companion's facts about a person, as mail to that account sees them. */
  person(accountId: number, email: string): Promise<PersonFacts>;
  /** Keeps your note on someone; an empty one is none. */
  setPersonNote(email: string, body: string): Promise<void>;
  /** The files exchanged with a person, every conversation, newest first. */
  personFiles(email: string): Promise<PersonFile[]>;
  /** Every file received or sent, newest first (All files). */
  /** Files from mail dated in `since..until` (seconds), newest first, up to 3,000. */
  allFiles(since: number, until: number): Promise<PersonFile[]>;
  /** Mail that may be a receipt, an invoice or an order since `since`, with its text (Paper trail). */
  paperCandidates(since: number): Promise<[MessageRow, string][]>;
  waitingCandidates(since: number): Promise<WaitingMail[]>;
  /** Reminds at `due` if nobody answers the conversation of this message by then; null takes the reminder off. */
  setFollowUp(id: number, due: number | null): Promise<void>;
  aheadCandidates(since: number): Promise<AheadMail[]>;
  /** Reads the calendar part from the server, for mail synced before Tern kept it. */
  readInvite(id: number): Promise<string | null>;
  openInvite(id: number): Promise<void>;
  inviteAnswers(): Promise<InviteAnswer[]>;
  setInviteAnswer(accountId: number, uid: string, answer: InviteAnswer["answer"] | null): Promise<void>;
  rules(): Promise<Rule[]>;
  tryRule(rule: Rule): Promise<RuleCatch>;
  /** Turns a rule on, and does the same to the mail in `ids` now: its id, and what undoes the second part. */
  addRule(rule: Rule, ids: number[]): Promise<[number, Applied]>;
  removeRule(id: number): Promise<void>;
  /** Saves text where the person picks; false when they cancel. */
  saveText(title: string, name: string, text: string): Promise<boolean>;
  /** The Google accounts whose calendars Tern reads. */
  calendarAccounts(): Promise<CalendarAccount[]>;
  /** What is on the ticked calendars and not over at `since`. */
  calendarEvents(since: number): Promise<CalendarEvent[]>;
  /** Signs in with Google in the browser, for calendars only, and reads them. `hint`: the address expected. */
  calendarConnect(hint?: string): Promise<CalendarAccount[]>;
  calendarForget(email: string): Promise<void>;
  /** Ticks or unticks a calendar; one just ticked is read before this returns. */
  calendarShow(email: string, id: string, shown: boolean): Promise<void>;
  /** Reads them again: at once (`now`), else only what is older than a minute. */
  calendarRead(now: boolean): Promise<void>;
  onCalendars(f: () => void): void;
  /** Whether a Todoist token is saved (nothing is asked of Todoist). */
  todoistConnected(): Promise<boolean>;
  /** Checks the token with Todoist and keeps it in the keyring; the projects it found. */
  todoistConnect(token: string): Promise<TodoistProject[]>;
  todoistProjects(): Promise<TodoistProject[]>;
  todoistForget(): Promise<void>;
  /** Queues a task from the conversation of message `id`, with the usual undo; the undo token. */
  queueTask(id: number, task: TaskInput): Promise<number[]>;
  tasksOf(id: number): Promise<TaskRow[]>;
  /** Ticks a task off (or opens it again), with the usual undo; the undo token. */
  taskDone(local: number, done: boolean): Promise<number[]>;
  /** On opening a conversation: asks Todoist where its tasks stand, then returns them. */
  checkTasks(id: number): Promise<TaskRow[]>;
  /** A task proposed by AI from the conversation (behind the summaries switch); nothing is created. */
  aiTask(id: number): Promise<TaskSuggestion>;
  /** The system file picker; paths chosen (none if cancelled). */
  pickFiles(): Promise<string[]>;
  /** Copies files into Tern's attachment folder, for a draft. */
  addAttachments(paths: string[]): Promise<OutgoingAttachment[]>;
  /** Opens a received attachment with the system's program for it (it comes from the server the first time). */
  openAttachment(id: number, index: number): Promise<void>;
  /** Asks where to save a received attachment and saves it there; false if the person cancelled. */
  saveAttachment(id: number, index: number): Promise<boolean>;
  /** Images the message's HTML shows from its own parts, by Content-ID, as data: URIs (fetched the first time). */
  inlineImages(id: number): Promise<Record<string, string>>;
  /** A sender's logo (data: URI) when cached; the first ask fetches it in the background and `onLogo` follows. */
  senderLogo(addr: string): Promise<string | null>;
  onLogo(f: () => void): void;
  /** An attachment's bytes for the viewer; the first time, the message is downloaded as for opening it. */
  attachmentBytes(id: number, index: number): Promise<ArrayBuffer>;
  /** A picture attachment as a data: URI for its card, if it is already on this computer; never downloads. */
  attachmentPreview(id: number, index: number): Promise<string | null>;
  /** Files dropped on the window, with where (CSS pixels); `hover` hears files being dragged over it (true) and
   * leaving (false). Returns the way to stop listening. */
  onFilesDropped(f: (paths: string[], at: { x: number; y: number } | null) => void, hover?: (over: boolean) => void): () => void;
  /** Keeps a pasted picture like an attached file, for the text (PNG, JPEG, GIF or WebP). */
  addImage(picture: Blob): Promise<OutgoingAttachment>;
  /** Saves a backup (src/backup.ts) where the person picks; false if they cancelled. With a passphrase the engine
   * adds the secrets ticked in `secrets` and seals the file. */
  exportSettings(contents: string, passphrase?: string | null, secrets?: SecretPicks | null): Promise<boolean>;
  /** A settings file the person picks: its text, or `locked` when it needs `unlockSettings`; null if they cancelled. */
  importSettings(): Promise<PickedSettings | null>;
  /** Opens the sealed file picked last and says what it holds; nothing is taken until `restoreSecrets`. */
  unlockSettings(passphrase: string): Promise<UnlockedSettings>;
  /** Takes the picked secrets from the file `unlockSettings` opened: new accounts, AI keys, the Todoist token. */
  restoreSecrets(parts: SecretParts): Promise<RestoredSecrets>;
  /** Forgets a sealed file picked or opened (Cancel). */
  forgetBackup(): Promise<void>;
  /** Sender choices, notes on people and style notes, for a backup. */
  backupData(): Promise<BackupData>;
  /** Adds a backup's sender choices, notes and style notes that aren't here. */
  restoreData(data: BackupData): Promise<RestoredData>;
  /** A picture being attached, as a data: URI for its card; null for other files. */
  outgoingPreview(path: string): Promise<string | null>;
  /** Runs `f` (and waits for it) before the window closes or Tern quits; returns the way to stop. */
  onCloseRequested(f: () => Promise<void>): () => void;
  /** Moves the senders of these messages to the inbox's Other split, or back to Important. */
  setSplit(ids: number[], other: boolean): Promise<void>;
  /** Who sent this message and where their mail goes. */
  senderOf(id: number): Promise<Sender | null>;
  /** Where mail from `addr` (an address, or `@domain`) goes; null forgets the choice. Mail already here stays put. */
  setSender(accountId: number, addr: string, choice: SenderState | null): Promise<void>;
  /** Every choice made about senders, newest first. */
  senderChoices(): Promise<SenderChoice[]>;
  /** How many people wait in New people (the screener). */
  newPeople(): Promise<number>;
  /** How many conversations are snoozed, and how many are on the Read later shelf. */
  putAway(): Promise<[number, number]>;
  /** Queues the one-click unsubscribe this message offers, with the usual undo. Null when it offers none. */
  unsubscribe(id: number): Promise<number[] | null>;
  /** Unread messages in [Important, Other]. */
  splitUnread(): Promise<[number, number]>;
  /** Snoozes these conversations until `due` (Unix seconds); they come back unread. */
  snooze(ids: number[], due: number): Promise<void>;
  unsnooze(ids: number[]): Promise<void>;
  /** Puts the conversations on the Read later shelf, or takes them off it. */
  readLater(ids: number[], on: boolean): Promise<void>;
  /** What a typed snooze time means ("tomorrow 9am", "3h", "mon"), in Unix seconds; null if unreadable or past. */
  parseWhen(text: string): Promise<number | null>;
  /** Saved snippets, the most used first. */
  snippets(): Promise<Snippet[]>;
  /** Adds (id 0) or changes a snippet; returns its id. Fails when the shortcut is taken or not one word. */
  saveSnippet(snippet: Snippet): Promise<number>;
  deleteSnippet(id: number): Promise<void>;
  /** Counts a use, so the most used come first. */
  snippetUsed(id: number): Promise<void>;
  /** Every account's signatures. */
  signatures(): Promise<Signature[]>;
  /** Adds (id 0) or changes a signature's name and text; returns its id. An account's first goes on all its mail. */
  saveSignature(signature: Signature): Promise<number>;
  /** The account's signature for new mail, or with `reply` for replies and forwards; null for none. */
  setSignatureDefault(accountId: number, reply: boolean, id: number | null): Promise<void>;
  deleteSignature(id: number): Promise<void>;
  /** Closing the window hides it while this says so: Tern keeps running in the tray. */
  keepRunningWhen(f: () => boolean): void;
  /** Saves what is being written, then quits Tern for good. */
  quit(): Promise<void>;
  /** The version of Tern downloaded and waiting for a restart, if any; `onUpdateReady` has it when it arrives. */
  updateReady(): Promise<string | null>;
  onUpdateReady(f: (version: string) => void): void;
  /** Saves what is being written, installs the waiting update and starts the new version. */
  restartToUpdate(): Promise<void>;
  /** Looks for an update now, on the channel just chosen. */
  lookForUpdate(): Promise<void>;
  /** The tray and the system: Compose from the tray menu, a `mailto:` link, a clicked notification, Quit. */
  onDesktop(handlers: {
    compose: () => void;
    mailto: (m: Mailto) => void;
    openMail: (m: NewMail) => void;
    /** A notification's Reply: open the conversation and reply to it. */
    reply: (m: NewMail) => void;
    /** A notification about scheduled sends that wait: show them. */
    waiting: () => void;
    /** A `.eml` file opened with Tern (idea 132). */
    eml: (path: string) => void;
  }): void;
  /** The conversation of message `id` in a window of its own (idea 123). */
  openWindow(id: number, title: string): Promise<void>;
  /** A conversation window's Reply, started in the main window. */
  replyInMain(id: number): Promise<void>;
  /** A `.eml` file read for the viewer; nothing is stored. */
  openEml(path: string): Promise<EmlView>;
  /** Puts a `.eml` file's message in the account's Imported folder, through the outbox. */
  importEml(path: string, account: number): Promise<{ token: number; folder: string; total: number }>;
  /** Pauses or resumes sync for every account (also in the tray); `onSyncState` reports "paused" per account. */
  setSyncPaused(on: boolean): Promise<void>;
  /** Every account looks for new mail now. */
  syncNow(): Promise<void>;
  /** The `mailto:` link Tern was started with, if any (once). */
  takeMailto(): Promise<Mailto | null>;
  autostart(): Promise<boolean>;
  setAutostart(on: boolean): Promise<void>;
  /** Whether `mailto:` links open in Tern. */
  defaultMailApp(): Promise<boolean>;
  makeDefaultMailApp(): Promise<void>;
  replyInit(id: number, kind: ReplyKind): Promise<ReplyInit>;
  problems(): Promise<OutboxProblem[]>;
  retryProblem(id: number): Promise<void>;
  /**
   * Drops the work and puts the mailbox back as it was before it, as undo would, with later work that waited on
   * it. Resolves to how many later changes went too, or null while one of them is being sent.
   */
  discardProblem(id: number): Promise<number | null>;
  waiting(): Promise<OutboxWaiting[]>;
  /** Takes waiting work back, as undo would; false if it was sent meanwhile or later work depends on it. */
  discardWaiting(id: number): Promise<boolean>;
  /** The system says the network is back: reconnect now instead of after the retry wait. */
  networkBack(): void;
  /** The store changed. `threads` names the conversations sync wrote (`accountId:threadId`), to patch those rows;
   * null means read the list again whole (a deletion, a big batch, or a change made from the window). */
  onChange(f: (threads: string[] | null) => void): void;
  /** Mutes (or unmutes) the conversations of these messages: later replies skip the inbox. */
  mute(ids: number[], mute: boolean): Promise<void>;
  /** Message `id` and what follows it become their own conversation (idea 110); local only. */
  splitConversation(id: number): Promise<ThreadUndo>;
  /** The conversations of these messages become the first one's. */
  joinConversations(ids: number[]): Promise<ThreadUndo>;
  undoThreadMoves(undo: ThreadUndo): Promise<void>;
  /** Every muted conversation, newest first, by its newest message. */
  mutedConversations(): Promise<MessageRow[]>;
  /** Minutes to read each of these messages; null while its text is not here. */
  readingMinutes(ids: number[]): Promise<[number, number | null][]>;
  muted(id: number): Promise<boolean>;
  /** Settings the person changed, by name; the UI holds the defaults. */
  settings(): Promise<Record<string, unknown>>;
  setSetting(key: string, value: unknown): Promise<void>;
  /** Each account's sync state as last reported; `onSyncState` has the changes after that. */
  syncStates(): Promise<Record<number, SyncReport>>;
  syncProgress(): Promise<SyncProgress[]>;
  /** The person opened this folder: check it on the server now. */
  checkFolder(id: number): Promise<void>;
  onSyncState(f: (accountId: number, report: SyncReport) => void): void;
  openUrl(url: string): void;
  /** The version, the log file, and the details a bug report needs (no addresses). */
  about(): Promise<About>;
  /** Opens the folder with the log file. */
  openLogs(): Promise<void>;
  /** The window's own frame (the title bar on Windows) in Tern's theme; null follows the system. */
  setWindowTheme(theme: "light" | "dark" | null): void;
  /** Draws the whole window larger or smaller; 1 is its own size. */
  setZoom(factor: number): void;
  /** The active Omarchy theme's colours (`name → #rrggbb`, and `mode`), or null without Omarchy. */
  omarchyTheme(): Promise<Record<string, string> | null>;
  /** Called with the new colours each time the Omarchy theme is switched. */
  onOmarchyTheme(f: (colors: Record<string, string>) => void): void;
  /** The window's own buttons, drawn in Tern's title bar: the system draws none. Close asks like the system's. */
  windowButton(button: "minimize" | "maximize" | "close"): void;
  /** Whether the window is maximized, now and after each change; returns the way to stop. */
  onMaximized(f: (maximized: boolean) => void): () => void;
  /** What came in since `since` (Unix seconds) and what needs the person. From the store only. */
  /** `letGo`: older mail up to then no longer waits ("Let them go"). */
  dayStart(since: number, letGo: number): Promise<DayStart>;
  /** The older conversations `dayStart` counts, newest first. */
  olderNeed(letGo: number): Promise<ThreadRow[]>;
  /** When each message from someone else arrived since `since`, wherever it is now (the tide report). */
  arrivals(since: number): Promise<number[]>;
  /** The senders who wrote most since `since`, most first (Settings → Who writes most). */
  senders(since: number): Promise<SenderVolume[]>;
  // AI, only on the person's ask; the engine refuses while it is off or not allowed (Settings → AI).
  aiHasKey(provider: AiProvider): Promise<boolean>;
  aiSetKey(provider: AiProvider, key: string): Promise<void>;
  aiForgetKey(provider: AiProvider): Promise<void>;
  /** The models to pick from as [id, name]: Anthropic's, or what the typed (else saved) key can use. */
  aiModels(provider: AiProvider, key: string | null): Promise<[string, string][]>;
  /** Checks the typed key (or the saved one) against the model; its name when it works. Costs nothing. */
  aiTest(provider: AiProvider, key: string | null, model: string): Promise<string>;
  /** The summary kept for the conversation as it is now; sends nothing. */
  aiCachedSummary(id: number): Promise<AiSummary | null>;
  /** The words come through `onText` as they are written. `fresh` asks again instead of using a kept one. */
  aiSummarize(id: number, fresh: boolean, onText: (text: string) => void): Promise<AiSummary>;
  /** Message `id` in the language `to`, kept once asked. */
  aiTranslate(id: number, to: string, onText: (text: string) => void): Promise<AiTranslation>;
  /** Three replies the person could send; kept like summaries unless `fresh`. */
  aiReplies(id: number, fresh: boolean, onText: (text: string) => void): Promise<AiSuggestion[]>;
  /** Answers a question about the conversation of message `id`, with the chat so far as [question, answer]. */
  aiAsk(id: number, question: string, earlier: [string, string][], onText: (text: string) => void): Promise<AiAnswer>;
  /** The tide's Summarise: what came in since `since`, from the accounts the AI may read. */
  aiOvernight(since: number, onText: (text: string) => void): Promise<AiOvernight>;
  /** Ask your mail: a question over all the mail the AI may read; `messages` are the ids its [n] count by. */
  aiAskMail(question: string, earlier: [string, string][], onText: (text: string) => void): Promise<AiAnswer>;
  /** Paper trail check: asks AI which candidates are real invoices/receipts/orders and verifies their amounts. */
  aiCheckPapers(candidates: AiPaperCandidate[]): Promise<AiPaperCheck>;
  aiWrite(input: AiWriteInput, onText: (text: string) => void): Promise<AiWritten>;
  aiClearCache(): Promise<number>;
  aiStats(): Promise<AiStats>;
  aiStyle(accountId: number): Promise<AiStyle | null>;
  /** Reads the account's latest sent mail and learns how the person writes. Only on their ask. */
  aiLearnStyle(accountId: number): Promise<AiLearned>;
  /** Saves the person's own edit of the note; an empty one removes it. */
  aiSetStyle(accountId: number, note: string): Promise<void>;
  marks(messageIds: number[]): Promise<Mark[]>;
  addMark(messageId: number, text: string, note: string): Promise<Mark>;
  setMarkNote(id: number, note: string): Promise<void>;
  deleteMark(id: number): Promise<void>;
}

// Everything that must be saved before the window goes (an open compose), and whether closing only hides it. One
// close listener for all of them: each Tauri listener would close the window by itself once its own part was done.
const flushers = new Set<() => Promise<void>>();
let keepRunning = () => false;
let closeInstalled = false;
const flush = () => Promise.all([...flushers].map((f) => f().catch(() => {})));
function installClose() {
  if (closeInstalled) return;
  closeInstalled = true;
  void import("@tauri-apps/api/window")
    .then(({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      return win.onCloseRequested(async (event) => {
        // A failed save must not keep the window open.
        await flush();
        if (keepRunning()) {
          event.preventDefault();
          await win.hide().catch(() => {});
        } else if (win.label === "main") {
          event.preventDefault();
          await invoke("quit").catch(() => {});
        }
      });
    })
    .catch(() => {});
}

const tauri: Api = {
  accounts: () => invoke("accounts"),
  setAccountName: (id, name) => invoke("set_account_name", { id, name }),
  setAccountLabel: (id, label) => invoke("set_account_label", { id, label }),
  setAccountAliases: (id, aliases) => invoke("set_account_aliases", { id, aliases }),
  folders: () => invoke("folders"),
  preset: (email) => invoke("preset", { email }),
  addAccount: (config, password) => invoke("add_account", { config, password }),
  googleAvailable: () => invoke("google_available"),
  googleSignIn: (name, hint) => invoke("google_sign_in", { name, hint: hint ?? null }),
  setPassword: (id, password) => invoke("set_password", { id, password }),
  removeAccount: (id) => invoke("remove_account", { id }),
  receivedCacheSize: () => invoke("received_cache_size"),
  messageSource: (id) => invoke("message_source", { id }),
  clearReceivedCache: () => invoke("clear_received_cache"),
  list: (target, before, limit) => invoke("list_messages", { target, before, limit }),
  listThreads: (target, before, limit) => invoke("list_threads", { target, before, limit }),
  threadsIn: (target, keys) => invoke("threads_in", { target, keys }),
  applyConversations: (ids, action, target) => invoke("apply_conversations", { ids, action, target }),
  markAllRead: (target) => invoke("mark_all_read", { target }),
  labelConversations: (ids, label, add) => invoke("label_conversations", { ids, label, add }),
  thread: (id) => invoke("thread", { id }),
  search: (query, before, limit) => invoke("search", { query, before, limit }),
  conversationsOf: (ids) => invoke("conversations_of", { ids }),
  searchCount: (query) => invoke("search_count", { query }),
  searchBest: (query) => invoke("search_best", { query }),
  messageRows: (ids) => invoke("message_rows", { ids }),
  searchServer: (query) => invoke("search_server", { query }),
  saveEml: (id) => invoke("save_eml", { id }),
  exportMbox: (folder, query, name) => invoke("export_mbox", { folder, query, name }),
  importMbox: (account) => invoke("import_mbox", { account }),
  exportStop: () => invoke("export_stop"),
  onExportProgress: (f) => {
    let stop: (() => void) | null = null;
    let stopped = false;
    void listen<{ done: number; total: number }>("export-progress", (e) => f(e.payload)).then((u) => (stopped ? u() : (stop = u)));
    return () => ((stopped = true), stop?.());
  },
  apply: (ids, action) => invoke("apply", { ids, action }),
  problems: () => invoke("problems"),
  retryProblem: (id) => invoke("retry_problem", { id }),
  discardProblem: (id) => invoke("discard_problem", { id }),
  waiting: () => invoke("waiting"),
  discardWaiting: (id) => invoke("discard_waiting", { id }),
  networkBack: () => void invoke("network_back"),
  undo: (token) => invoke("undo", { token }),
  send: (accountId, draft, delay, draftId, options) =>
    invoke("send", { accountId, draft, delay, draftId, at: options?.at ?? null, followUp: options?.followUp ?? null }),
  sendNow: (id) => invoke("send_now", { id }),
  saveDraft: (id, accountId, draft, uploadNow) => invoke("save_draft", { id, accountId, draft, uploadNow }),
  draft: (id) => invoke("draft", { id }),
  draftForMessage: (id) => invoke("draft_for_message", { id }),
  discardDraft: (id) => invoke("discard_draft", { id }),
  undoDiscard: (id) => invoke("undo_discard", { id }),
  problemToDraft: (id) => invoke("problem_to_draft", { id }),
  // The picker and the save dialog open from Rust: the engine only takes paths the system handed over.
  pickFiles: () => invoke("pick_files"),
  addAttachments: (paths) => invoke("add_attachments", { paths }),
  openAttachment: (id, index) => invoke("open_attachment", { id, index }),
  inlineImages: (id) => invoke("inline_images", { id }),
  senderLogo: (addr) => invoke("sender_logo", { addr }),
  onLogo: (f) => void listen("logo", f),
  attachmentPreview: (id, index) => invoke("attachment_preview", { id, index }),
  outgoingPreview: (path) => invoke("outgoing_preview", { path }),
  addImage: async (picture) =>
    invoke("add_image", new Uint8Array(await picture.arrayBuffer()), { headers: { "x-mime": picture.type } }),
  exportSettings: (contents, passphrase = null, secrets = null) => invoke("export_settings", { contents, passphrase, secrets }),
  importSettings: () => invoke("import_settings"),
  unlockSettings: (passphrase) => invoke("unlock_settings", { passphrase }),
  restoreSecrets: (parts) => invoke("restore_secrets", { parts }),
  forgetBackup: () => invoke("forget_backup"),
  backupData: () => invoke("backup_data"),
  restoreData: (data) => invoke("restore_data", { data }),
  attachmentBytes: (id, index) => invoke("attachment_bytes", { id, index }),
  saveAttachment: (id, index) => invoke("save_attachment", { id, index }),
  contacts: (query) => invoke("contacts", { query }),
  contactCard: (email) => invoke("contact_card", { email }),
  person: (accountId, email) => invoke("person", { accountId, email }),
  setPersonNote: (email, body) => invoke("set_person_note", { email, body }),
  personFiles: (email) => invoke("person_files", { email }),
  allFiles: (since, until) => invoke("all_files", { since, until }),
  paperCandidates: (since) => invoke("paper_candidates", { since }),
  waitingCandidates: (since) => invoke("waiting_candidates", { since }),
  setFollowUp: (id, due) => invoke("set_follow_up", { id, due }),
  aheadCandidates: (since) => invoke("ahead_candidates", { since }),
  readInvite: (id) => invoke("read_invite", { id }),
  openInvite: (id) => invoke("open_invite", { id }),
  inviteAnswers: () => invoke("invite_answers"),
  setInviteAnswer: (accountId, uid, answer) => invoke("set_invite_answer", { accountId, uid, answer }),
  rules: () => invoke("rules"),
  tryRule: (rule) => invoke("try_rule", { rule }),
  addRule: (rule, ids) => invoke("add_rule", { rule, ids }),
  removeRule: (id) => invoke("remove_rule", { id }),
  saveText: (title, name, text) => invoke("save_text", { title, name, text }),
  calendarAccounts: () => invoke("calendar_accounts"),
  calendarEvents: (since) => invoke("calendar_events", { since }),
  calendarConnect: (hint) => invoke("calendar_connect", { hint: hint ?? null }),
  calendarForget: (email) => invoke("calendar_forget", { email }),
  calendarShow: (email, id, shown) => invoke("calendar_show", { email, id, shown }),
  calendarRead: (now) => invoke("calendar_read", { now }),
  onCalendars: (f) => void listen("calendars-changed", f),
  todoistConnected: () => invoke("todoist_connected"),
  todoistConnect: (token) => invoke("todoist_connect", { token }),
  todoistProjects: () => invoke("todoist_projects"),
  todoistForget: () => invoke("todoist_forget"),
  queueTask: (id, task) => invoke("queue_task", { id, task }),
  tasksOf: (id) => invoke("tasks_of", { id }),
  taskDone: (local, done) => invoke("task_done", { local, done }),
  checkTasks: (id) => invoke("check_tasks", { id }),
  aiTask: (id) => invoke("ai_task", { id }),
  onFilesDropped: (f, hover) => {
    const stops: (() => void)[] = [];
    let stopped = false;
    const keep = (unlisten: () => void) => (stopped ? unlisten() : stops.push(unlisten));
    // The drop itself comes from Rust, which offers those paths for attaching first; the webview's own event
    // only shows and hides the drop zone.
    void listen<{ paths: string[]; x: number; y: number }>("files-dropped", (e) =>
      f(e.payload.paths, { x: e.payload.x / devicePixelRatio, y: e.payload.y / devicePixelRatio }),
    ).then(keep);
    void import("@tauri-apps/api/webview").then(({ getCurrentWebview }) =>
      getCurrentWebview()
        .onDragDropEvent((e) => {
          if (e.payload.type === "enter") hover?.(true);
          else if (e.payload.type === "leave" || e.payload.type === "drop") hover?.(false);
        })
        .then(keep),
    );
    return () => ((stopped = true), stops.forEach((s) => s()));
  },
  onCloseRequested: (f) => {
    flushers.add(f);
    installClose();
    return () => void flushers.delete(f);
  },
  keepRunningWhen: (f) => {
    keepRunning = f;
    installClose();
  },
  quit: async () => {
    await flush();
    await invoke("quit");
  },
  updateReady: () => invoke("update_ready"),
  onUpdateReady: (f) => void listen<string>("update-ready", (e) => f(e.payload)),
  restartToUpdate: async () => {
    await flush();
    await invoke("restart_to_update");
  },
  lookForUpdate: () => invoke("look_for_update"),
  onDesktop: (h) => {
    void listen("compose", () => h.compose());
    void listen<Mailto>("mailto", (e) => h.mailto(e.payload));
    void listen<NewMail>("open-mail", (e) => h.openMail(e.payload));
    void listen<NewMail>("reply-mail", (e) => h.reply(e.payload));
    void listen("show-waiting", () => h.waiting());
    void listen<string>("open-eml", (e) => h.eml(e.payload));
    void listen("quit", () => void tauri.quit());
  },
  takeMailto: () => invoke("take_mailto"),
  openEml: (path) => invoke("open_eml", { path }),
  openWindow: (id, title) => invoke("open_window", { id, title }),
  replyInMain: (id) => invoke("reply_in_main", { id }),
  importEml: (path, account) => invoke("import_eml", { path, account }),
  setSyncPaused: (on) => invoke("set_sync_paused", { on }),
  syncNow: () => invoke("sync_now"),
  setSplit: (ids, other) => invoke("set_split", { ids, other }),
  senderOf: (id) => invoke("sender_of", { id }),
  setSender: (accountId, addr, choice) => invoke("set_sender", { accountId, addr, choice }),
  senderChoices: () => invoke("sender_choices"),
  newPeople: () => invoke("new_people"),
  putAway: () => invoke("put_away"),
  unsubscribe: (id) => invoke("unsubscribe", { id }),
  splitUnread: () => invoke("split_unread"),
  snooze: (ids, due) => invoke("snooze", { ids, due }),
  unsnooze: (ids) => invoke("unsnooze", { ids }),
  readLater: (ids, on) => invoke("read_later", { ids, on }),
  parseWhen: (text) => invoke("parse_when", { text, offset: -new Date().getTimezoneOffset() }),
  snippets: () => invoke("snippets"),
  saveSnippet: (snippet) => invoke("save_snippet", { snippet }),
  deleteSnippet: (id) => invoke("delete_snippet", { id }),
  snippetUsed: (id) => invoke("snippet_used", { id }),
  signatures: () => invoke<Signature[]>("signatures").then((list) => list.map(codeAsHtml)),
  saveSignature: (signature) => invoke("save_signature", { signature }),
  setSignatureDefault: (accountId, reply, id) => invoke("set_signature_default", { accountId, reply, id }),
  deleteSignature: (id) => invoke("delete_signature", { id }),
  autostart: () => invoke("autostart"),
  setAutostart: (on) => invoke("set_autostart", { on }),
  defaultMailApp: () => invoke("default_mail_app"),
  makeDefaultMailApp: () => invoke("make_default_mail_app"),
  replyInit: (id, kind) => invoke("reply_init", { id, kind }),
  onChange: (f) => void listen<{ threads: string[] | null } | null>("mail-changed", (e) => f(e.payload?.threads ?? null)),
  syncStates: () => invoke("sync_states"),
  syncProgress: () => invoke("sync_progress"),
  mute: (ids, mute) => invoke("mute", { ids, mute }),
  splitConversation: (id) => invoke("split_conversation", { id }),
  joinConversations: (ids) => invoke("join_conversations", { ids }),
  undoThreadMoves: (undo) => invoke("undo_thread_moves", { undo }),
  mutedConversations: () => invoke("muted_conversations"),
  readingMinutes: (ids) => invoke("reading_minutes", { ids }),
  muted: (id) => invoke("muted", { id }),
  settings: () => invoke("settings"),
  setSetting: (key, value) => invoke("set_setting", { key, value }),
  checkFolder: (id) => invoke("check_folder", { id }),
  onSyncState: (f) =>
    void listen<{ accountId: number } & SyncReport>("sync-state", (e) => f(e.payload.accountId, e.payload)),
  openUrl: (url) => void import("@tauri-apps/plugin-opener").then((m) => m.openUrl(url)),
  about: () => invoke("about"),
  openLogs: () => invoke("open_logs"),
  setWindowTheme: (theme) =>
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().setTheme(theme).catch(() => {})),
  setZoom: (factor) =>
    void import("@tauri-apps/api/webview").then(({ getCurrentWebview }) => getCurrentWebview().setZoom(factor).catch(() => {})),
  omarchyTheme: () => invoke("omarchy_theme"),
  onOmarchyTheme: (f) => void listen<Record<string, string>>("omarchy-theme", (e) => f(e.payload)),
  windowButton: (button) =>
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
      const w = getCurrentWindow();
      return (button === "minimize" ? w.minimize() : button === "maximize" ? w.toggleMaximize() : w.close()).catch(() => {});
    }),
  onMaximized: (f) => {
    let stop: (() => void) | undefined;
    let stopped = false;
    void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
      const w = getCurrentWindow();
      const read = () => void w.isMaximized().then(f, () => {});
      read();
      const unlisten = await w.onResized(read);
      if (stopped) unlisten();
      else stop = unlisten;
    });
    return () => ((stopped = true), stop?.());
  },
  dayStart: (since, letGo) => invoke("day_start", { since, letGo }),
  olderNeed: (letGo) => invoke("older_need", { letGo }),
  arrivals: (since) => invoke("arrivals", { since }),
  senders: (since) => invoke("senders", { since }),
  aiHasKey: (provider) => invoke("ai_has_key", { provider }),
  aiSetKey: (provider, key) => invoke("ai_set_key", { provider, key }),
  aiForgetKey: (provider) => invoke("ai_forget_key", { provider }),
  aiModels: (provider, key) => invoke("ai_models", { provider, key }),
  aiTest: (provider, key, model) => invoke("ai_test", { provider, key, model }),
  aiCachedSummary: (id) => invoke("ai_cached_summary", { id }),
  aiSummarize: (id, fresh, onText) => invoke("ai_summarize", { id, fresh, onText: channel(onText) }),
  aiTranslate: (id, to, onText) => invoke("ai_translate", { id, to, onText: channel(onText) }),
  aiReplies: (id, fresh, onText) => invoke("ai_replies", { id, fresh, onText: channel(onText) }),
  aiAsk: (id, question, earlier, onText) => invoke("ai_ask", { id, question, earlier, onText: channel(onText) }),
  aiOvernight: (since, onText) => invoke("ai_overnight", { since, onText: channel(onText) }),
  aiAskMail: (question, earlier, onText) => invoke("ai_ask_mail", { question, earlier, onText: channel(onText) }),
  aiCheckPapers: (candidates) => invoke("ai_check_papers", { candidates }),
  aiWrite: (input, onText) => invoke("ai_write", { input, onText: channel(onText) }),
  aiClearCache: () => invoke("ai_clear_cache"),
  aiStats: () => invoke("ai_stats"),
  aiStyle: (accountId) => invoke("ai_style", { accountId }),
  aiLearnStyle: (accountId) => invoke("ai_learn_style", { accountId }),
  aiSetStyle: (accountId, note) => invoke("ai_set_style", { accountId, note }),
  marks: (messageIds) => invoke("marks", { messageIds }),
  addMark: (messageId, text, note) => invoke("add_mark", { messageId, text, note }),
  setMarkNote: (id, note) => invoke("set_mark_note", { id, note }),
  deleteMark: (id) => invoke("delete_mark", { id }),
};

/** A channel the engine streams text through. */
function channel(onText: (text: string) => void): Channel<string> {
  const ch = new Channel<string>();
  ch.onmessage = onText;
  return ch;
}

// MARK: A fake mailbox for the browser

/** A sender-designed newsletter for the fake mailbox: layout tables, its own colours, a wide picture. */
function newsletter(subject: string): string {
  return `<table width="100%" bgcolor="#eeeae2" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 0">
<table width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;font-family:Georgia,serif;color:#222">
<tr><td style="background:#0f4c3a;color:#f4efe2;padding:22px 28px"><div style="font:bold 12px Arial;letter-spacing:2px">THE FIELD NOTES</div>
<h1 style="font-size:24px;margin:10px 0 0">${subject}</h1></td></tr>
<tr><td><img width="600" alt="Mountains" src="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="160"><defs><linearGradient id="g" x2="1"><stop offset="0" stop-color="#d7b58a"/><stop offset=".6" stop-color="#a8c3a0"/><stop offset="1" stop-color="#6f9c8a"/></linearGradient></defs><rect width="600" height="160" fill="url(#g)"/></svg>')}"></td></tr>
<tr><td style="padding:20px 28px;font-size:16px;line-height:1.6"><p>This week we walked the old railway line from Mostar toward Konjic, now a gravel trail along the Neretva.</p>
<p>Below: three day trips, where to sleep, and what the <b>October weather</b> really does up there.</p>
<p><a href="https://example.com/guide" style="display:inline-block;background:#0f4c3a;color:#ffffff;padding:10px 18px;text-decoration:none;font-family:Arial">Read the full guide</a></p>
<h2 style="font-size:19px">Three day trips</h2><p>Start at Jablanica and follow the river south; the <a href="https://example.com/trips/jablanica">Jablanica loop</a> takes four hours. Maps are at <a href="https://clicks.mailer.example/r/91">fieldnotes.example/maps</a>.</p>
<h2 style="font-size:19px">Where to sleep</h2><p>Two guesthouses stay open in autumn. <a href="https://example.com/stay">Our list, with prices</a>.</p>
<h2 style="font-size:19px">The weather</h2><p>Mornings are cold, afternoons warm. The <a href="https://example.com/weather">week ahead</a> looks dry.</p></td></tr>
<tr><td style="background:#f2efe7;color:#777777;font:12px Arial;padding:14px 28px">You get this because you signed up at fieldnotes.example. <a href="https://example.com/u" style="color:#777777">Unsubscribe</a></td></tr>
</table></td></tr></table>`;
}

function fake(): Api {
  const words = "invoice meeting lunch release budget travel report design review contract launch offer update".split(" ");
  const names = ["Ada Lovelace", "Alan Turing", "Grace Hopper", "Linus Torvalds", "Margaret Hamilton", "GitHub", "Stripe"];
  const now = Math.floor(Date.now() / 1000);
  const account: Account = {
    id: 1,
    email: "you@example.com",
    displayName: "You",
    username: "you@example.com",
    imapHost: "imap.example.com",
    imapPort: 993,
    imapSecurity: "tls",
    smtpHost: "smtp.example.com",
    smtpPort: 465,
    smtpSecurity: "tls",
    aliases: location.hash === "#alias" ? [{ email: "hello@your-domain.example", name: "" }] : [],
  };
  const plain = { accountId: null, subject: null, cc: [], used: 0, lastUsed: null };
  let snippets: Snippet[] = [
    { ...plain, id: 1, shortcut: "thanks", name: "Thanks", body: "Thanks {first_name}!\n\n{cursor}" },
    { ...plain, id: 2, shortcut: "call", name: "Call me", body: "Hi {first_name},\n\nCould we talk about {subject} on a call this week?{cursor}" },
  ];
  let signatures: Signature[] = [
    { id: 1, accountId: 1, name: "Full", body: "Ada Lovelace\nAnalytical Engines Ltd", html: null, forNew: true, forReply: false },
    { id: 2, accountId: 1, name: "Short", body: "Ada", html: null, forNew: false, forReply: true },
    // Written as code in "Write it here": it shows as an HTML signature (codeAsHtml), to switch to and from.
    {
      id: 3,
      accountId: 1,
      name: "Card",
      body: '<table style="font-family:Arial;font-size:12px;color:#444"><tr><td style="padding-right:12px;border-right:2px solid #c8102e"><b style="font-size:14px;color:#111">Ada Lovelace</b><br>Analytical Engines Ltd</td><td style="padding-left:12px">ada@example.com<br>+44 20 7946 0000</td></tr></table>',
      html: null,
      forNew: false,
      forReply: false,
    },
  ].map(codeAsHtml);
  const folders: Folder[] = [
    { id: 1, accountId: 1, name: "INBOX", role: "inbox", unread: 0 },
    { id: 2, accountId: 1, name: "Archive", role: "archive", unread: 0 },
    { id: 3, accountId: 1, name: "Sent", role: "sent", unread: 0 },
    { id: 4, accountId: 1, name: "Trash", role: "trash", unread: 0 },
    { id: 5, accountId: 1, name: "Junk", role: "junk", unread: 0 },
    { id: 6, accountId: 1, name: "Receipts", role: "other", unread: 0 },
    // Gmail-style labels: a third of the conversations are Work, a quarter Invoices.
    { id: 7, accountId: 1, name: "Work", role: "label", unread: 0 },
    { id: 8, accountId: 1, name: "Invoices", role: "label", unread: 0 },
    // Nested by name, for the sidebar's tree.
    { id: 10, accountId: 1, name: "Projects/Alpha", role: "label", unread: 2 },
    { id: 11, accountId: 1, name: "Projects/Beta", role: "label", unread: 1 },
    { id: 12, accountId: 1, name: "Clients/Acme", role: "other", unread: 0 },
    { id: 13, accountId: 1, name: "Clients/Globex", role: "other", unread: 0 },
    ...(location.hash === "#two" ? [{ id: 9, accountId: 2, name: "INBOX", role: "inbox", unread: 0 }] : []),
  ];
  const mutedThreads = new Set<string>();
  const drafts = new Map<number, DraftRecord>();
  let nextDraft = 1;
  // Open the page with #big for a mailbox the size the performance targets are set for (about 10,000 conversations).
  const size = location.hash === "#big" ? 25_000 : 5000;
  // A day this many days from now, as mail writes it.
  const dayIn = (days: number) => new Date((now + days * 86_400) * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  const weekdayIn = (days: number) => new Date((now + days * 86_400) * 1000).toLocaleDateString("en-GB", { weekday: "long" });
  const SPECIAL: Record<number, { from: string; subject: string; body: string }> = {
    8: { from: "Example Accounts", subject: "Your sign-in code", body: "Hi,\n\nYour verification code is 482913. It expires in 10 minutes.\n\nIf this wasn't you, ignore this mail." },
    3: { from: "Corner Coffee", subject: "Your receipt from Corner Coffee", body: "Thanks for your order!\n\nOrder number: CC-88231\nFlat white x2  €7.80\nCroissant  €3.20\nTotal: €11.00\n\nPaid with card ending 4242." },
    13: { from: "Rail Example", subject: "Your tickets: Sarajevo to Mostar", body: `Booking confirmation\n\nBooking reference: RX4K9Q\nTotal paid: 24,00 KM\nTravel date: ${dayIn(15)} at 16:46\n\nShow this mail at the station.` },
    18: { from: "Cloud Host", subject: "Invoice INV-2026-1142 for November", body: `Hello,\n\nYour invoice INV-2026-1142 is ready.\nAmount due: $19.00\nDue date: ${dayIn(2)}\n\nThank you for your business.` },
    23: { from: "Bookshop", subject: "Order shipped: The Arctic Tern", body: "Good news, your order 55-10293 has shipped.\nOrder total: €18.50\nTracking number: 1Z999AA10123456784" },
    9: { from: "Grace Hopper", subject: "Design review: can you come?", body: "Hi all,\n\nDoes 14:00 still work for everyone? I have the room until four, so we can run over if we must.\n\nGrace" },
    28: { from: "Margaret Hamilton", subject: "Lunch by the river", body: `Hi,\n\nIt has been too long. Lunch on ${weekdayIn(2)} at 12:30? I know a place by the river.\n\nMargaret` },
    33: { from: "Alan Turing", subject: "Numbers for the board", body: `Hello,\n\nThe first draft is attached. I'll send the final sheet by ${weekdayIn(5)}.\n\nAlan` },
    38: { from: "Cloud Host", subject: "Your subscription renewal", body: `Hello,\n\nYour Cloud Host plan renews on ${dayIn(23)}.\nTotal: $19.00\n\nNothing to do on your side.` },
  };
  // Companies write from a role at their own domain, as they do; people from a name.
  const COMPANIES = new Set(["Example Accounts", "Corner Coffee", "Rail Example", "Cloud Host", "Bookshop"]);
  const addrOf = (name: string) => {
    const dashed = name.toLowerCase().replace(/\s/g, COMPANIES.has(name) ? "-" : ".");
    return COMPANIES.has(name) ? `hello@${dashed}.example` : `${dashed}@example.com`;
  };
  let messages: ThreadMessage[] = Array.from({ length: size }, (_, i) => {
    // A sign-in code (idea 114) and a few receipts (idea 115) among the rest, each a conversation of its own.
    const special = SPECIAL[i];
    const name = special?.from ?? names[i % names.length];
    const subject = special?.subject ?? `${words[i % words.length]} ${words[(i * 7) % words.length]} #${size - i}`;
    // Replies quote what they answer, as mail does, so folding can be worked on.
    const quote = i % 5 > 0 && i % 5 < 3 ? `\n\nOn Mon, ${names[(i + 1) % names.length]} wrote:\n> Earlier message about ${subject}.\n> ${words.join(" ")}.` : "";
    // The newest conversation names a day, a place, an ask and a code, for the column beside it (ui.md §4.2a).
    const day = new Date((now + 10 * 86_400) * 1000).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
    const body = special
      ? special.body
      : i === 0
        ? `Hi,\n\nThe offsite is set for ${day}, 10:00 to 16:00, at Studio 4, Keizersgracht 120, Amsterdam. Lunch is on us.\n\nThe plan for the day is in the offsite doc: https://docs.example.com/offsite\n\nCan you bring the Q3 deck and walk us through it in 20 minutes?\n\nTrain tickets are booked; the booking code is QX7-44K.\n\nSee you there,\n${name.split(" ")[0]}`
        : `Hi,\n\nThis is about the ${subject}. ${words.join(" ")}.\n\nThanks,\n${name.split(" ")[0]}\n-- \n${name}, Example Corp${quote}`;
    // #two: a second account (Work) holds every third run of five, to see account colours and switching.
    const work = location.hash === "#two" && Math.floor(i / 5) % 3 === 1;
    return {
      id: i + 1,
      accountId: work ? 2 : 1,
      // #empty: everything archived, to see Inbox Zero.
      folderId: work ? 9 : i % 9 === 0 || location.hash === "#empty" ? 2 : 1,
      // Every fifth message starts a conversation that the next two answer; #long makes them nine long, to see the
      // older lines tucked away and the line for coming back.
      threadId: location.hash === "#long" ? `t${i - (i % 10)}` : i % 5 < 3 ? `t${i - (i % 5)}` : `t${i}`,
      subject,
      fromName: name,
      fromAddr: addrOf(name),
      date: i === 8 ? now - 240 : now - i * 1700,
      snippet: body.replace(/\s+/g, " ").slice(special ? 0 : 4, 150),
      seen: i % 4 !== 0,
      flagged: i % 23 === 0,
      hasAttachments: i % 11 === 0,
      messageId: `${i}@example.com`,
      toAddrs: account.aliases?.length && i % 3 === 0 ? account.aliases[0].email : account.email,
      bodyText: body,
      bodyHtml:
        i % 7 === 1
          ? newsletter(subject)
          : i % 3 === 0
          ? `<div style="font-family:sans-serif"><h2>${subject}</h2><p>${body.split("\n-- ")[0].replace(/\n/g, "<br>")}</p>` +
            (quote ? `<div class="gmail_quote">On Mon, someone wrote:<blockquote>Earlier message about ${subject}.</blockquote></div>` : "") +
            `</div>`
          : null,
      bodyLoaded: true,
      draftId: null,
      listUnsubscribe: i % 7 === 1 ? "<mailto:leave@fieldnotes.example?subject=unsubscribe>, <https://example.com/u>" : null,
      oneClick: i % 14 === 1,
      attachments:
        i % 11 === 0
          ? [
              { name: `${words[i % words.length]}-notes.pdf`, mime: "application/pdf", size: 48_213 + i },
              { name: `${words[(i + 1) % words.length]}-figures.xlsx`, mime: "application/vnd.ms-excel", size: 21_400 },
              { name: "photo.jpg", mime: "image/jpeg", size: 1_204_000 },
              { name: "orders.csv", mime: "text/csv", size: 812 },
            ]
          : [],
    };
  });
  // Questions the person asked and nobody answered, for the Waiting screen.
  const ASKED: [string, string, string, number][] = [
    ["margaret.hamilton", "Contract renewal, second draft", "Hi Margaret,\n\nThe second draft is attached. Can you confirm clause 7 before I send it to the client?\n\nThanks", 12],
    ["linus.torvalds", "Keys to the new office", "Hi Linus,\n\nI have two sets. Who has the third set?", 9],
    ["alan.turing", "Numbers for the board", "Alan, thanks for these. Are these before or after tax?", 4],
    ["grace.hopper", "Design review", "Hi Grace,\n\nShall I book Studio 4 for the afternoon?", 3],
    ["ada.lovelace", "Slike s radionice", "Zdravo Ada,\n\nMogu li iskoristiti treću sliku na našoj stranici?\n\nHvala", 2],
    ["Cloud Host", "Moving the server to Frankfurt", "Hello,\n\nWhat is the earliest date you can do?", 6],
  ];
  const rules: Rule[] = [
    { id: 1, accountId: 1, from: "hello@corner-coffee.example", subject: "receipt", to: "", attachment: false, place: { folder: "Receipts" }, read: true, star: false, created: now - 86_400 },
  ];
  const fits = (r: Rule, m: ThreadMessage) =>
    m.accountId === r.accountId &&
    (!r.from || (r.from.startsWith("@") ? m.fromAddr.toLowerCase().endsWith(r.from) : m.fromAddr.toLowerCase() === r.from)) &&
    r.subject.toLowerCase().split(/\s+/).every((w) => m.subject.toLowerCase().includes(w)) &&
    (!r.to || m.toAddrs.toLowerCase().includes(r.to.toLowerCase())) &&
    (!r.attachment || m.hasAttachments);
  // An invitation for the day the train leaves, so the two show together.
  const answers = new Map<string, InviteAnswer["answer"]>();
  const stamp = (days: number, hour: number) => {
    const d = new Date((now + days * 86_400) * 1000);
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}T${String(hour).padStart(2, "0")}0000`;
  };
  const invitation = [
    "BEGIN:VCALENDAR", "METHOD:REQUEST", "BEGIN:VEVENT", "UID:review-1@example.com", `DTSTART:${stamp(15, 14)}`, `DTEND:${stamp(15, 15)}`,
    "SUMMARY:Design review", "LOCATION:Studio 4\\, Keizersgracht 120", "ORGANIZER;CN=Grace Hopper:mailto:grace.hopper@example.com",
    "ATTENDEE;CN=Alan Turing;PARTSTAT=ACCEPTED:mailto:alan.turing@example.com", "ATTENDEE;CN=Ada Lovelace;PARTSTAT=TENTATIVE:mailto:ada.lovelace@example.com",
    "ATTENDEE;CN=Margaret Hamilton;PARTSTAT=NEEDS-ACTION:mailto:margaret.hamilton@example.com", `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${account.email}`,
    "END:VEVENT", "END:VCALENDAR",
  ].join("\r\n");
  for (const m of messages) if (m.subject === "Design review: can you come?") m.invite = invitation;
  const followUps = new Map<number, number>([[size + 6, now + 2 * 86_400]]);
  messages.push(
    ...ASKED.map(([to, subject, text, days], i): ThreadMessage => ({
      ...messages[4],
      id: size + 1 + i,
      accountId: 1,
      folderId: 3,
      threadId: `t${(size + i) * 7}`,
      subject,
      fromName: account.displayName,
      fromAddr: account.email,
      toAddrs: COMPANIES.has(to) ? addrOf(to) : `${to}@example.com`,
      date: now - days * 86_400,
      snippet: text.replace(/\s+/g, " "),
      bodyText: text,
      bodyHtml: null,
      messageId: `asked-${i}@example.com`,
      seen: true,
      flagged: false,
      hasAttachments: false,
      attachments: [],
      listUnsubscribe: null,
    })),
  );
  const listeners: (() => void)[] = [];
  const personNotes = new Map<string, string>();
  const exportListeners: ((p: { done: number; total: number }) => void)[] = [];
  let exportStopped = false;
  // #calendar: start with a Google account's calendars, to see their events beside the mail's days.
  const GOOGLE: CalendarAccount = {
    email: account.email,
    readAt: now - 180,
    problem: null,
    signInAgain: false,
    calendars: [
      { id: account.email, name: "Work", colour: "#3f51b5", shown: true },
      { id: "family", name: "Family", colour: "#0b8043", shown: true },
      { id: "climbing", name: "Climbing club", colour: "#d50000", shown: false },
      { id: "holidays", name: "Holidays in Bosnia & Herzegovina", colour: "#f09300", shown: false },
    ],
  };
  let calendarAccounts: CalendarAccount[] = location.hash === "#calendar" ? [GOOGLE] : [];
  const calendarListeners: (() => void)[] = [];
  const calendarsChanged = () => calendarListeners.forEach((f) => f());
  /** What is on them: days from now, hours, and what. Null hours are the whole day, `long` how many. */
  const onCalendars = (): CalendarEvent[] => {
    const of = (calendar: string, day: number, hours: [number, number] | null, title: string, more: Partial<CalendarEvent> & { long?: number } = {}): CalendarEvent => {
      const { long = 1, ...rest } = more;
      const d = new Date();
      const at = (h: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + day, Math.floor(h), (h % 1) * 60).getTime() / 1000;
      const midnight = (n: number) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() + n) / 1000;
      const c = GOOGLE.calendars.find((x) => x.id === calendar)!;
      const id = `${title}-${day}`;
      return {
        id, uid: `${id}@google.com`, start: hours ? at(hours[0]) : midnight(day), end: hours ? at(hours[1]) : midnight(day + long), allDay: !hours, title, place: "",
        link: "https://calendar.google.com/calendar/", answer: null, free: false, account: GOOGLE.email, calendar, calendarName: c.name, colour: c.colour, ...rest,
      };
    };
    const work = GOOGLE.calendars[0].id;
    const weekday = (n: number) => ![0, 6].includes(new Date(Date.now() + n * 86_400_000).getDay());
    return [
      ...Array.from({ length: 90 }, (_, n) => n).filter(weekday).map((n) => of(work, n, [9.5, 9.75], "Standup", { uid: "standup@google.com", place: "https://meet.google.com/abc-defg-hij" })),
      of(work, 1, [14, 15], "One to one with Grace", { place: "Room 4" }),
      of("family", 1, [18, 19.5], "Parents' evening", { place: "Primary school" }),
      of("family", 3, null, "Ski trip", { long: 4, free: true }),
      of(work, 15, [13.5, 14.5], "Budget round", { answer: "maybe" }),
      of(work, 15, [14, 15], "Design review", { uid: "review-1@example.com" }),
      of("climbing", 2, [19, 21], "Bouldering"),
      of("holidays", 7, null, "Holiday"),
    ].filter((e) => calendarAccounts.some((a) => a.calendars.some((c) => c.id === e.calendar && c.shown)));
  };
  // #todoist: start connected, to see the Tasks section and the task box.
  let todoistToken = location.hash === "#todoist" ? "fake" : "";
  const TODOIST_PROJECTS: TodoistProject[] = [
    { id: "1", name: "Inbox", inbox: true },
    { id: "2", name: "Work", inbox: false },
    { id: "3", name: "Home", inbox: false },
  ];
  const fakeTasks: (TaskRow & { thread: string })[] = [];
  let nextTask = 1;
  const stateListeners: ((accountId: number, report: SyncReport) => void)[] = [];
  let waiting: OutboxWaiting[] =
    location.hash === "#offline"
      ? [
          { id: 3, accountId: 1, what: "Move 2 messages to Archive", notBefore: now - 60, attempts: 0, lastError: "", sending: false, canDiscard: false, scheduled: false, held: false },
          { id: 4, accountId: 1, what: "Star 2 messages", notBefore: now - 50, attempts: 0, lastError: "", sending: false, canDiscard: true, scheduled: false, held: false },
          { id: 5, accountId: 1, what: "Send “Notes from today”", notBefore: now + 40, attempts: 2, lastError: "Could not connect to smtp.example.com: timed out", sending: false, canDiscard: true, scheduled: false, held: false },
        ]
      : // Open the page with #scheduled to see a send later, and one held after Tern was closed.
        location.hash === "#scheduled"
        ? [
            { id: 6, accountId: 1, what: "Send “Plan for Monday”", notBefore: now + 86_400, attempts: 0, lastError: "", sending: false, canDiscard: true, scheduled: true, held: false },
            { id: 7, accountId: 1, what: "Send “Happy birthday!”", notBefore: now - 7_200, attempts: 0, lastError: "", sending: false, canDiscard: true, scheduled: true, held: true },
          ]
        : [];
  let problems: OutboxProblem[] = [
    {
      id: 1,
      accountId: 1,
      what: "Send “Re: Quarterly numbers”",
      attempts: 1,
      lastError: "permanent error (550): 5.1.1 Recipient address rejected: no such user",
      gaveUpAt: now,
      maybeSent: false,
    },
    {
      id: 2,
      accountId: 1,
      what: "Send “Lunch on Friday?”",
      attempts: 1,
      lastError: "The connection broke after the message was handed over, so it may have been sent",
      gaveUpAt: now,
      maybeSent: true,
    },
  ];
  const changed = () => listeners.forEach((f) => f());
  const pending = new Map<number, () => void>();
  let nextToken = 1;
  const row = ({ messageId, toAddrs, bodyText, bodyHtml, bodyLoaded, attachments, draftId, listUnsubscribe, oneClick, ...r }: ThreadMessage): MessageRow => r;
  /** The conversation of `m` as a list row led by it. */
  const threadRow = (m: ThreadMessage): ThreadRow => {
    const all = messages.filter((o) => o.threadId === m.threadId).sort((a, b) => a.date - b.date);
    const mine = (o: ThreadMessage) => o.fromAddr === account.email || o.fromAddr.startsWith("you@");
    const nameOf = (addr: string) => messages.find((o) => o.fromAddr === addr)?.fromName ?? addr;
    return {
      ...row(m),
      count: all.length,
      unread: all.filter((o) => !o.seen).length,
      flagged: all.some((o) => o.flagged),
      participants: [...new Set(all.map((o) => (mine(o) ? "me" : o.fromName)))].slice(0, 4),
      snoozedUntil: snoozed.get(m.threadId) ?? null,
      labels: labelsOf(m),
      sentTo: mine(m) ? m.toAddrs.split(",").map((a) => nameOf(a.trim())) : [],
    };
  };
  // Every seventh conversation is a newsletter, for the Other split.
  // What the person chose, by address or `@domain`: as the engine's sender_state.
  const senderStates = new Map<string, { state: SenderState; since: number }>();
  const domainOf = (addr: string) => addr.slice(addr.indexOf("@"));
  const chosen = (m: ThreadMessage) =>
    (senderStates.get(m.fromAddr.toLowerCase()) ?? senderStates.get(domainOf(m.fromAddr.toLowerCase())))?.state;
  // With the screener on, a few conversations from people not known yet wait in New people.
  const screenerOn = () => {
    try {
      return JSON.parse(localStorage.getItem("tern.fake.settings") ?? "{}").screener === true;
    } catch {
      return false;
    }
  };
  const screened = (m: ThreadMessage) => screenerOn() && Number(m.threadId.slice(1)) % 13 === 5 && !chosen(m);
  const isOther = (m: ThreadMessage) => {
    const state = chosen(m);
    return state ? state !== "important" : Number(m.threadId.slice(1)) % 7 === 3;
  };
  const snoozed = new Map<string, number>();
  const shelved = new Set<string>();
  // Pictures pasted into compose, by their made-up path, for their previews.
  const pasted = new Map<string, string>();
  let exported: { contents: string; passphrase: string | null; secrets: SecretPicks | null } | null = null;
  const inInbox = (m: ThreadMessage) => folders.find((f) => f.id === m.folderId)?.role === "inbox";
  const labelsOf = (m: ThreadMessage) => {
    const n = Number(m.threadId.slice(1));
    return [...(n % 4 === 0 ? ["Invoices"] : []), ...(n % 3 === 0 ? ["Work"] : [])];
  };
  const inTarget = (m: ThreadMessage, t: Target): boolean => {
    if ("folder" in t) return m.folderId === t.folder;
    if ("label" in t) return labelsOf(m).length > 0;
    const asleep = snoozed.has(m.threadId);
    const away = asleep || shelved.has(m.threadId);
    switch (t.role) {
      case "inbox":
        return inInbox(m) && !away;
      case "starred":
        return m.flagged && inInbox(m) && !away;
      case "important":
        return inInbox(m) && !away && !isOther(m) && !screened(m);
      case "bulk":
        return inInbox(m) && !away && isOther(m) && !screened(m);
      case "new_people":
        return inInbox(m) && !away && screened(m);
      case "snoozed":
        return inInbox(m) && asleep;
      case "later":
        return !asleep && shelved.has(m.threadId) && !["trash", "junk", "drafts"].includes(folders.find((f) => f.id === m.folderId)?.role ?? "");
      case "marked":
        return fakeMarks.some((k) => k.message === m.id) && folders.find((f) => f.id === m.folderId)?.role !== "trash";
      default:
        return folders.find((f) => f.id === m.folderId)?.role === t.role;
    }
  };

  return {
    accounts: async () =>
      location.hash === "#two" ? [account, { ...account, id: 2, email: "ada@work.example", displayName: "Ada Work", username: "ada@work.example" }] : [account],
    setAccountName: async (_, name) => void (account.displayName = name.trim()),
    setAccountLabel: async (_, label) => (account.label = label.trim().replace(/\s+/g, " ").slice(0, 40)),
    setAccountAliases: async (_, aliases) => {
      const seen = new Set([account.email.toLowerCase()]);
      account.aliases = aliases
        .map((a) => ({ email: a.email.trim(), name: a.name.trim() }))
        .filter((a) => a.email && !seen.has(a.email.toLowerCase()) && seen.add(a.email.toLowerCase()));
      return account.aliases;
    },
    folders: async () =>
      folders.map((f) => ({ ...f, unread: messages.filter((m) => m.folderId === f.id && !m.seen).length })),
    preset: async () => ({
      imapHost: "imap.example.com",
      imapPort: 993,
      imapSecurity: "tls",
      smtpHost: "smtp.example.com",
      smtpPort: 465,
      smtpSecurity: "tls",
      note: null,
    }),
    addAccount: async (config) => ({ ...config, id: 1 }),
    googleAvailable: async () => true,
    setPassword: async (_, password) => {
      if (password.length < 4) throw new Error("The server refused the password");
    },
    removeAccount: async () => {},
    receivedCacheSize: async () => 48_200_000,
    messageSource: async (id) => {
      const m = messages.find((x) => x.id === id);
      if (!m) throw new Error("This message is not on the server yet; try again once it has synced");
      const head = [
        `Return-Path: <${m.fromAddr}>`,
        `Received: from mail.example.com (mail.example.com [192.0.2.10]) by mx.example.com with ESMTPS; ${new Date(m.date * 1000).toUTCString()}`,
        "Authentication-Results: mx.example.com; spf=pass; dkim=pass header.d=example.com; dmarc=pass",
        `From: ${m.fromName} <${m.fromAddr}>`,
        `To: ${m.toAddrs}`,
        `Subject: ${m.subject}`,
        `Date: ${new Date(m.date * 1000).toUTCString()}`,
        `Message-ID: <${m.messageId}>`,
        "MIME-Version: 1.0",
        'Content-Type: text/plain; charset="utf-8"',
      ];
      return `${head.join("\r\n")}\r\n\r\n${m.bodyText ?? ""}`;
    },
    clearReceivedCache: async () => {},
    googleSignIn: async (name, hint) => ({
      email: hint ?? "ada@gmail.com",
      displayName: name,
      username: hint ?? "ada@gmail.com",
      imapHost: "imap.gmail.com",
      imapPort: 993,
      imapSecurity: "tls",
      smtpHost: "smtp.gmail.com",
      smtpPort: 465,
      smtpSecurity: "tls",
      auth: "google",
      id: 1,
    }),
    list: async (target, before, limit) =>
      messages
        .filter((m) => inTarget(m, target) && (!before || m.date < before.date || (m.date === before.date && m.id < before.id)))
        .sort((a, b) => b.date - a.date || b.id - a.id)
        .slice(0, limit)
        .map(row),
    thread: async (id) => {
      const t = messages.find((m) => m.id === id)?.threadId;
      return messages.filter((m) => m.threadId === t).sort((a, b) => a.date - b.date);
    },
    async threadsIn(target: Target, keys: string[]) {
      const all: ThreadRow[] = await this.listThreads(target, null, 100_000);
      return all.filter((r) => keys.includes(`${r.accountId}:${r.threadId}`));
    },
    listThreads: async (target, before, limit) => {
      const newer = (m: ThreadMessage) => !!before && (m.date > before.date || (m.date === before.date && m.id >= before.id));
      const shown = new Set(messages.filter((m) => inTarget(m, target) && newer(m)).map((m) => m.threadId));
      const out: ThreadRow[] = [];
      // Snoozed mail is listed by when it returns, all of it at once.
      const back = "role" in target && target.role === "snoozed" ? (m: ThreadMessage) => snoozed.get(m.threadId) ?? 0 : null;
      if (back && before) return [];
      for (const m of messages.filter((m) => inTarget(m, target) && !newer(m)).sort((a, b) => (back ? back(a) - back(b) : 0) || b.date - a.date || b.id - a.id)) {
        if (out.length >= limit) break;
        if (shown.has(m.threadId)) continue;
        shown.add(m.threadId);
        out.push({
          ...threadRow(m),
          // Open the page with #followup to see a follow-up that came due, pinned at the top.
          followUp: location.hash === "#followup" && out.length === 0 && !before,
        });
      }
      return out;
    },
    labelConversations: async () => ({ token: [nextToken++], accounts: [1], drafts: [] }),
    applyConversations: async (ids, action, target) => {
      const threads = new Set(messages.filter((m) => ids.includes(m.id)).map((m) => m.threadId));
      const members = (keep: (m: ThreadMessage) => boolean) =>
        messages.filter((m) => threads.has(m.threadId) && keep(m)).map((m) => m.id);
      const chosen =
        moves(action)
          ? members((m) => inTarget(m, "role" in target && target.role === "starred" ? { role: "inbox" } : target))
          : action === "unstar"
            ? members((m) => m.flagged)
            : action === "star"
              ? ids
              : members(() => true);
      return api.apply(chosen, action);
    },
    markAllRead: async (target) => api.apply(messages.filter((m) => inTarget(m, target) && !m.seen).map((m) => m.id), "markRead"),
    saveEml: async () => true,
    // A slow export of up to 40 messages, to see the progress and Stop.
    async exportMbox(folder: number | null, query: string | null) {
      const total = folder != null ? messages.filter((m) => m.folderId === folder).length : query ? 40 : 0;
      let done = 0;
      exportStopped = false;
      for (; done < Math.min(total, 40) && !exportStopped; done++) {
        await new Promise((r) => setTimeout(r, 60));
        for (const f of exportListeners) f({ done: done + 1, total });
      }
      return { written: done, missing: 0, stopped: exportStopped, path: "C:\\Users\\you\\Documents\\Mail.mbox" };
    },
    exportStop: async () => void (exportStopped = true),
    importMbox: async () => ({ token: 1, folder: "Old mail", total: 128 }),
    onExportProgress: (f) => {
      exportListeners.push(f);
      return () => exportListeners.splice(exportListeners.indexOf(f), 1);
    },
    // The fake's "server" finds the first word in snippets, as if their text weren't here.
    searchServer: async (query) => {
      await new Promise((r) => setTimeout(r, 900));
      const word = query.toLowerCase().split(/\s+/).find((t) => t && !t.includes(":"));
      if (!word) return [];
      // Two the local search found too, and one it didn't (the oldest message), to see both cases.
      const found = messages.filter((m) => m.snippet.toLowerCase().includes(word)).sort((a, b) => b.date - a.date).slice(0, 2);
      const oldest = [...messages].sort((a, b) => a.date - b.date)[0];
      return [...found, ...(oldest ? [oldest] : [])].map(row);
    },
    search: async (query, before, limit) => {
      // Words, is:marked, has:note and is:snoozed only; the filters live in the engine. Shown as partial so the note
      // can be worked on here.
      let terms = query.toLowerCase().split(/\s+/).filter(Boolean);
      const marked = terms.includes("is:marked");
      const noted = terms.includes("has:note");
      const asleep = terms.includes("is:snoozed");
      const hasFolder = terms.some((t) => /^(?:in|label):/.test(t));
      const from = terms.find((t) => t.startsWith("from:"))?.slice(5);
      const both = terms.find((t) => t.startsWith("with:"))?.slice(5);
      const named = terms.find((t) => t.startsWith("filename:"))?.slice(9).replaceAll('"', "");
      terms = terms.filter((t) => !/^(from|with|filename):/.test(t) && t !== "is:marked" && t !== "has:note" && t !== "is:snoozed" && !/^(?:in|label):/.test(t));
      const notes = (m: ThreadMessage) => fakeMarks.filter((k) => k.message === m.id).map((k) => `${k.text} ${k.note}`).join(" ");
      const matched = messages
        .filter((m) => hasFolder || (m.folderId !== 4 && m.folderId !== 5))
        .filter((m) => !from || m.fromAddr.includes(from))
        .filter((m) => !both || `${m.fromAddr} ${m.toAddrs}`.toLowerCase().includes(both))
        .filter((m) => !named || m.attachments.some((a) => a.name.toLowerCase().includes(named)))
        .filter((m) => !marked || fakeMarks.some((k) => k.message === m.id))
        .filter((m) => !noted || fakeMarks.some((k) => k.message === m.id && k.note))
        .filter((m) => !asleep || snoozed.has(m.threadId))
        .filter((m) => terms.every((t) => `${m.subject} ${m.fromName} ${m.bodyText} ${notes(m)}`.toLowerCase().includes(t)))
        .sort((a, b) => b.date - a.date || b.id - a.id)
        .filter((m) => !before || m.date < before.date || (m.date === before.date && m.id < before.id));
      const rows = matched.slice(0, limit).map(row);
      return { rows, partial: terms.length > 0, hasMore: matched.length > limit };
    },
    messageRows: async (ids) => messages.filter((m) => ids.includes(m.id)).map(row),
    searchBest: async (query) => {
      const found = (await api.search(query, null, 100_000)).rows;
      const terms = query.toLowerCase().split(/\s+/).filter((t) => t && !t.includes(":"));
      if (!terms.length || !found.length) return { rows: [], person: null, label: null, files: 0, more: false };
      const score = (m: MessageRow) =>
        terms.filter((t) => m.subject.toLowerCase().includes(t)).length * 10 + (m.hasAttachments ? 3 : 0) + (m.flagged ? 2 : 0) - Math.min(5, terms.length ? m.subject.length / 20 : 0);
      const top = [...found].sort((a, b) => score(b) - score(a) || b.date - a.date);
      const threads = new Set<string>();
      const rows = top.filter((m) => !threads.has(m.threadId) && threads.add(m.threadId)).slice(0, 3);
      const by = new Map<string, MessageRow[]>();
      for (const m of found) if (!m.fromAddr.startsWith("you@")) by.set(m.fromAddr, [...(by.get(m.fromAddr) ?? []), m]);
      const [who] = [...by.values()].sort((a, b) => b.length - a.length);
      return {
        rows,
        person: who?.length > 1 ? { name: who[0].fromName, email: who[0].fromAddr, count: who.length } : null,
        label: { name: "Work", count: Math.ceil(found.length / 3) },
        files: messages.filter((m) => m.attachments.some((a) => terms.every((t) => a.name.toLowerCase().includes(t)))).length,
        more: false,
      };
    },
    conversationsOf: async (ids) => ids.flatMap((id) => messages.filter((m) => m.id === id).map(threadRow)),
    searchCount: async (query) => new Set((await api.search(query, null, 100_000)).rows.map((m) => m.threadId)).size,
    apply: async (ids, action) => {
      const before = messages.map((m) => ({ ...m }));
      const dest =
        typeof action === "object"
          ? action.moveTo
          : ({ archive: 2, trash: 4, junk: 5, inbox: 1 } as Record<string, number>)[action] ?? null;
      const permanent = action === "trash" && ids.every((id) => messages.find((m) => m.id === id)?.folderId === 4);
      messages = messages.flatMap((m) => {
        if (!ids.includes(m.id)) return [m];
        if (action === "trash" && m.folderId === 4) return [];
        if (dest) return [{ ...m, folderId: dest }];
        if (action === "markRead" || action === "markUnread") return [{ ...m, seen: action === "markRead" }];
        return [{ ...m, flagged: action === "star" }];
      });
      if (permanent) {
        changed();
        return { token: [], accounts: [1], drafts: [] };
      }
      const token = nextToken++;
      pending.set(token, () => (messages = before));
      setTimeout(() => pending.delete(token), 5000);
      changed();
      return { token: [token], accounts: [1], drafts: [] };
    },
    undo: async (token) => {
      const reverts = token.map((t) => pending.get(t)).filter((r) => r !== undefined);
      if (!reverts.length) return false;
      for (const revert of reverts) revert();
      for (const t of token) pending.delete(t);
      changed();
      return true;
    },
    send: async (_a, _d, delay, draftId) => {
      if (draftId != null) drafts.delete(draftId);
      const token = nextToken++;
      // Until it goes out it can be taken back, as in the engine.
      pending.set(token, () => {});
      setTimeout(() => pending.delete(token), (delay ?? 5) * 1000);
      return [token];
    },
    sendNow: async (id) => {
      waiting = waiting.filter((w) => w.id !== id);
      changed();
    },
    saveDraft: async (id, accountId, draft) => {
      const key = id ?? nextDraft++;
      drafts.set(key, { id: key, accountId, draft, updatedAt: Math.floor(Date.now() / 1000) });
      return key;
    },
    draft: async (id) => drafts.get(id) ?? null,
    draftForMessage: async () => null,
    discardDraft: async (id) => void drafts.delete(id),
    undoDiscard: async () => false,
    // The browser has no file paths; a picked "file" is made up so the strip can be worked on.
    pickFiles: async () => [
      "/home/you/Documents/Q3 offer for Analytical Engines - final v2.pdf",
      "/home/you/Documents/Budget 2027 draft.xlsx",
      "/home/you/Pictures/site-visit-photo-04.jpg",
      "/home/you/Documents/Contract notes.docx",
    ],
    addAttachments: async (paths) =>
      paths.map((p) => {
        const ext = p.split(".").pop() ?? "";
        const mime = ext === "jpg" ? "image/jpeg" : ext === "pdf" ? "application/pdf" : "application/octet-stream";
        // Big enough together to show the size note when picked twice.
        return { path: p, name: p.split("/").pop()!, mime, size: ext === "jpg" ? 6_800_000 : ext === "pdf" ? 3_200_000 : 84_000 };
      }),
    onFilesDropped: () => () => {},
    outgoingPreview: async (path) => pasted.get(path) ?? null,
    // The file goes nowhere in the browser: an import reads back the last export.
    exportSettings: async (contents, passphrase = null, secrets = null) => {
      if (passphrase != null && passphrase.length < 8) throw "Choose a passphrase of at least 8 characters.";
      exported = { contents, passphrase, secrets };
      return true;
    },
    importSettings: async () => exported && (exported.passphrase ? { text: null, locked: true } : { text: exported.contents, locked: false }),
    unlockSettings: async (passphrase) => {
      if (!exported || passphrase !== exported.passphrase) throw "That passphrase doesn't open this file.";
      const s = exported.secrets ?? { accounts: [], aiKeys: [], todoist: false };
      const keys = s.aiKeys.filter((p) => localStorage.getItem(`tern.fake.aiKey.${p}`) != null);
      return {
        text: exported.contents,
        accounts: s.accounts.map((name) => ({ name, here: true })),
        aiKeys: keys.map((p) => ({ name: p === "anthropic" ? "Anthropic" : p === "openai" ? "OpenAI" : "Google", here: true })),
        todoist: s.todoist && todoistToken ? { name: "Todoist", here: true } : null,
      };
    },
    restoreSecrets: async (parts) => ({
      added: [],
      present: parts.accounts ? (exported?.secrets?.accounts ?? []) : [],
      aiKeys: [],
      aiKept: [],
      todoist: parts.todoist && todoistToken ? "kept" : null,
    }),
    forgetBackup: async () => {},
    backupData: async () => ({
      senders: [{ account: account.email.toLowerCase(), addr: "news@shop.example", state: "other" }],
      notes: [...personNotes].map(([email, body]) => ({ email, body })),
      styles: [...fakeStyles.values()].map((s) => ({ account: account.email.toLowerCase(), note: s.note, samples: s.samples })),
    }),
    restoreData: async (data) => {
      let notes = 0;
      for (const n of data.notes ?? []) if (!personNotes.has(n.email)) (personNotes.set(n.email, n.body), notes++);
      return { senders: 0, notes, styles: 0, missing: [] };
    },
    addImage: async (picture) => {
      const uri = await new Promise<string>((done) => {
        const reader = new FileReader();
        reader.onload = () => done(String(reader.result));
        reader.readAsDataURL(picture);
      });
      const path = `/fake/pasted/${pasted.size + 1}/image.png`;
      pasted.set(path, uri);
      return { path, name: "image.png", mime: picture.type, size: picture.size };
    },
    contacts: async (query) => {
      const q = query.toLowerCase();
      const people = names.map((n) => ({ name: n, email: `${n.toLowerCase().replace(/\s/g, ".")}@example.com`, written: true }));
      // Two people with one name, to try the chip that names the domain (idea 125).
      people.push({ name: "Ada Lovelace", email: "ada@analytical.engine", written: false });
      return q ? people.filter((p) => p.email.startsWith(q) || p.name.toLowerCase().split(" ").some((w) => w.startsWith(q))).slice(0, 5) : [];
    },
    contactCard: async (email) => {
      const e = email.toLowerCase();
      const theirs = messages.filter((m) => m.fromAddr.toLowerCase() === e).sort((a, b) => b.date - a.date);
      const recent = theirs.filter((m, i) => theirs.findIndex((o) => o.threadId === m.threadId) === i).slice(0, 5);
      return { email, name: theirs[0]?.fromName ?? "", sent: 3, received: theirs.length, recent };
    },
    person: async (accountId, email) => {
      const e = email.toLowerCase();
      const theirs = messages.filter((m) => m.fromAddr.toLowerCase() === e).sort((a, b) => b.date - a.date);
      const months = Array.from({ length: 12 }, (_, i) => theirs.filter((m) => Math.floor((now - m.date) / 2_629_800) === 11 - i).length);
      const domain = e.split("@")[1] ?? "";
      const known = messages.find((m) => m.fromAddr.toLowerCase() !== e && m.fromAddr.toLowerCase().endsWith(`@${domain}`));
      const latest = theirs.slice(0, 10);
      return {
        email: e,
        // The fake's mail is a few days old: spread it over the year so the bars have a shape.
        months: months.map((n, i) => (i === 11 ? n : ((e.length + i * 7) % 9) * 2)),
        since: theirs[theirs.length - 1]?.date ?? 0,
        conversations: new Set(theirs.map((m) => m.threadId)).size,
        knownAtDomain: known?.fromName ?? null,
        list: Boolean(theirs[0]?.listUnsubscribe),
        latest: latest.length,
        opened: latest.filter((m) => m.seen).length,
        unopened: [...new Map(theirs.filter((m) => !m.seen && m.accountId === accountId && m.folderId === 1).map((m) => [m.threadId, m.id])).values()],
        note: personNotes.get(e) ?? "",
      };
    },
    setPersonNote: async (email, body) => {
      if (body.trim()) personNotes.set(email.toLowerCase(), body);
      else personNotes.delete(email.toLowerCase());
    },
    calendarAccounts: async () => structuredClone(calendarAccounts),
    calendarEvents: async (since) => onCalendars().filter((e) => e.end >= since),
    calendarConnect: async () => {
      await new Promise((r) => setTimeout(r, 1500));
      calendarAccounts = [{ ...GOOGLE, readAt: Date.now() / 1000 }];
      calendarsChanged();
      return structuredClone(calendarAccounts);
    },
    calendarForget: async (email) => {
      calendarAccounts = calendarAccounts.filter((a) => a.email !== email);
      calendarsChanged();
    },
    calendarShow: async (email, id, shown) => {
      calendarAccounts = calendarAccounts.map((a) => (a.email === email ? { ...a, calendars: a.calendars.map((c) => (c.id === id ? { ...c, shown } : c)) } : a));
      calendarsChanged();
    },
    calendarRead: async () => {
      calendarAccounts = calendarAccounts.map((a) => ({ ...a, readAt: Date.now() / 1000 }));
      calendarsChanged();
    },
    onCalendars: (f) => void calendarListeners.push(f),
    todoistConnected: async () => todoistToken !== "",
    todoistConnect: async (token) => {
      if (!token.trim()) throw "Paste the API token from Todoist's settings";
      todoistToken = token.trim();
      return TODOIST_PROJECTS;
    },
    todoistProjects: async () => {
      if (!todoistToken) throw "Todoist isn't connected";
      return TODOIST_PROJECTS;
    },
    todoistForget: async () => void (todoistToken = ""),
    queueTask: async (id, task) => {
      const thread = messages.find((m) => m.id === id)?.threadId ?? "";
      const row = {
        id: nextTask++,
        thread,
        title: task.title.trim(),
        due: task.due?.trim() || null,
        url: null as string | null,
        done: false,
        source: task.source ?? null,
      };
      if (!row.title) throw "A task needs a title";
      fakeTasks.push(row);
      // After the undo window it "reaches Todoist".
      const timer = window.setTimeout(() => (row.url = `https://app.todoist.com/app/task/${row.id}`), 6000);
      pending.set(-row.id, () => (window.clearTimeout(timer), fakeTasks.splice(fakeTasks.indexOf(row), 1)));
      return [-row.id];
    },
    aiTask: async (id) => {
      await new Promise((r) => setTimeout(r, 700));
      const m = messages.find((x) => x.id === id);
      return {
        title: `Bring the Q3 deck for ${m?.fromName.split(" ")[0] ?? "them"}`,
        due: "sat 10am",
        note: "Studio 4, Keizersgracht 120 · 20 minutes",
        sentChars: 2140,
        route: { provider: "anthropic", model: "claude-sonnet-5-5" },
      };
    },
    tasksOf: async (id) => {
      const thread = messages.find((m) => m.id === id)?.threadId;
      return fakeTasks.filter((t) => t.thread === thread).map(({ thread: _, ...t }) => t);
    },
    async checkTasks(id: number) {
      return this.tasksOf(id);
    },
    taskDone: async (local, done) => {
      const t = fakeTasks.find((x) => x.id === local);
      if (!t) return [];
      t.done = done;
      pending.set(-1000 - local, () => (t.done = !done));
      return [-1000 - local];
    },
    personFiles: async (email) => {
      const e = email.toLowerCase();
      return messages
        .filter((m) => m.fromAddr.toLowerCase() === e && m.attachments.length)
        .sort((a, b) => b.date - a.date)
        .flatMap((m) =>
          m.attachments.map((a, index) => ({ messageId: m.id, accountId: m.accountId, threadId: m.threadId, subject: m.subject, date: m.date, mine: false, index, from: m.fromName, ...a })),
        )
        .slice(0, 60);
    },
    paperCandidates: async (since) =>
      messages
        .filter((m) => m.date >= since && /receipt|invoice|order|ticket|booking/i.test(m.subject))
        .sort((a, b) => b.date - a.date)
        .map((m) => [row(m), m.bodyText ?? ""] as [MessageRow, string]),
    waitingCandidates: async (since) =>
      messages
        .filter((m) => m.folderId === 3 && (m.date >= since || followUps.has(m.id)) && !messages.some((o) => o.threadId === m.threadId && o.date > m.date))
        .sort((a, b) => b.date - a.date)
        .map((m) => ({
          ...row(m),
          count: 1,
          unread: 0,
          participants: ["me"],
          snoozedUntil: null,
          text: m.bodyText ?? "",
          to: m.toAddrs.split(", ").map((email) => ({ email, name: email.split("@")[0].split(".").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") })),
          remind: followUps.get(m.id) ?? null,
        })),
    setFollowUp: async (id, due) => {
      if (due == null) followUps.delete(id);
      else followUps.set(id, due);
      changed();
    },
    aheadCandidates: async (since) =>
      messages
        .filter((m) => m.date >= since && m.folderId !== 4 && !m.listUnsubscribe)
        .sort((a, b) => b.date - a.date)
        .slice(0, 80)
        .map((m) => ({ ...row(m), text: m.bodyText ?? "", mine: m.folderId === 3, invite: m.invite })),
    readInvite: async (id) => {
      await new Promise((r) => setTimeout(r, 700));
      const m = messages.find((x) => x.id === id);
      if (m) m.invite = invitation;
      return invitation;
    },
    openInvite: async () => {},
    inviteAnswers: async () => [...answers].map(([key, answer]) => ({ accountId: Number(key.split(":")[0]), uid: key.slice(key.indexOf(":") + 1), answer })),
    setInviteAnswer: async (accountId, uid, answer) => {
      if (answer) answers.set(`${accountId}:${uid}`, answer);
      else answers.delete(`${accountId}:${uid}`);
    },
    rules: async () => [...rules],
    tryRule: async (rule) => {
      const hit = messages.filter((m) => m.date >= now - 365 * 86_400 && [1, 2, 6, 9].includes(m.folderId) && fits(rule, m)).sort((a, b) => b.date - a.date);
      return { count: hit.length, since: hit.length ? hit[hit.length - 1].date : null, newest: hit.slice(0, 100).map(row), inbox: hit.filter((m) => m.folderId === 1 || m.folderId === 9).map((m) => m.id) };
    },
    addRule: async (rule, ids) => {
      const id = Math.max(0, ...rules.map((r) => r.id)) + 1;
      rules.push({ ...rule, id, created: now });
      const token: number[] = [];
      if (rule.read) token.push(...(await api.apply(ids, "markRead")).token);
      if (rule.star) token.push(...(await api.apply(ids, "star")).token);
      const place = rule.place;
      if (place !== "inbox") {
        const to = typeof place === "string" ? undefined : folders.find((f) => f.accountId === rule.accountId && f.name === place.folder && f.role !== "label");
        token.push(...(await api.apply(ids, to ? { moveTo: to.id } : "archive")).token);
      }
      return [id, { token, accounts: [rule.accountId], drafts: [] }];
    },
    removeRule: async (id) => void rules.splice(rules.findIndex((r) => r.id === id), 1),
    saveText: async (_title, name, text) => {
      console.log(name, text);
      return true;
    },
    allFiles: async (since, until) =>
      messages
        .filter((m) => m.attachments.length && m.folderId !== 4 && m.date >= since && m.date < until)
        .sort((a, b) => b.date - a.date)
        .flatMap((m) =>
          m.attachments.map((a, index) => ({ messageId: m.id, accountId: m.accountId, threadId: m.threadId, subject: m.subject, date: m.date, mine: false, index, from: m.fromName, ...a })),
        )
        .slice(0, 2000),
    problemToDraft: async (id) => {
      problems = problems.filter((p) => p.id !== id);
      const record = { id: nextDraft++, accountId: 1, draft: { to: ["typo@exmaple.com"], subject: "Re: Quarterly numbers", body: "Numbers attached." }, updatedAt: now };
      drafts.set(record.id, record);
      return record;
    },
    replyInit: async (id, kind) => {
      const m = messages.find((m) => m.id === id)!;
      const forward = kind === "forward";
      const own = (account.aliases ?? []).find((a) => m.toAddrs.toLowerCase().includes(a.email.toLowerCase()));
      return {
        accountId: m.accountId,
        from: own?.email ?? null,
        to: forward ? [] : [m.fromAddr],
        cc: kind === "replyAll" ? ["bob@example.com"] : [],
        subject: `${forward ? "Fwd" : "Re"}: ${m.subject}`,
        inReplyTo: forward ? null : m.messageId,
        references: forward || !m.messageId ? [] : [m.messageId],
        quoteFrom: `${m.fromName} <${m.fromAddr}>`,
        quoteDate: m.date,
        quoteText: m.bodyText ?? "",
        quoteTo: m.toAddrs,
        quoteCc: "",
        forwardOf: forward && m.attachments.length ? { folder: "INBOX", uid: m.id, validity: 1, messageId: m.messageId } : null,
      };
    },
    // One sample, so the problems strip can be worked on in a plain browser.
    problems: async () => problems,
    retryProblem: async (id) => {
      problems = problems.filter((p) => p.id !== id);
      changed();
    },
    discardProblem: async (id) => {
      problems = problems.filter((p) => p.id !== id);
      changed();
      return 0;
    },
    // Open the page with #offline to see changes waiting for the connection.
    waiting: async () => waiting,
    discardWaiting: async (id) => {
      waiting = waiting.filter((w) => w.id !== id);
      changed();
      return true;
    },
    networkBack: () => {},
    onChange: (f) => void listeners.push(() => f(null)),
    // Open the page with #offline to see how a lost connection looks.
    // #offline, #certificate, #paused and #backfill show those states; #backfill also a download in progress.
    syncStates: async () => ({
      1: {
        state: ({ "#offline": "offline", "#certificate": "certificate", "#paused": "paused", "#backfill": "syncing" } as const)[location.hash] ?? "idle",
        certificate: location.hash === "#certificate" ? { host: "mail.example.com", fault: "expired", at: now - 86_400 } : null,
      },
    }),
    syncProgress: async () => [
      location.hash === "#backfill"
        ? { accountId: 1, have: 12_400, total: 48_210, unchecked: 0, withText: 9_800, messages: 12_400 }
        : { accountId: 1, have: messages.length, total: messages.length, unchecked: 0, withText: messages.length, messages: messages.length },
    ],
    onSyncState: (f) => void stateListeners.push(f),
    setSyncPaused: async (on) => stateListeners.forEach((f) => f(1, { state: on ? "paused" : "idle", certificate: null })),
    // A short pass, so the button's turning arrows can be seen.
    async syncNow() {
      for (const f of stateListeners) f(1, { state: "syncing", certificate: null });
      setTimeout(() => stateListeners.forEach((f) => f(1, { state: "idle", certificate: null })), 1200);
    },
    checkFolder: async () => {},
    mute: async (ids, mute) => {
      for (const m of messages.filter((m) => ids.includes(m.id))) {
        if (mute) mutedThreads.add(m.threadId);
        else mutedThreads.delete(m.threadId);
      }
    },
    splitConversation: async (id) => {
      const at = messages.find((m) => m.id === id);
      if (!at) throw new Error("That message is gone.");
      const later = messages.filter((m) => m.threadId === at.threadId && m.date >= at.date);
      if (later.length === messages.filter((m) => m.threadId === at.threadId).length) throw new Error("This is where the conversation starts already.");
      const undo: ThreadUndo = { moves: later.map((m) => [m.id, m.threadId]), split: null };
      for (const m of later) m.threadId = `split:${id}`;
      changed();
      return undo;
    },
    joinConversations: async (ids) => {
      const target = messages.find((m) => m.id === ids[0])?.threadId;
      const threads = new Set(ids.slice(1).map((id) => messages.find((m) => m.id === id)?.threadId).filter((t) => t && t !== target));
      const moving = messages.filter((m) => threads.has(m.threadId));
      if (!target || !moving.length) throw new Error("Those are one conversation already.");
      const undo: ThreadUndo = { moves: moving.map((m) => [m.id, m.threadId]), split: null };
      for (const m of moving) m.threadId = target;
      changed();
      return undo;
    },
    undoThreadMoves: async (undo) => {
      for (const [id, thread] of undo.moves) {
        const m = messages.find((x) => x.id === id);
        if (m) m.threadId = thread;
      }
      changed();
    },
    muted: async (id) => mutedThreads.has(messages.find((m) => m.id === id)?.threadId ?? ""),
    readingMinutes: async (ids) => ids.map((id) => [id, [6, 3, 12, 2, 9][id % 5]] as [number, number | null]),
    mutedConversations: async () =>
      [...mutedThreads]
        .map((t) => messages.filter((m) => m.threadId === t).sort((a, b) => b.date - a.date)[0])
        .filter((m): m is ThreadMessage => !!m)
        .sort((a, b) => b.date - a.date)
        .map(row),
    // The browser fake keeps settings in this window's storage.
    settings: async () => {
      try {
        return JSON.parse(localStorage.getItem("tern.fake.settings") ?? "{}");
      } catch {
        return {};
      }
    },
    setSetting: async (key, value) => {
      try {
        const all = JSON.parse(localStorage.getItem("tern.fake.settings") ?? "{}");
        localStorage.setItem("tern.fake.settings", JSON.stringify({ ...all, [key]: value }));
      } catch {
        // No storage: the change lasts until the page reloads.
      }
    },
    openAttachment: async () => {},
    onCloseRequested: () => () => {},
    keepRunningWhen: () => {},
    quit: async () => {},
    // Open the page with #update to see a downloaded update waiting.
    updateReady: async () => (location.hash === "#update" ? "0.4.0" : null),
    onUpdateReady: () => {},
    restartToUpdate: async () => location.reload(),
    lookForUpdate: async () => {},
    onDesktop: () => {},
    openEml: async (path) => ({
      path,
      subject: "Quarterly numbers (saved copy)",
      fromName: "Ana Rossi",
      fromAddr: "ana@example.com",
      to: "ada@analytical.engine",
      cc: "",
      date: now - 40 * 86_400,
      text: "Hi Ada,\n\nHere are the numbers we talked about. The region split is in the second tab.\n\nAna",
      html: null,
      attachments: ["numbers-q3.xlsx"],
    }),
    importEml: async () => ({ token: 1, folder: "Imported", total: 1 }),
    // The browser has no second window to give: a tab stands in for it.
    openWindow: async (id) => void window.open(`${location.pathname}#window=${id}`, "_blank"),
    replyInMain: async () => {},
    takeMailto: async () => null,
    setSplit: async (ids, other) => {
      for (const m of messages.filter((m) => ids.includes(m.id)))
        senderStates.set(m.fromAddr.toLowerCase(), { state: other ? "other" : "important", since: Date.now() / 1000 });
      changed();
    },
    unsubscribe: async (id) => {
      const m = messages.find((m) => m.id === id);
      if (!m?.oneClick) return null;
      const token = nextToken++;
      pending.set(token, () => {});
      return [token];
    },
    senderOf: async (id) => {
      const m = messages.find((m) => m.id === id);
      if (!m) return null;
      const addr = m.fromAddr.toLowerCase();
      return {
        accountId: m.accountId,
        addr,
        domain: domainOf(addr).slice(1),
        state: chosen(m) ?? (isOther(m) ? "other" : "important"),
        addressChoice: senderStates.get(addr)?.state ?? null,
        domainChoice: senderStates.get(domainOf(addr))?.state ?? null,
        waiting: screened(m),
      };
    },
    setSender: async (_account, addr, choice) => {
      if (choice) senderStates.set(addr.toLowerCase(), { state: choice, since: Date.now() / 1000 });
      else senderStates.delete(addr.toLowerCase());
      changed();
    },
    async putAway() {
      const n = async (role: string) => (await this.listThreads({ role }, null, 500)).length;
      return [await n("snoozed"), await n("later")];
    },
    newPeople: async () => new Set(messages.filter((m) => inTarget(m, { role: "new_people" })).map((m) => m.fromAddr.toLowerCase())).size,
    senderChoices: async () =>
      [...senderStates].map(([addr, c]) => ({
        accountId: 1,
        addr,
        name: messages.find((m) => m.fromAddr.toLowerCase() === addr)?.fromName ?? "",
        state: c.state,
        since: c.since,
      })).sort((a, b) => b.since - a.since),
    splitUnread: async () => {
      const unread = messages.filter((m) => !m.seen && inInbox(m) && !snoozed.has(m.threadId) && !shelved.has(m.threadId));
      const other = unread.filter(isOther).length;
      return [unread.length - other, other];
    },
    snooze: async (ids, due) => {
      for (const m of messages.filter((m) => ids.includes(m.id))) snoozed.set(m.threadId, due);
    },
    unsnooze: async (ids) => {
      for (const m of messages.filter((m) => ids.includes(m.id))) snoozed.delete(m.threadId);
    },
    readLater: async (ids, on) => {
      for (const m of messages.filter((m) => ids.includes(m.id))) (on ? shelved.add(m.threadId) : shelved.delete(m.threadId));
    },
    // Enough to try the picker: a number of hours, or tomorrow at 8.
    parseWhen: async (text) => {
      const t = text.trim();
      if (!t) return null;
      const h = /^(\d+)\s*h/.exec(t);
      if (h) return Math.floor(Date.now() / 1000) + Number(h[1]) * 3600;
      const d = new Date();
      if (t === "later") return Math.ceil((Date.now() / 1000 + 3 * 3600) / 1800) * 1800;
      if (t === "tonight") return d.getHours() >= 18 ? null : Math.floor(d.setHours(18, 0, 0, 0) / 1000);
      const to = { weekend: 6, "next week": 1, mon: 1 }[t];
      d.setDate(d.getDate() + (to === undefined ? 1 : (to - d.getDay() + 7) % 7 || 7));
      d.setHours(to === 6 ? 9 : 8, 0, 0, 0);
      return Math.floor(d.getTime() / 1000);
    },
    snippets: async () => [...snippets].sort((a, b) => b.used - a.used),
    saveSnippet: async (snippet) => {
      const shortcut = snippet.shortcut.trim().replace(/^;/, "");
      if (!shortcut || /\s/.test(shortcut)) throw "A shortcut is one word, such as thanks.";
      if (snippets.some((s) => s.id !== snippet.id && s.shortcut.toLowerCase() === shortcut.toLowerCase()))
        throw `Another snippet already uses ;${shortcut}.`;
      const id = snippet.id || Math.max(0, ...snippets.map((s) => s.id)) + 1;
      const was = snippets.find((s) => s.id === id);
      const kept = { ...snippet, id, shortcut, used: was?.used ?? 0, lastUsed: was?.lastUsed ?? null };
      snippets = [...snippets.filter((s) => s.id !== id), kept];
      return id;
    },
    deleteSnippet: async (id) => void (snippets = snippets.filter((s) => s.id !== id)),
    snippetUsed: async (id) =>
      void (snippets = snippets.map((s) => (s.id === id ? { ...s, used: s.used + 1, lastUsed: Math.floor(Date.now() / 1000) } : s))),
    signatures: async () => signatures.map((s) => ({ ...s })),
    saveSignature: async (signature) => {
      if (signature.id) {
        signatures = signatures.map((s) => (s.id === signature.id ? { ...s, name: signature.name, body: signature.body, html: signature.html, custom: signature.custom } : s));
        return signature.id;
      }
      const first = !signatures.some((s) => s.accountId === signature.accountId);
      const id = Math.max(0, ...signatures.map((s) => s.id)) + 1;
      signatures = [...signatures, { ...signature, id, forNew: first, forReply: first }];
      return id;
    },
    setSignatureDefault: async (accountId, reply, id) =>
      void (signatures = signatures.map((s) =>
        s.accountId !== accountId ? s : reply ? { ...s, forReply: s.id === id } : { ...s, forNew: s.id === id },
      )),
    deleteSignature: async (id) => void (signatures = signatures.filter((s) => s.id !== id)),
    autostart: async () => false,
    setAutostart: async () => {},
    defaultMailApp: async () => false,
    makeDefaultMailApp: async () => {},
    inlineImages: async () => ({}),
    senderLogo: async () => null,
    onLogo: () => {},
    // Stand-ins by type, enough to try the viewer: a picture, a page of text, or bytes nothing can show.
    attachmentBytes: async (id, index) => {
      const file = messages.find((m) => m.id === id)?.attachments[index];
      await new Promise((r) => setTimeout(r, 300));
      if (file?.mime.startsWith("image/")) {
        const canvas = Object.assign(document.createElement("canvas"), { width: 1200, height: 800 });
        const g = canvas.getContext("2d")!;
        const fill = g.createLinearGradient(0, 0, 1200, 800);
        fill.addColorStop(0, "#7aa6c2");
        fill.addColorStop(0.55, "#b9d4a8");
        fill.addColorStop(1, "#e7cf8a");
        g.fillStyle = fill;
        g.fillRect(0, 0, 1200, 800);
        const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!), "image/jpeg"));
        return blob.arrayBuffer();
      }
      const text = file?.name.endsWith(".csv")
        ? "month,orders,freight\nOctober,412,3980\nNovember,455,4120\n"
        : "%PDF-1.4 stand-in";
      return new TextEncoder().encode(text).buffer as ArrayBuffer;
    },
    attachmentPreview: async (id, index) =>
      messages.find((m) => m.id === id)?.attachments[index]?.mime.startsWith("image/")
        ? "data:image/svg+xml," +
          encodeURIComponent(
            `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="#7aa6c2"/><stop offset=".55" stop-color="#b9d4a8"/><stop offset="1" stop-color="#e7cf8a"/></linearGradient></defs><rect width="80" height="60" fill="url(#g)"/></svg>`,
          )
        : null,
    saveAttachment: async () => true,
    openUrl: (url) => void window.open(url, "_blank", "noopener"),
    about: async () => ({
      version: "0.3.6",
      logFile: "/home/you/.local/share/app.tern.mail/logs/tern.log",
      details: "Tern 0.3.6 (release build, AppImage)\nSystem: linux x86_64, Arch Linux, Hyprland, Wayland\nAccount 1: Gmail, password sign-in, up to date\nMail here: 5000 messages, 5000 with their text",
      updates: true,
    }),
    openLogs: async () => {},
    setWindowTheme: () => {},
    setZoom: (factor) => document.documentElement.style.setProperty("zoom", String(factor)),
    omarchyTheme: async () => null,
    onOmarchyTheme: () => {},
    windowButton: () => {},
    onMaximized: (f) => (f(false), () => {}),
    // AI in the browser: a made-up answer, streamed a word at a time like the real one. The key "fail" fails.
    // The start of the day in the browser: people's mail in the inbox, newest someone else's, oldest first.
    senders: async (since) => {
      const by = new Map<string, SenderVolume>();
      for (const m of messages.filter((m) => m.date > since && m.folderId !== 3)) {
        const s = by.get(m.fromAddr) ?? { accountId: m.accountId, addr: m.fromAddr, name: m.fromName, count: 0, newest: m.id, listUnsubscribe: null, other: isOther(m) };
        s.count++;
        if (/github|stripe/i.test(m.fromName)) s.listUnsubscribe = `<https://${m.fromName.toLowerCase()}.example/unsubscribe>`;
        by.set(m.fromAddr, s);
      }
      return [...by.values()].sort((a, b) => b.count - a.count);
    },
    arrivals: async (since) => messages.filter((m) => m.date > since && m.folderId !== 3).map((m) => m.date),
    olderNeed: async (letGo) => fakeOlder.filter((r) => r.date > letGo),
    dayStart: async (since, letGo) => {
      const inbox = messages.filter((m) => m.folderId === 1);
      const latest = new Map<string, (typeof messages)[number]>();
      for (const m of inbox) if (!latest.has(m.threadId) || latest.get(m.threadId)!.date < m.date) latest.set(m.threadId, m);
      const rows = [...latest.values()].map((m) => ({ ...m, count: 1, unread: m.seen ? 0 : 1, participants: [m.fromName], snoozedUntil: null }) as unknown as ThreadRow);
      const people = rows.filter((r) => !/github|stripe/i.test(r.fromName));
      return {
        since,
        newSince: rows.filter((r) => r.date > since).length,
        needYou: people.sort((a, b) => b.date - a.date).slice(0, 3),
        older: older(letGo, people.slice(3)),
        back: people.slice(5, 7),
        waiting: people.slice(7, 8),
        rest: rows.filter((r) => r.date > since && /github|stripe/i.test(r.fromName)).length,
        toRead: rows
          .filter((r) => /github|stripe/i.test(r.fromName))
          .slice(0, 5)
          .map((r, i) => ({ ...r, minutes: [6, 9, 3, null, 12][i] })),
      };
    },
    aiHasKey: async (provider) => localStorage.getItem(`tern.fake.aiKey.${provider}`) != null,
    aiSetKey: async (provider, key) => void localStorage.setItem(`tern.fake.aiKey.${provider}`, key),
    aiForgetKey: async (provider) => void localStorage.removeItem(`tern.fake.aiKey.${provider}`),
    aiModels: async (provider) =>
      provider === "anthropic"
        ? [
            ["claude-opus-5-5", "Claude Opus 5.5"],
            ["claude-sonnet-5-5", "Claude Sonnet 5.5"],
            ["claude-haiku-5-5", "Claude Haiku 5.5"],
          ]
        : provider === "openai"
          ? [
              ["gpt-6-sol", "gpt-6-sol"],
              ["gpt-6-luna", "gpt-6-luna"],
            ]
          : [
              ["gemini-flash-latest", "Gemini Flash Latest"],
              ["gemini-3.8-flash", "Gemini 3.8 Flash"],
            ],
    aiTest: async (provider, key, model) => {
      await new Promise((r) => setTimeout(r, 400));
      if ((key ?? localStorage.getItem(`tern.fake.aiKey.${provider}`)) === "fail") throw "The provider refused the API key. Check it in Settings → AI.";
      return model;
    },
    aiCachedSummary: async (id) => fakeSummaries.get(id) ?? null,
    aiAsk: async (id, question, _earlier, onText) => {
      const thread = messages.find((m) => m.id === id)?.threadId;
      const ids = messages.filter((m) => m.threadId === thread).sort((a, b) => a.date - b.date).map((m) => m.id);
      const text = /when|by/i.test(question)
        ? "Thursday at noon: Ana asks for the totals by then [1], and Tom said he'd have his part ready Wednesday [2]."
        : "Ana needs the EU totals confirmed [1]. Nobody has answered her yet.";
      for (const word of text.split(/(?<= )/)) {
        await new Promise((r) => setTimeout(r, 25));
        onText(word);
      }
      return { text, messages: ids, sentChars: 4210, route: { provider: "anthropic", model: "claude-sonnet-5-5" } };
    },
    aiOvernight: async (since, onText) => {
      const recent = messages.filter((m) => m.date > since && !m.seen).sort((a, b) => b.date - a.date);
      const ids = [...new Map(recent.map((m) => [m.threadId, m.id])).values()].slice(0, 40);
      const text = "- Ana wants the Q3 deck by Saturday and asks you to present it [1]\n- Grace booked lunch for 12; she needs a head count by Friday [2]\n- Also: 4 newsletters and 2 receipts [3][4]";
      await stream(text, onText);
      return {
        points: [
          { text: "Ana wants the Q3 deck by Saturday and asks you to present it", messages: ids.slice(0, 1) },
          { text: "Grace booked lunch for 12; she needs a head count by Friday", messages: ids.slice(1, 2) },
          { text: "Also: 4 newsletters and 2 receipts", messages: ids.slice(2, 4) },
        ],
        conversations: ids.length,
        sentChars: 18_420,
        route: { provider: "anthropic", model: "claude-haiku-5-5" },
      };
    },
    aiAskMail: async (question, _earlier, onText) => {
      const word = question.toLowerCase().split(/\W+/).find((w) => w.length > 3) ?? "";
      const ids = messages.filter((m) => `${m.subject} ${m.bodyText}`.toLowerCase().includes(word)).slice(0, 3).map((m) => m.id);
      const text = ids.length
        ? `The latest is from yesterday: Ana asked for the totals [1]; Tom answered with a draft [2].`
        : "Nothing in your mail says, as far as the search found.";
      await stream(text, onText);
      return { text, messages: ids, sentChars: 6_120, route: { provider: "anthropic", model: "claude-haiku-5-5" } };
    },
    aiCheckPapers: async (candidates) => ({
      verdicts: candidates.map((c) => ({ id: c.id, keep: true, kind: c.kind, amount: c.amount, currency: c.currency, reason: "" })),
      checked: candidates.length,
      skipped: 0,
      sentChars: candidates.length * 120,
      route: { provider: "anthropic", model: "claude-haiku-5-5" },
    }),
    aiSummarize: async (id, fresh, onText) => {
      if (!fresh && fakeSummaries.has(id)) return fakeSummaries.get(id)!;
      const subject = messages.find((m) => m.id === id)?.subject ?? "this";
      const text = `Ana needs the final numbers on ${subject.toLowerCase()} by Friday; Tom has a draft and waits on your region split.\nDue: Fri 30 Oct\nAsked: the revenue split per region\nDecided: the deck goes out Monday\n\n- Ana asked for the numbers by Friday\n- Tom sent a first draft on Tuesday\n- Nobody has confirmed the meeting time`;
      await stream(text, onText);
      const done: AiSummary = {
        line: text.split("\n")[0],
        facts: [
          { kind: "due", text: "Fri 30 Oct" },
          { kind: "asked", text: "the revenue split per region" },
          { kind: "decided", text: "the deck goes out Monday" },
        ],
        points: text.split("\n- ").slice(1),
        cached: false,
      };
      fakeSummaries.set(id, { ...done, cached: true });
      return done;
    },
    aiTranslate: async (id, to, onText) => {
      const m = messages.find((x) => x.id === id);
      const text = `[${to}] ${(m?.bodyText ?? "").split("\n-- ")[0]}`;
      await stream(text, onText);
      return { text, cached: false, sentChars: text.length };
    },
    aiReplies: async (_id, _fresh, onText) => {
      const text = "1. Accept | Thursday at 10 works for me. I'll bring the region split.\n2. Another time | Could we move it to Friday morning instead?\n3. Not yet | Let me check and get back to you by [time].";
      await stream(text, onText);
      return text.split("\n").map((l) => {
        const [label, reply] = l.replace(/^\d\.\s*/, "").split(" | ");
        return { label, text: reply };
      });
    },
    aiStyle: async (accountId) => fakeStyles.get(accountId) ?? null,
    aiLearnStyle: async (accountId) => {
      await new Promise((r) => setTimeout(r, 1200));
      const style = {
        accountId,
        note: "Opens with: Hi <name>, | Pozdrav,\nSigns off with: Thanks, | Hvala,\nLength: short\nTone: plain\n- One idea per sentence; asks come last, as a question\n- Writes to colleagues in Bosnian, to clients in English\n- No exclamation marks",
        samples: 42,
        updated: Math.floor(Date.now() / 1000),
      };
      fakeStyles.set(accountId, style);
      return {
        style,
        preview: {
          notes: "can do friday, need the file first",
          plain: "Dear Ana,\n\nThank you for your message! I am happy to confirm that Friday works well for me. Would you be able to share the file with me in advance?\n\nBest regards,",
          yours: "Hi Ana,\n\nFriday works. Could you send the file before then?\n\nThanks,",
          pickedUp: ["Hi, not Dear", "Two short sentences", "No exclamation marks", "Thanks, to sign off"],
        },
      };
    },
    marks: async (messageIds) => fakeMarks.filter((m) => messageIds.includes(m.message)),
    addMark: async (messageId, text, note) => {
      const mark = { id: fakeMarks.length + 1, message: messageId, text: text.trim(), note: note.trim(), created: Math.floor(Date.now() / 1000) };
      fakeMarks.push(mark);
      return mark;
    },
    setMarkNote: async (id, note) => {
      const mark = fakeMarks.find((m) => m.id === id);
      if (mark) mark.note = note.trim();
    },
    deleteMark: async (id) => {
      const at = fakeMarks.findIndex((m) => m.id === id);
      if (at >= 0) fakeMarks.splice(at, 1);
    },
    aiSetStyle: async (accountId, note) => {
      if (!note.trim()) fakeStyles.delete(accountId);
      else fakeStyles.set(accountId, { ...(fakeStyles.get(accountId) ?? { accountId, samples: 0 }), note, updated: Math.floor(Date.now() / 1000) });
    },
    aiWrite: async (input, onText) => {
      const said = (input.request || input.draft).trim();
      if (!said) throw "Say what the mail should say.";
      const shorter = input.turns.length > 0;
      const body = shorter
        ? "Hi,\n\nFriday works. Could you send the region file first? The deck goes out Monday.\n\nThanks,"
        : `Hi,\n\nThanks for your message. ${said.replace(/^./, (c) => c.toUpperCase())}.\n\nLet me know if anything else is needed.\n\nThanks,`;
      if (!input.newMail) {
        await stream(body, onText);
        return { body, subject: null, to: [], cc: [] };
      }
      await stream(`To: Tom\nCc: Ana\nSubject: Region split by Friday\n===\n${body}`, onText);
      return {
        body,
        subject: "Region split by Friday",
        to: [{ asked: "Tom", address: "tom@example.com", name: "Tom Berg", others: [], stranger: false }],
        cc: [
          { asked: "Ana", address: "ana.rossi@example.com", name: "Ana Rossi", others: [{ email: "ana.b@example.com", name: "Ana Bilic" }], stranger: false },
          { asked: "audit@unknown.example", address: "audit@unknown.example", name: "", others: [], stranger: true },
        ],
      };
    },
    aiStats: async () => ({ tokensToday: 36_400, kept: { summary: fakeSummaries.size, style: fakeStyles.size } }),
    aiClearCache: async () => {
      const n = fakeSummaries.size;
      fakeSummaries.clear();
      return n;
    },
  };
}

let fakeOlder: ThreadRow[] = [];
/** The fake's older block: some of its mail as if from months ago. */
function older(letGo: number, rows: ThreadRow[]) {
  const day = 86_400;
  const now = Math.floor(Date.now() / 1000);
  fakeOlder = rows.slice(0, 40).map((r, i) => ({ ...r, date: now - (15 + i * 7) * day }));
  const left = fakeOlder.filter((r) => r.date > letGo);
  return { count: left.length, from: left.at(-1)?.date ?? 0, to: left[0]?.date ?? 0 };
}

const fakeSummaries = new Map<number, AiSummary>();
const fakeStyles = new Map<number, AiStyle>();
const fakeMarks: Mark[] = [];
async function stream(text: string, onText: (t: string) => void) {
  await new Promise((r) => setTimeout(r, 600));
  for (const word of text.match(/\S+\s*/g) ?? []) {
    onText(word);
    await new Promise((r) => setTimeout(r, 25));
  }
}

export const api: Api = "__TAURI_INTERNALS__" in window ? tauri : fake();
