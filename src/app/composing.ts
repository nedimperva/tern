// Opening compose: new mail, replies and forwards, saved drafts, `mailto:` links and notifications; and what
// happens when it sends, closes or is discarded.

import { batch, createEffect, on } from "solid-js";
import { api, type Draft, type DraftRecord, type Mailto, type NewMail, type ReplyKind, type SendOptions, type ThreadMessage } from "../api";
import { defaultSignature } from "../components/Compose";
import type { PersonActions } from "../components/PersonCard";
import { knownName } from "../components/RecipientField";
import { takeQuote } from "../components/ConversationView";
import { settings } from "../settings";
import { act } from "./actions";
import { open, shut } from "./conversation";
import { load, loadSignatures, refresh } from "./list";
import { asRow, keyOf } from "./rows";
import {
  accounts,
  compose,
  home,
  messageFocus,
  messages,
  openRow,
  rows,
  setCompose,
  setComposeMin,
  setFocus,
  setPalette,
  setQuery,
  setReviewing,
  setSettingsOpen,
  setSheet,
  setTarget,
  settingsOpen,
  signatures,
} from "./state";
import { dropToast, showToast, UNDO_MS } from "./toast";
import { until } from "../times";

/** Compose's signature for new mail or a reply from `accountId`: the account's own for that kind, if any, with
 * whatever is quoted. Compose puts the three together. */
const signing = (accountId: number | undefined, kind: "new" | "reply", quote = "", below = false) => ({
  id: defaultSignature(signatures(), accountId ?? accounts()[0]?.id, kind)?.id ?? null,
  kind,
  quote,
  below,
});

/** Compose's own effects; App runs this once. */
export function watchCompose() {
  createEffect(on(compose, () => setComposeMin(false), { defer: true }));
  // A reply under a conversation goes when the conversation does (Esc, Done, another one opened): it unmounts with
  // the conversation and saves its draft on the way out, so nothing of it is left behind holding the keys.
  createEffect(
    on(
      () => (openRow() ? keyOf(openRow()!) : null),
      (now, before) => now !== before && compose()?.inline && setCompose(null),
      { defer: true },
    ),
  );
}

/** Opens a reply, reply-all or forward to `m`, set up by the engine from the message's headers. Replies sit
 * under the open conversation; a forward is a new message in its own dialog. */
export async function respond(m: ThreadMessage | undefined, kind: ReplyKind, only?: string, text?: string) {
  if (!m) return;
  const init = await api.replyInit(m.id, kind);
  // Quick quote: with text selected in the message, the reply quotes just that.
  if (only) init.quoteText = only;
  const date = new Date(init.quoteDate * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const quote =
    kind === "forward"
      ? [
          "",
          "",
          "---------- Forwarded message ----------",
          `From: ${init.quoteFrom}`,
          `Date: ${date}`,
          `Subject: ${m.subject}`,
          `To: ${init.quoteTo}`,
          ...(init.quoteCc ? [`Cc: ${init.quoteCc}`] : []),
          "",
          init.quoteText,
        ].join("\n")
      : `\n\nOn ${date}, ${init.quoteFrom} wrote:\n${init.quoteText
          .split("\n")
          .map((l) => (l.startsWith(">") ? `>${l}` : `> ${l}`))
          .join("\n")}`;
  // The signature goes above what is quoted or forwarded, unless set to go below a quote.
  setCompose({
    accountId: init.accountId,
    from: init.from,
    to: init.to,
    cc: init.cc,
    added: kind === "replyAll" ? [...init.to, ...init.cc].filter((a) => a.toLowerCase() !== m.fromAddr.toLowerCase()) : undefined,
    subject: init.subject,
    body: text ?? "",
    signature: signing(init.accountId, "reply", quote, kind !== "forward" && settings.signatureBelow),
    inReplyTo: init.inReplyTo,
    references: init.references,
    focus: kind === "forward" ? "to" : "body",
    quoteOpen: only !== undefined,
    inline: kind !== "forward" && openRow() !== null,
    forwardOf: init.forwardOf,
    forwardFiles: init.forwardOf ? m.attachments : undefined,
    aiReplyTo: kind === "forward" ? undefined : m.id,
  });
}

/** An answer begun without opening the conversation: compose opens over what is on screen, with `text` in it. */
export async function respondTo(id: number, text: string) {
  const thread = await api.thread(id);
  await respond(thread.find((m) => m.id === id) ?? thread[thread.length - 1], "replyAll", undefined, text);
}

/** Sends `text` as a reply to message `id` at once, with the person's signature and the usual undo: the Waiting
 * screen's nudge, an answer to an invitation (`over` says what of the draft is its own). True once it is queued; `undone` runs if it is taken back. */
export async function sendShort(id: number, kind: "reply" | "replyAll", text: string, says: string, undone?: () => void, done?: number[], over: Partial<Draft> = {}): Promise<boolean> {
  try {
    const [init, tools, { fromText }] = await Promise.all([api.replyInit(id, kind), import("../signature"), import("../editor/schema")]);
    const sig = defaultSignature(signatures(), init.accountId, "reply");
    const made = tools.withSignature(text, "", sig, false);
    const out = sig?.custom && sig.html ? tools.withHtmlSignature(fromText(text), sig, false) : null;
    const draft: Draft = { from: init.from, to: init.to, cc: init.cc, subject: init.subject, ...made, inReplyTo: init.inReplyTo, references: init.references, htmlSignature: out ? sig!.id : null, outBody: out?.body ?? null, outHtml: out?.html ?? null, ...over };
    const token = await api.send(init.accountId, draft, settings.sendDelay, null);
    showToast(says, [...token, ...(done ?? [])], undone, undefined, Math.max(UNDO_MS, settings.sendDelay * 1000));
    return true;
  } catch (e) {
    showToast(String(e), []);
    return false;
  }
}

/** r: continues this conversation's draft if it has one, else replies to the focused message. With the reply already
 * open below, it goes back to it. */
export async function reply() {
  if (compose()?.inline) return void document.querySelector<HTMLElement>(".inline-reply .ProseMirror")?.focus();
  const picked = takeQuote();
  const from = picked && messages.find((m) => m.id === picked.id);
  if (from) return void respond(from, "reply", picked!.text);
  const pending = messages.find((m) => m.draftId != null);
  const record = pending && (await api.draft(pending.draftId!));
  if (record) resume(record, true);
  else void respond(messages[messageFocus()], "reply");
}

/** Opens a saved draft in compose, under its conversation when one is open. */
export function resume(record: DraftRecord, inline = false) {
  const d = record.draft;
  setCompose({
    accountId: record.accountId,
    from: d.from ?? null,
    to: d.to,
    cc: d.cc ?? [],
    bcc: d.bcc ?? [],
    subject: d.subject,
    body: d.body,
    html: d.html ?? null,
    inReplyTo: d.inReplyTo ?? null,
    references: d.references ?? [],
    draftId: record.id,
    attachments: d.attachments ?? [],
    forwardOf: d.forwardOf ?? null,
    htmlSignature: d.htmlSignature ?? null,
    focus: d.to.length ? "body" : "to",
    inline,
  });
}

/** A send the server refused, back in compose to be put right (its outbox work goes with it). */
export async function editProblem(id: number) {
  const record = await api.problemToDraft(id);
  setReviewing(false);
  resume(record);
  void refresh();
}

/** Queues the message (it leaves after the undo window); with `done`, the conversation it answers is marked done. */
export async function send(accountId: number, draft: Draft, done: boolean, draftId: number | null, options: SendOptions = {}) {
  const sending = compose();
  const answering = sending?.inline ? openRow() : null;
  setCompose(null);
  // Undo brings the message back into compose, as it was.
  const reopen = () => setCompose({ ...sending, accountId, ...draft, draftId, focus: "body", unsaved: true });
  const queued = api.send(accountId, draft, settings.sendDelay, draftId, options);
  const everything = queued.then(async (token) => {
    if (!done || !answering) return token;
    try {
      return [...token, ...(await act("archive", [answering], false))];
    } catch (e) {
      // Sending succeeded: a later archive failure must not reopen a draft
      // which is already queued, or discard its undo token.
      showToast(`Message queued, but could not mark done: ${e}`, []);
      return token;
    }
  });
  // The pill is there with the press, before the send is written down: a quick Z waits for that, then takes it back
  // (idea 182). It can wait up to 20 s (Settings), longer than other changes.
  const said = sendingSaid([...draft.to, ...(draft.cc ?? []), ...(draft.bcc ?? [])], options.at);
  const pill = showToast(
    done && answering ? `${said}, marked done` : said,
    [],
    undefined,
    async () => {
      const token = await everything.catch(() => null);
      if (!token) return;
      if (await api.undo(token)) reopen();
      else showToast("Too late to undo", []);
      void load();
    },
    Math.max(UNDO_MS, settings.sendDelay * 1000),
  );
  try {
    await everything;
  } catch (e) {
    // Nothing was queued: the words come back, or wait in Drafts when something else is being written by now.
    dropToast(pill);
    if (compose()) await api.saveDraft(draftId, accountId, draft, false).catch(() => null);
    else reopen();
    showToast(`Not sent: ${e}`, []);
  }
}

/** "Sending to Priya Nair", "Sends to Priya Nair and 2 more, Fri 8:00". */
function sendingSaid(to: string[], at?: number | null) {
  const first = to[0] ?? "";
  const name = messages.find((m) => m.fromAddr.toLowerCase() === first.toLowerCase())?.fromName || knownName(first) || first;
  const who = `${name}${to.length > 1 ? ` and ${to.length - 1} more` : ""}`;
  if (at) return `Sends to ${who}, ${until(at)}`;
  return `${settings.sendDelay > 0 ? "Sending" : "Sent"} to ${who}`;
}

export const composeClosed = (saved: number | null) => {
  setCompose(null);
  if (saved != null) showToast("Draft saved", []);
};

export const composeDiscarded = (draftId: number | null) => {
  const was = compose();
  setCompose(null);
  if (draftId == null) return;
  showToast("Draft discarded", [], undefined, async () => {
    if (await api.undoDiscard(draftId)) {
      const record = await api.draft(draftId);
      if (record) resume(record, was?.inline ?? false);
    }
  });
};

export const newMessage = () => setCompose({ body: "", signature: signing(undefined, "new") });

/** What a person's card in the conversation can do. */
export const person: PersonActions = {
  write: (email) => setCompose({ to: [email], body: "", signature: signing(undefined, "new"), focus: "body" }),
  search: (email) => batch(() => (shut(), setQuery(`from:${email}`))),
  open: (m) => void open(asRow(m), true),
};

/** A `mailto:` link: compose, filled in from it. */
export function fromLink(m: Mailto) {
  setCompose({
    to: m.to,
    cc: m.cc,
    bcc: m.bcc,
    subject: m.subject,
    body: m.body,
    signature: signing(undefined, "new"),
    focus: m.to.length ? "body" : "to",
  });
}

/** A clicked notification: the inbox, with that conversation open. False when it is no longer there. */
export async function openMail(m: NewMail) {
  // Whatever was over the list goes, or the conversation opens out of sight behind it.
  if (settingsOpen() != null) (setSettingsOpen(null), loadSignatures());
  batch(() => (setQuery(""), setTarget(home()), setPalette(false), setReviewing(false), setSheet(false)));
  await load();
  const i = rows().findIndex((r) => r.accountId === m.accountId && r.threadId === m.threadId);
  if (i >= 0) {
    setFocus(i);
    await open(rows()[i]);
    return true;
  }
  const [found] = await api.messageRows([m.id]);
  if (!found) {
    shut();
    return false;
  }
  await open(asRow(found));
  return true;
}

/** A notification's Reply: the conversation open, replying to its newest message. */
export async function replyToMail(m: NewMail) {
  if (await openMail(m)) void respond(messages[messages.length - 1], "reply");
}
