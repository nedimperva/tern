// Waiting for a reply (docs/design/ui.md §4.7b): which of the conversations the person wrote last in asked something,
// how long ago, and short nudges to send. Found on this computer from the words, in English and
// Bosnian/Croatian/Serbian like `facts.ts`. Plain functions, unit-tested in src/test/waiting.test.ts.

import type { Contact, WaitingMail } from "./api";
import { callName, isCompany } from "./names";
import { own, sentences } from "./promises";

export type Waiting = WaitingMail & { ask: string | null };

const DAY = 86_400;
/** Asked longer ago than this, it has settled itself or been forgotten for good; a reminder still shows it. */
export const WAITING_DAYS = 60;

const PLEASANTRY = /^(how are you|how's it going|how is it going|what's up|kako (si|ste)|šta ima|sta ima|all good|sve ok)/i;
const ROBOT = /(^|[.+_-])(no-?reply|do-?not-?reply|unsubscribe|bounce|mailer-daemon|notifications?)([.+_@-]|$)/i;

/** An address no person reads. */
export const isRobot = (addr: string) => ROBOT.test(addr);

/** The last thing a mail asks: its last question, else its last "please". */
export function askedIn(text: string): string | null {
  const said = sentences(own(text), 8).reverse();
  return (
    said.find((s) => /\?["”)]?$/.test(s) && !PLEASANTRY.test(s)) ??
    said.find((s) => /^(please|molim)(?![\p{L}\p{N}])/iu.test(s)) ??
    null
  );
}

/** Where the question stands in the mail it was read from, whose lines may break inside it. */
export function askAt(text: string, ask: string | null): { before: string; said: string; after: string } | null {
  if (!ask) return null;
  const words = ask.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const found = new RegExp(words.join("\\s+"), "u").exec(text);
  return found && { before: text.slice(0, found.index), said: found[0], after: text.slice(found.index + found[0].length) };
}

/** What "Let it go" keeps: this very mail, so writing again in the conversation counts anew. */
export const waitingKey = (w: { accountId: number; threadId: string; date: number }) => `${w.accountId}:${w.threadId}:${w.date}`;

/** The conversations to show: asked at least a day ago and not let go, or with a reminder on them. */
export function waitingIn(mails: WaitingMail[], letGo: ReadonlySet<string>, now: number): Waiting[] {
  return mails
    .map((m) => ({ ...m, ask: askedIn(m.text) }))
    .filter((m) => !letGo.has(waitingKey(m)) && !m.to.every((p) => isRobot(p.email)))
    .filter((m) => m.remind != null || (m.ask !== null && now - m.date >= DAY && now - m.date < WAITING_DAYS * DAY));
}

export type WaitingGroup = { title: string; rows: Waiting[] };

/** Longest first, as that is who to nudge; those with a reminder still to ring last, soonest first. */
export function waitingGroups(list: Waiting[], now: number): WaitingGroup[] {
  const later = list.filter((w) => w.remind != null && w.remind > now).sort((a, b) => a.remind! - b.remind!);
  const open = list.filter((w) => !later.includes(w)).sort((a, b) => a.date - b.date);
  return [
    { title: "More than a week", rows: open.filter((w) => now - w.date > 7 * DAY) },
    { title: "This week", rows: open.filter((w) => now - w.date <= 7 * DAY) },
    { title: "Reminders you set", rows: later },
  ].filter((g) => g.rows.length);
}

const LOCAL = /[čćšžđ]|(?<![\p{L}\p{N}])(li|možeš|mozes|možete|mozete|molim|hvala|pozdrav|zdravo|jesi|jeste|kada|gdje|gde|treba|nije|ili)(?![\p{L}\p{N}])/iu;
/** The mail is in Bosnian, Croatian or Serbian, so the nudge is too. */
export const isLocal = (text: string) => LOCAL.test(text);

// A company gets no "Hi Cloud".
const firstName = (p: Contact) => (!p.name || p.name.includes("@") || isCompany(p.name, p.email) ? "" : callName(p.name, p.email));

/** Short, kind and easy to answer: three to pick from. */
export function nudges(to: Contact[], text: string): string[] {
  const name = to.length === 1 ? firstName(to[0]) : "";
  if (isLocal(text)) {
    const hi = name ? `Zdravo ${name}` : "Zdravo";
    return [
      `${hi}, da li ste stigli pogledati ovo? Kratak odgovor mi je dovoljan za sada.`,
      `${hi}, samo da podsjetim na ovo pitanje. Javite kad stignete.`,
      `${hi}, čekam vaš odgovor da ovo krene dalje. Ako vam nije zgodno sada, kad bi bilo?`,
    ];
  }
  const hi = name ? `Hi ${name}` : to.length > 1 ? "Hi all" : "Hi";
  return [
    `${hi}, did you get a chance to look at this? A short answer is all I need for now.`,
    `${hi}, just bringing this back to the top. Whenever you have a minute.`,
    `${hi}, I need your answer here before I can go on. If now is a bad time, when would be better?`,
  ];
}
