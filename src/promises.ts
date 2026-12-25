// The companion's Promises: what the person owes in a conversation (what they said they'd do, what they were asked)
// and what is owed to them (what they asked, what others said they'd do). Found on this computer from the words,
// in English and Bosnian/Croatian/Serbian like the rest of `facts.ts`. Unit-tested in src/test/promises.test.ts.

import { findAsks, findDeadline } from "./facts";
import { foldAt } from "./fold";
import { callName } from "./names";

type Message = { id: number; fromAddr: string; fromName: string; bodyText: string | null; snippet: string; date: number; draftId?: number | null };

export type Pledge = {
  /** Stable across reloads, for ticking it off. */
  key: string;
  /** The person owes it (they said they would, or were asked); else it is owed to them. */
  yours: boolean;
  /** Who said it: "You", or what to call the sender. */
  who: string;
  /** A question or a "please", not something said to be done. */
  asked: boolean;
  text: string;
  message: number;
  /** When it is due, if the sentence names a day, or for a question the mail does (Unix seconds). */
  due: number | null;
};

// Whole words by Unicode letters: `\b` takes š or č for a gap between words, so "Ostrošcu" would end in "cu".
// The future is also written joined ("poslaću", "poslacu" without the accent): only for verbs of doing something
// for someone, as "-cu" ends plenty of nouns ("ulicu", "jedinicu").
const WILL =
  /(?<![\p{L}\p{N}])(I'll|I will|I'm going to|I am going to|I can send|let me|we'll|we will|ću|cu|poslat ću|javit ću|šaljem|(?:posla|javi|uradi|dostavi|proslijedi|pogleda|provjeri|nazva|vrati|plati|uplati|spremi|pripremi|završi|zavrsi|sredi|potvrdi)(?:ću|cu|ćemo|cemo))(?![\p{L}\p{N}])/iu;
// What goes with this very mail ("u prilogu šaljem sliku", "attached is") is done as it is said, not owed.
const ATTACHED = /(?<![\p{L}\p{N}])(u prilogu|u privitku|prilažem|prilazem|attached|attaching|enclosed|please find)(?![\p{L}\p{N}])/iu;

/** A text's sentences, without the ones too short to say anything or too long to be one. */
export function sentences(text: string, shortest = 12) {
  return text
    .split(/\n+/)
    .flatMap((line) => line.replace(/\s+/g, " ").split(/(?<=[.?!])\s+(?=[\p{Lu}"„“(])/u))
    .map((s) => s.trim())
    .filter((s) => s.length >= shortest && s.length <= 220);
}

export const own = (text: string) => {
  const at = foldAt(text);
  return at < 0 ? text : text.slice(0, at);
};

const DAYS: [RegExp, number][] = [
  [/^(sun|ned)/, 0], [/^(mon|pon)/, 1], [/^(tue|uto)/, 2], [/^(wed|sri)/, 3], [/^(thu|čet|cet)/, 4], [/^(fri|pet)/, 5], [/^(sat|sub)/, 6],
];
const DUE = /(?<![\p{L}\p{N}])(today|tonight|tomorrow|danas|sutra|end of (?:the )?week|(?:mon|tues|wednes|thurs|fri|satur|sun)day|ponedjeljak|utorak|srijed[au]|četvrtak|petak|subot[au]|nedjelj[au])(?![\p{L}\p{N}])/iu;

/** The day a sentence says it is due ("by Thursday", "tomorrow", "end of the week"), from when it was sent. */
export function dueIn(text: string, sentSeconds: number): number | null {
  const m = DUE.exec(text);
  if (!m) return null;
  const word = m[1].toLowerCase();
  const d = new Date(sentSeconds * 1000);
  d.setHours(0, 0, 0, 0);
  if (/^(tomorrow|sutra)/.test(word)) d.setDate(d.getDate() + 1);
  else if (!/^(today|tonight|danas)/.test(word)) {
    const day = word.startsWith("end of") ? 5 : DAYS.find(([re]) => re.test(word))?.[1];
    if (day === undefined) return null;
    d.setDate(d.getDate() + ((day - d.getDay() + 7) % 7 || 7));
  }
  return d.getTime() / 1000;
}

/** Small, stable text hash for keys. */
function hash(s: string) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// The deadline is for an answer.
const ANSWER = /(?<![\p{L}\p{N}])(answers?|repl(?:y|ies)|respon[ds]e?|decisions?|decide|let (?:me|us) know|hear (?:back )?from you|confirm\p{L}*|word from you|odgovor\p{L}*|javi\p{L}*|potvrd\p{L}*|odlu[kč]\p{L}*)(?![\p{L}\p{N}])/iu;

/** When each side of a conversation last wrote (Unix seconds), for reading one of its mails on its own. */
export type LastWords = { mine: number; theirs: number };

/** A question is settled by an answer: what the other side asked before the person's last mail no longer waits, nor what
 * the person asked before theirs (idea 149). What somebody said they would do stays until it is ticked off. */
export function promisesIn(messages: Message[], mine: (addr: string) => boolean, last?: LastWords): Pledge[] {
  const out: Pledge[] = [];
  // A draft answers nobody yet.
  const sent = messages.filter((m) => m.draftId == null);
  const lastOf = (me: boolean) => sent.map((m) => mine(m.fromAddr)).lastIndexOf(me);
  const [lastMine, lastTheirs] = [lastOf(true), lastOf(false)];
  sent.forEach((m, i) => {
    const words = own(m.bodyText ?? m.snippet);
    const me = mine(m.fromAddr);
    const answered = i < (me ? lastTheirs : lastMine) || (!!last && m.date < (me ? last.theirs : last.mine));
    const who = me ? "You" : callName(m.fromName, m.fromAddr);
    // "They need our answer by Friday. Are you happy with it?": the question is due on Friday too.
    let deadline: number | null | undefined;
    const wantedBy = () => {
      if (deadline === undefined) {
        const found = findDeadline(words, m.date);
        // "Send me your train times by Friday" is about the times, not about the other question.
        deadline = found && ANSWER.test(found.when.by ?? "") ? found.when.at : null;
      }
      return deadline;
    };
    const add = (text: string, asked: boolean, yours: boolean) => {
      const due = dueIn(text, m.date) ?? (asked && !me ? wantedBy() : null);
      out.push({ key: `${m.id}:${hash(text)}`, yours, who, asked, text, message: m.id, due: due && new Date(due * 1000).setHours(0, 0, 0, 0) / 1000 });
    };
    const asked = new Set(findAsks(words));
    for (const s of sentences(words)) {
      if (asked.has(s)) answered || add(s, true, !me);
      else if (WILL.test(s) && !s.endsWith("?") && !ATTACHED.test(s)) add(s, false, me);
    }
  });
  return out;
}

const DAY_WORDS = /[,\s]*(?<![\p{L}\p{N}])(?:by|before|on|until|do|u|prije|najkasnije(?: do)?)?\s*(?:the |end of (?:the )?)?(?:today|tonight|tomorrow|this week|next week|danas|večeras|sutra|(?:mon|tues|wednes|thurs|fri|satur|sun)day|ponedjelj\p{L}*|utor\p{L}*|srijed\p{L}*|četvrt\p{L}*|pet(?:ak|ka)|subot\p{L}*|nedjelj\p{L}*)(?=[?.!]*$)/iu;
// "Can you send the draft?" is a thing to do; "Are you happy with it?" wants an answer.
const REQUEST = /^(?:(?:and|also|so|hi|hello|hey)[,\s]+)?(?:can|could|would|will) you (?:please |also |maybe |possibly )?|^please\s+|^(?:možeš|mozes|možete|mozete) li (?:mi |nam |molim te |molim vas )?|^molim (?:te|vas),?\s+(?:da )?/iu;
const NO_TASK = /^(?:be|come|make it|do it|help|tell me|confirm if|let me know if|have a look)(?![\p{L}\p{N}])/iu;
const ABOUT = /(?<![\p{L}\p{N}])(?:about|with|of)\s+((?:the|your|our|this|that|his|her|their)\s+[^,;:?.!()]{4,48}?)(?=[,;?.!]|\s(?:or|and|before|after|so|to|for|in|on|at|by)(?![\p{L}\p{N}]))/iu;

/** A sentence from a mail as a thing to do (idea 152): what was asked for, without the asking and the day, which has its
 * own field; else who to answer and about what. `subject` is the conversation's, bare. */
export function taskWords(p: Pick<Pledge, "text" | "asked" | "who">, subject: string): string {
  const said = p.text.replace(/\s*[?.!]+$/, "").trim();
  if (!p.asked) return said;
  const request = REQUEST.exec(said);
  if (request) {
    const todo = said.slice(request[0].length).replace(DAY_WORDS, "").trim();
    if (todo.length >= 8 && !NO_TASK.test(todo)) return cut(todo[0].toUpperCase() + todo.slice(1));
  }
  const topic = ABOUT.exec(p.text)?.[1] ?? subject;
  return cut(`Answer ${p.who}${topic ? `: ${topic}` : ""}`);
}

/** At most a line, cut at a word. */
const cut = (s: string, most = 100) => (s.length <= most ? s : `${s.slice(0, most).replace(/\s+\S*$/, "")}…`);
