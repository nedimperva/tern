// Answering an invitation, from the mail it came in or from Coming up (idea 162): the answer is an ordinary mail in the
// outbox, with the usual undo, and shows everywhere at once.

import { ANSWER_SUBJECT, ANSWER_WORDS, type Answer, answerFile, type Guest, type Invite } from "../invite";
import { callName } from "../names";
import { accountOf, isMine } from "./actions";
import { answerKey, answers, keepAnswer } from "./ahead";
import { calendarEvents } from "./calendars";
import { sendShort } from "./composing";
import { accounts } from "./state";

export const CHOICES: [Answer, string][] = [["yes", "Yes"], ["maybe", "Maybe"], ["no", "No"]];

export const guestName = (g: Guest | null) => (g ? callName(g.name, g.email) || "them" : "them");

const isOver = (i: Invite) => (i.end ?? i.at + (i.allDay ? 86_400 : 3600)) < Date.now() / 1000;
/** Somebody else's invitation, still ahead: it can be answered. */
export const canAnswer = (i: Invite, from: string) => i.method === "request" && !!i.organizer && !isMine(i.organizer.email) && !isMine(from) && !isOver(i);
export { isOver };

/** What the person said: here, in a calendar Tern reads, or elsewhere, which the file of an update names. */
export const answerTo = (i: Invite, accountId: number): Answer | null =>
  answers().get(answerKey(accountId, i.uid)) ?? calendarEvents().find((e) => e.uid === i.uid)?.answer ?? i.guests.find((g) => isMine(g.email))?.state ?? null;

/** Sends the answer to the organiser. `undone` runs when it is taken back or did not go. */
export async function sayTo(m: { id: number; accountId: number }, i: Invite, choice: Answer, note = "", undone?: () => void) {
  const before = answerTo(i, m.accountId);
  const to = i.organizer!;
  const account = accounts().find((a) => a.id === m.accountId);
  const me = { email: i.guests.find((g) => isMine(g.email))?.email ?? account?.email ?? accountOf(m.accountId), name: account?.displayName ?? "" };
  await keepAnswer(m.accountId, i.uid, choice);
  const back = () => (undone?.(), void keepAnswer(m.accountId, i.uid, before));
  const sent = await sendShort(m.id, "reply", note || ANSWER_WORDS[choice], `${guestName(to)} gets your ${choice}`, back, [], {
    to: [to.name ? `${to.name.replace(/[",<>]/g, "")} <${to.email}>` : to.email],
    cc: [],
    subject: `${ANSWER_SUBJECT[choice]}: ${i.what}`,
    calendar: answerFile(i, me, choice, Math.floor(Date.now() / 1000)),
  });
  if (!sent) back();
}
