// What the palette finds besides commands (ideas 167, 168): the person whose name is typed and the mail with them, and
// what can be done with the conversation in hand.

import { batch } from "solid-js";
import { api, type ThreadRow } from "../api";
import { bareSubject } from "../coming";
import { keyLabel } from "../keys";
import { waitedFor, when } from "../listDays";
import { callName } from "../names";
import type { Command } from "../palette";
import { daysTo } from "../times";
import { act, isMine, labelsOf, senderHere, startLabel, targets } from "./actions";
import { waitingFor } from "./ahead";
import { person, reply } from "./composing";
import { open, shut } from "./conversation";
import { runSearch } from "./list";
import { oneEach } from "./rows";
import { openRow, setSnoozing } from "./state";
import { taskHere, todoistOn } from "./tasks";

/** Mails shown under Mail. */
const MAILS = 3;

/** All mail with someone, both ways. */
export const mailWith = (email: string) => runSearch(`with:${email} `);

/** "today", "Mon", or how long an unanswered question has waited. */
const said = (r: ThreadRow) => {
  const waits = waitingFor(r);
  if (waits) return `waiting ${waitedFor(waits.date)}`;
  const days = daysTo(r.date);
  return days === 0 ? "today" : days === -1 ? "yesterday" : when(r.date);
};
/** Who a mail is with: its sender, or who the person wrote to. */
const withWhom = (r: ThreadRow) => (isMine(r.fromAddr) ? (r.sentTo?.[0] ?? "you") : r.fromName || r.fromAddr);

const mailRow = (r: ThreadRow): Command => ({
  group: "Mail",
  name: bareSubject(r.subject),
  detail: `${withWhom(r)}, ${said(r)}`,
  run: () => batch(() => (shut(), void open(r, false))),
});

/** The people and mail that fit the words, in that order; nothing for a single letter. */
export async function findFor(words: string): Promise<Command[]> {
  if (words.length < 2) return [];
  const people = (await api.contacts(words)).filter((p) => !isMine(p.email)).slice(0, 2);
  const [first] = people;
  const [mail, count] = await Promise.all([
    first ? api.search(`with:${first.email}`, null, 30).then((f) => f.rows) : api.searchBest(words).then((b) => b.rows),
    first ? api.searchCount(`with:${first.email}`) : 0,
  ]);
  const seen = new Set<string>();
  const newest = mail.filter((m) => !seen.has(`${m.accountId}:${m.threadId}`) && !!seen.add(`${m.accountId}:${m.threadId}`)).slice(0, MAILS);
  const rows = oneEach(newest.length ? await api.conversationsOf(newest.map((m) => m.id)) : []);
  const name = (p: { name: string; email: string }) => p.name || p.email;
  return [
    ...people.map((p, i) => ({
      group: "People",
      name: name(p),
      detail: `All mail with ${callName(p.name, p.email)}${i === 0 && count ? `, ${count.toLocaleString()}` : ""}`,
      run: () => mailWith(p.email),
    })),
    ...people.slice(0, 1).map((p) => ({ group: "People", name: `Write to ${name(p)}`, run: () => person.write(p.email) })),
    ...rows.map(mailRow),
    ...(rows.length ? [{ group: "Mail", name: `Everything with “${words}”`, run: () => runSearch(words) }] : []),
  ];
}

/** What the palette starts with: the conversation in hand, or the ones selected. */
export function forThis(): Command[] {
  const hit = targets();
  if (!hit.length) return [];
  const group = hit.length > 1 ? `These ${hit.length} conversations` : "This conversation";
  const who = hit.length === 1 ? senderHere() : undefined;
  const theirs = who && !isMine(who.fromAddr) ? who : undefined;
  const name = theirs && (theirs.fromName || theirs.fromAddr);
  const of = (keys: string, name: string, run: () => void): Command => ({ group, name, keys: keyLabel(keys), run });
  return [
    ...(openRow() && name ? [of("r", `Reply to ${name}`, () => void reply())] : []),
    of("e", "Done", () => void act("archive", hit)),
    of("h", "Snooze…", () => setSnoozing(hit)),
    ...(labelsOf(hit[0].accountId).length ? [of("l", "Label…", startLabel)] : []),
    ...(openRow() && todoistOn() ? [of("t", "Make a task", taskHere)] : []),
    ...(theirs ? [{ group, name: `Everything with ${name}`, run: () => mailWith(theirs.fromAddr) }] : []),
  ];
}
