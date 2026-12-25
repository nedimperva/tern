import { ACTION_WORDS } from "./mailview";

// What a message holds, for the column beside it (docs/design/ui.md §4.2a): when, where, what it asks of the
// person, codes to copy and its links. Found on this computer from the message's own words; nothing is sent.
// English and Bosnian/Croatian/Serbian words, as that is the mail Tern sees most; anything not found is left out.

export type When = {
  at: number;
  end: number | null;
  allDay: boolean;
  /** Something is wanted by then: the sentence that says so ("They need our answer by Friday."). */
  by?: string;
  /** The words in it that name the day: "by Friday". */
  words?: string;
  /** What is due that day, for a bill: "€19.00 due". */
  due?: string;
};
export type Code = { label: string; value: string };
export type Link = { text: string; href: string; host: string };
export type Facts = { when: When | null; where: string | null; asks: string[]; codes: Code[]; links: Link[] };

const MONTHS: [RegExp, number][] = [
  [/^jan/, 0], [/^feb/, 1], [/^mar/, 2], [/^apr/, 3], [/^ma[yj]/, 4], [/^jun/, 5],
  [/^jul/, 6], [/^(aug|avg)/, 7], [/^sep/, 8], [/^o[ck]t/, 9], [/^nov/, 10], [/^dec/, 11],
];
const MONTH = "(jan|feb|mar|apr|ma[yj]|jun|jul|aug|avg|sep|o[ck]t|nov|dec)[a-zčćšžđ]*\\.?";
const DAY_MONTH = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\.?\\s+(?:of\\s+)?${MONTH}(?:,?\\s+(\\d{4}))?`, "giu");
const MONTH_DAY = new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`, "giu");
const NUMERIC = /\b(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})\b/g;
const WEEKDAY = /\b(?:next\s+|on\s+|u\s+|ovaj\s+|ove\s+|iduć[ia]\s+|sljedeć[ia]\s+)?(mon|tue|wed|thu|fri|sat|sun|ponedjelj|utor|srijed|četvrt|petak|petk|subot|nedjelj)[a-zčćšžđ]*/giu;
const WEEKDAYS: [RegExp, number][] = [
  [/^(sun|nedjelj)/, 0], [/^(mon|ponedjelj)/, 1], [/^(tue|utor)/, 2], [/^(wed|srijed)/, 3],
  [/^(thu|četvrt)/, 4], [/^(fri|pet)/, 5], [/^(sat|subot)/, 6],
];
// "14:30", "14.30", "3pm"; not the "20.10" of a date like 20.10.2026.
const TIME = /(?<![\d.])([01]?\d|2[0-3])[:.]([0-5]\d)(?!\d|\.\d)(?:\s*(am|pm))?|\b(1[0-2]|[1-9])\s?(am|pm)\b/gi;
// "€19.00" and "19.00 KM" are prices, "Total: 19.00" too (idea 151).
const MONEY = "[$€£¥]|(?<!\\p{L})(?:eur|usd|gbp|chf|bam|km|kn|rsd|nok|sek|dkk|kr)(?!\\p{L})";
const PRICE_BEFORE = new RegExp(`(?:${MONEY}|(?:total|amount|price|iznos|cijena|ukupno)(?!\\p{L})[^.\\n]{0,12})\\s?$`, "iu");
const PRICE_AFTER = new RegExp(`^\\s?(?:${MONEY}|%)`, "iu");
/** The times a text says, without its prices. */
const timesIn = (text: string) =>
  [...text.matchAll(TIME)].filter((m) => !PRICE_BEFORE.test(text.slice(Math.max(0, m.index - 24), m.index)) && !PRICE_AFTER.test(text.slice(m.index + m[0].length)));
const RANGE = /^\s*(?:-|–|—|to|until|till|do|in)?\s*$/i;

function monthOf(word: string): number {
  return MONTHS.find(([re]) => re.test(word.toLowerCase()))?.[1] ?? -1;
}

/** A day with no year said: this year's, or next year's when this year's is long gone. */
function dayFrom(year: number | null, month: number, day: number, sent: Date): Date | null {
  if (month < 0 || day < 1 || day > 31) return null;
  if (year) return new Date(year, month, day);
  const d = new Date(sent.getFullYear(), month, day);
  if (d.getTime() < sent.getTime() - 60 * 86_400_000) d.setFullYear(d.getFullYear() + 1);
  return d;
}

type Found = { date: Date; index: number; end: number };

function findDay(text: string, sent: Date): Found | null {
  const found: Found[] = [];
  for (const m of text.matchAll(DAY_MONTH)) {
    const d = dayFrom(m[3] ? Number(m[3]) : null, monthOf(m[2]), Number(m[1]), sent);
    if (d) found.push({ date: d, index: m.index!, end: m.index! + m[0].length });
  }
  for (const m of text.matchAll(MONTH_DAY)) {
    const d = dayFrom(m[3] ? Number(m[3]) : null, monthOf(m[1]), Number(m[2]), sent);
    if (d) found.push({ date: d, index: m.index!, end: m.index! + m[0].length });
  }
  for (const m of text.matchAll(NUMERIC)) {
    const d = dayFrom(Number(m[3]), Number(m[2]) - 1, Number(m[1]), sent);
    if (d) found.push({ date: d, index: m.index!, end: m.index! + m[0].length });
  }
  found.sort((a, b) => a.index - b.index);
  return found.find((f) => f.date.getTime() >= startOf(sent) - 86_400_000) ?? null;
}

/** "Thursday at 14:00": the next such day after the mail was sent, only with a time beside it. */
function findWeekday(text: string, sent: Date): Found | null {
  for (const m of text.matchAll(WEEKDAY)) {
    const day = WEEKDAYS.find(([re]) => re.test(m[1].toLowerCase()))?.[1];
    if (day === undefined) continue;
    const after = text.slice(m.index! + m[0].length, m.index! + m[0].length + 24);
    if (!timesIn(after).length) continue;
    return { date: nextWeekday(day, sent), index: m.index!, end: m.index! + m[0].length };
  }
  return null;
}

/** The first such day after `sent`: said on a Friday, "Friday" is in a week. */
function nextWeekday(day: number, sent: Date): Date {
  const d = new Date(startOf(sent));
  d.setDate(d.getDate() + ((day - d.getDay() + 7) % 7 || 7));
  return d;
}

function startOf(d: Date): number {
  return new Date(d).setHours(0, 0, 0, 0);
}

function minutesOf(m: RegExpMatchArray): number {
  let h = Number(m[1] ?? m[4]);
  const mins = Number(m[2] ?? 0);
  const half = (m[3] ?? m[5])?.toLowerCase();
  if (half === "pm" && h < 12) h += 12;
  if (half === "am" && h === 12) h = 0;
  return h * 60 + mins;
}

type Said = { when: When; said: string; index: number };

/** The day a mail is about: what is wanted by when, if that is still ahead of `now` (idea 154), else the first day it
 * names. */
export const findWhen = (text: string, sentSeconds: number, now = sentSeconds): When | null => findWhenSaid(text, sentSeconds, now)?.when ?? null;

/** That day, and where the mail's words say it: `said` is "by Friday", from `index` on. */
export function findWhenSaid(text: string, sentSeconds: number, now = sentSeconds): Said | null {
  const wanted = findDeadline(text, sentSeconds);
  return wanted && wanted.when.at + 86_400 > now ? wanted : findDaySaid(text, sentSeconds);
}

const WORD_BEFORE = "(?<![\\p{L}\\p{N}])";
// What comes before a deadline's day: "by Friday", "no later than 8 January", "due on", "do petka", "rok je".
const WANTED = new RegExp(
  `${WORD_BEFORE}(?:by|before|no(?:t)? later than|due(?: date)?(?: on| by)?|deadline(?: is)?|(?:hold|held|valid|offer|reserved)[^.?!\\n]{0,24} until|need(?:s|ed)?\\s+(?!to\\s)[^.?!\\n]{0,40}?(?=\\s+(?:on |for |this |next )?(?:to(?:day|night|morrow)|end of|mon|tue|wed|thu|fri|sat|sun|\\d{1,2}\\s\\p{L}{3}))|najkasnije(?: do)?|do|prije|rok(?: je| za[^.?!\\n]{0,24} je)?)\\s*:?\\s+(?:the |on |for |this |next |ov[eo]g? |kraja? )?`,
  "giu",
);
const SOON = /^(end of (?:the |this )?(?:day|week|month)|today|tonight|tomorrow|danas|večeras|veceras|sutra|sedmice|tjedna|mjeseca)(?![\p{L}\p{N}])/iu;
const WEEKDAY_FIRST = /^(mon|tue|wed|thu|fri|sat|sun|ponedjelj|utor|srijed|četvrt|cetvrt|petak|petk|subot|nedjelj)(?:day|s|sday|nes|nesday|rs|rsday|ur|urday|a|ak|ka|e|u|om)?(?:\.(?=\s+\d))?(?![\p{L}\p{N}])/iu;
// "From Monday to Friday" and "away until Friday" ask for nothing.
const NOT_WANTED = /(?<![\p{L}\p{N}])(from|od)\s+[^.?!\n]{2,24}$/iu;
const AWAY = /(?<![\p{L}\p{N}])(out of (?:the )?office|on (?:leave|holiday|vacation)|away|closed|odmor\p{L}*|odsut\p{L}*|zatvoren\p{L}*|ne rad\p{L}*)(?![\p{L}\p{N}])/iu;

/** The day standing at the very start of `text`, and how many characters say it. */
function dayAt(text: string, sent: Date): { date: Date; length: number } | null {
  const from = startOf(sent);
  const plus = (days: number) => new Date(new Date(from).setDate(sent.getDate() + days));
  const soon = SOON.exec(text);
  if (soon) {
    const word = soon[1].toLowerCase();
    const date = /week|sedmice|tjedna/.test(word)
      ? nextWeekday(5, plus(-1))
      : /month|mjeseca/.test(word)
        ? new Date(sent.getFullYear(), sent.getMonth() + 1, 0)
        : plus(/^(tomorrow|sutra)/.test(word) ? 1 : 0);
    return { date, length: soon[0].length };
  }
  const weekday = WEEKDAY_FIRST.exec(text);
  // "Friday 18 December": the date has the word, the weekday is said with it.
  const skipped = weekday ? weekday[0].length + (/^,?\s+(?:the )?/.exec(text.slice(weekday[0].length))?.[0].length ?? 0) : 0;
  const rest = text.slice(skipped, skipped + 40);
  const dated = findDay(rest, sent);
  if (dated && dated.index === 0) return { date: dated.date, length: skipped + dated.end };
  const day = weekday && WEEKDAYS.find(([re]) => re.test(weekday[1].toLowerCase()))?.[1];
  return weekday && day != null ? { date: nextWeekday(day, sent), length: weekday[0].length } : null;
}

/** The first thing wanted by a day: "They need our answer by Friday", "Rok je 5. januar". */
export function findDeadline(text: string, sentSeconds: number): Said | null {
  const sent = new Date(sentSeconds * 1000);
  for (const m of text.matchAll(WANTED)) {
    const at = m.index + m[0].length;
    const day = dayAt(text.slice(at, at + 60), sent);
    if (!day || day.date.getTime() < startOf(sent)) continue;
    const start = Math.max(...[".", "?", "!", "\n"].map((c) => lastEnd(text, c, m.index)));
    const sentence = text.slice(start, sentenceEnd(text, at + day.length)).replace(/\s+/g, " ").trim();
    if (NOT_WANTED.test(text.slice(start, m.index)) || AWAY.test(sentence)) continue;
    // Only a time that follows on: "by Friday at 17:00".
    const next = /^,?\s*(?:at |u |before )?/i.exec(text.slice(at + day.length))![0].length;
    const time = timesIn(text.slice(at + day.length + next, at + day.length + next + 12)).find((t) => t.index === 0);
    const when = new Date(day.date);
    if (time) when.setMinutes(minutesOf(time));
    const end = at + day.length + (time ? next + time[0].length : 0);
    // Said in short: "by Friday", not all of "need our answer by Friday".
    const cue = /(?<!\S)(?:no(?:t)? later than|by|before|until|najkasnije do|do|prije)\s+(?:\S+\s+)?$/iu.exec(m[0]);
    const index = m.index + (cue?.index ?? 0);
    return { when: { at: when.getTime() / 1000, end: null, allDay: !time, by: sentence.slice(0, 220), words: text.slice(index, end).replace(/\s+/g, " ") }, said: text.slice(index, end), index };
  }
  return null;
}

/** Where the sentence holding `index` starts, by one kind of ending; a full stop inside a number or a date ends none. */
function lastEnd(text: string, mark: string, index: number): number {
  for (let i = text.lastIndexOf(mark, index - 1); i >= 0; i = i ? text.lastIndexOf(mark, i - 1) : -1) {
    const next = /^\s+(\S)/.exec(text.slice(i + 1, i + 8))?.[1];
    // "5. januar" goes on; "at 14:00. They need" does not.
    if (mark === "\n" || (next && !(/\d/.test(text[i - 1] ?? "") && /\p{Ll}/u.test(next)))) return i + 1;
  }
  return 0;
}

const sentenceEnd = (text: string, from: number) => {
  const m = /[.?!](?=\s|$)|\n/.exec(text.slice(from));
  return m ? from + m.index + (m[0] === "\n" ? 0 : 1) : text.length;
};

/** The first day the mail names, from the day it was sent on, with the times said near it: `said` is "Friday 1 January,
 * 10:00 to 16:00". */
export function findDaySaid(text: string, sentSeconds: number): Said | null {
  const sent = new Date(sentSeconds * 1000);
  const day = findDay(text, sent) ?? findWeekday(text, sent);
  if (!day) return null;
  // The weekday before a date is said with it.
  const before = /(?<![\p{L}\p{N}])\p{L}{3,12},?\s+$/u.exec(text.slice(Math.max(0, day.index - 14), day.index))?.[0] ?? "";
  const start = WEEKDAYS.some(([re]) => re.test(before.toLowerCase())) ? day.index - before.length : day.index;
  const said = (when: When, end: number) => {
    // Only while the times follow on the same line; else the day alone.
    const words = text.slice(start, Math.max(end, day.end));
    return { when, said: words.length > 70 || words.includes("\n") ? text.slice(start, day.end) : words, index: start };
  };
  // Times in the same stretch of text: up to 60 characters either side of the day.
  const from = Math.max(0, day.index - 60);
  const near = text.slice(from, day.end + 60);
  const times = timesIn(near);
  const at = new Date(day.date);
  if (!times.length) return said({ at: at.getTime() / 1000, end: null, allDay: true }, day.end);
  const first = times[0];
  at.setMinutes(minutesOf(first));
  let end: number | null = null;
  let last = from + first.index! + first[0].length;
  const second = times[1];
  if (second && RANGE.test(near.slice(first.index! + first[0].length, second.index!))) {
    const e = new Date(day.date);
    e.setMinutes(minutesOf(second));
    if (e > at) (end = e.getTime() / 1000), (last = from + second.index! + second[0].length);
  }
  return said({ at: at.getTime() / 1000, end, allDay: false }, last);
}

const STREET =
  /(?:\b\d{1,5}\s+[\p{Lu}][\p{L}'.-]*(?:\s+[\p{Lu}][\p{L}'.-]*)*\s+(?:street|st\.|road|rd\.|avenue|ave\.|lane|way|boulevard|blvd\.|drive|place|square)|\b[\p{Lu}][\p{L}'.-]*(?:\s+[\p{Lu}][\p{L}'.-]*)*\s+(?:ulica|cesta|trg|put|street|road|avenue|lane|boulevard)\s+\d{1,4}[a-z]?|\b(?:ul\.|ulica)\s+[\p{Lu}][\p{L}'.-]*(?:\s+[\p{L}'.-]+){0,3}\s+(?:\d{1,4}[a-z]?|bb)|\b[\p{Lu}][\p{L}]*(?:straat|gracht|weg|laan|plein|straße|strasse|gasse|platz|kade)\s+\d{1,4}[a-z]?)(?:,\s*\d{4,5})?(?:,?\s*[\p{Lu}][\p{L}-]+(?:\s+[\p{Lu}][\p{L}-]+)?)?/u;

/** A street address, as written. */
export function findWhere(text: string): string | null {
  return STREET.exec(text)?.[0].replace(/\s+/g, " ").trim() ?? null;
}

// Whole words by Unicode letters, as `\b` finds no edge after the š of "možeš".
const ASKING = /(?<![\p{L}\p{N}])(you|your|can|could|would|will|please|li|možeš|možete|mozes|mozete|molim|trebate|trebaš|da li)(?![\p{L}\p{N}])/iu;

/** Questions put to the person, and their "please"s: at most three, in order. */
export function findAsks(text: string): string[] {
  // A line break ends a sentence too: a line that ends in a link has no full stop.
  const sentences = text
    .split(/\n+/)
    .flatMap((line) => line.replace(/\s+/g, " ").split(/(?<=[.?!])\s+(?=[\p{Lu}"„“(])/u))
    .map((s) => s.trim());
  return sentences
    .filter((s) => s.length >= 12 && s.length <= 220 && ((s.endsWith("?") && ASKING.test(s)) || /^(please|molim)\b/i.test(s)))
    .slice(0, 3);
}

const CODE_WORDS =
  /\b(code|kod|pin|booking|reservation|rezervacij\w*|reference|ref\.?|order|narudžb\w*|tracking|confirmation|potvrd\w*|invoice|račun\w*|ticket)\b(?:\s+(?:number|no\.?|nr\.?|id|code|broj|kod|reference|ref\.?|is|je|:))*\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{3,24})\b/giu;
const LABELS: [RegExp, string][] = [
  [/^(booking|reservation|rezerv)/i, "Booking"], [/^(order|narudž)/i, "Order"], [/^tracking/i, "Tracking"],
  [/^(confirmation|potvrd)/i, "Confirmation"], [/^(invoice|račun)/i, "Invoice"], [/^ticket/i, "Ticket"],
  [/^(reference|ref)/i, "Reference"], [/^pin/i, "PIN"],
];

/** Codes to copy: booking and order numbers, tracking numbers, sign-in codes. */
export function findCodes(text: string): Code[] {
  const out: Code[] = [];
  for (const m of text.matchAll(CODE_WORDS)) {
    const value = m[2];
    // A code has a digit and no small letters; years and times are not codes.
    if (!/\d/.test(value) || /[a-z]/.test(value) || /^(19|20)\d\d$/.test(value) || out.some((c) => c.value === value)) continue;
    out.push({ label: LABELS.find(([re]) => re.test(m[1]))?.[1] ?? "Code", value });
    if (out.length === 3) break;
  }
  return out;
}

const NOT_A_LINK = /unsubscribe|odjav|preferences|manage your|view (it )?in (your )?browser|web version|privacy|terms/i;
const SOCIAL = /(^|\.)(facebook|twitter|x|instagram|linkedin|youtube|tiktok|pinterest)\.com$/i;

/** An address without what only tracks the click (utm_…, ref, fbclid), for telling two links apart. */
function plainUrl(url: URL): string {
  const u = new URL(url);
  for (const k of [...u.searchParams.keys()]) if (/^(utm_|mc_|ref$|fbclid$|gclid$|_hs)/i.test(k)) u.searchParams.delete(k);
  u.hash = "";
  return u.toString().replace(/\/$/, "");
}

/** The links worth opening: each says what it is (not "Read more" or "Add to Reader", not a picture with no words,
 * not the footer's unsubscribe, privacy or social links), each once by its words and by its address. */
export function findLinks(html: string | null, text: string, limit = 6): Link[] {
  const out: Link[] = [];
  const seen = new Set<string>();
  const fromHtml = !!html;
  const add = (href: string, label: string, repeated = false) => {
    let url: URL;
    try {
      url = new URL(href);
    } catch {
      return;
    }
    if (!/^https?:$/.test(url.protocol) || SOCIAL.test(url.hostname) || NOT_A_LINK.test(label) || NOT_A_LINK.test(href)) return;
    // Mail pads its words with invisible characters (zero-width joiners, soft hyphens) around icons.
    // biome-ignore lint/suspicious/noMisleadingCharacterClass: each invisible character goes on its own, the combining one too
    const words = label.replace(/[\u00ad\u034f\u200b-\u200f\u2060\ufeff]/g, "").replace(/\s+/g, " ").trim();
    if (repeated || ACTION_WORDS.test(words)) return;
    // In HTML mail, a link whose words are an address is a picture's or a raw one: it says nothing more.
    if (fromHtml && !/\s/.test(words) && /[./]/.test(words)) return;
    const host = url.hostname.replace(/^www\./, "");
    const shown = words && words !== href && words.length <= 90 ? words : host + url.pathname.replace(/\/$/, "");
    const plain = plainUrl(url);
    if (seen.has(plain) || seen.has(shown.toLowerCase())) return;
    seen.add(plain).add(shown.toLowerCase());
    out.push({ text: shown, href, host });
  };
  if (html) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const anchors = [...doc.querySelectorAll("a[href]")].map((a) => ({
      href: a.getAttribute("href")!,
      // A picture link's alt text stands in for its words; one with neither says nothing.
      label: (a.textContent?.trim() || a.querySelector("img")?.getAttribute("alt") || "").replace(/\s+/g, " "),
    }));
    // Words used for links to different places ("Add article to Reader" under every article) name none of them.
    const places = new Map<string, Set<string>>();
    for (const a of anchors) {
      let place = a.href;
      try {
        place = plainUrl(new URL(a.href));
      } catch {
        // Not an address; counted as written.
      }
      const key = a.label.toLowerCase();
      places.set(key, (places.get(key) ?? new Set()).add(place));
    }
    for (const a of anchors) {
      if (a.label) add(a.href, a.label, (places.get(a.label.toLowerCase())?.size ?? 0) > 1);
      if (out.length >= limit) return out;
    }
    return out;
  }
  // Addresses written out in the words, linked or not.
  for (const m of text.matchAll(/https?:\/\/[^\s<>"')\]]+/g)) {
    if (out.length >= limit) break;
    add(m[0].replace(/[.,;:]$/, ""), "");
  }
  return out;
}

/** Everything the column shows for one message. `text` is its new words only (no quote, no signature). */
export function factsOf(text: string, html: string | null, sentSeconds: number, linkLimit = 6): Facts {
  return {
    when: findWhen(text, sentSeconds, Date.now() / 1000),
    where: findWhere(text),
    asks: findAsks(text),
    codes: findCodes(text),
    links: findLinks(html, text, linkLimit),
  };
}

// A sign-in code (idea 114): a word that says what it is ("verification code", "kod za prijavu") and a short
// number near it. Kept to what such mail says, so an order number or a price is not offered to copy. The engine
// has the same rules for notifications (`tern_core::otp`); keep the two alike.
const OTP_KIND =
  /(verif|security|one[- ]?time|sign[- ]?in|log[- ]?in|confirm|two[- ]factor|2fa|authenticat|access code|your code|jednokrat|verifikac|sigurnosn|prijav|potvrd|vaš kod|tvoj kod)/i;
const OTP_WORD = /(?<![\p{L}\p{N}])(code|kod|otp|passcode|pin|šifr\p{L}*|lozink\p{L}*)(?![\p{L}\p{N}])/iu;
const OTP_VALUE = /(?<![\p{L}\p{N}-])(?:[A-Z]{1,3}-)?(\d{3} ?\d{3}|\d{4,8})(?![\p{L}\p{N}]|-\d)/gu;

/** The one-time code in a subject and opening, or null. */
export function oneTimeCode(text: string): string | null {
  const word = OTP_WORD.exec(text);
  if (!word || !OTP_KIND.test(text)) return null;
  let best: { value: string; gap: number } | null = null;
  for (const m of text.matchAll(OTP_VALUE)) {
    const value = m[1].replace(" ", "");
    if (value.length === 4 && /^(19|20)\d\d$/.test(value)) continue;
    // Prices and times sit beside a currency or a colon; a code stands alone.
    const before = text.slice(Math.max(0, m.index! - 2), m.index!);
    const after = text.slice(m.index! + m[0].length, m.index! + m[0].length + 2);
    if (/[:.,]$/.test(before) || /[$€£]$/.test(before.trim()) || /^[:.,]\d|^\s?(€|eur|usd|km|kn)/i.test(after)) continue;
    const gap = Math.abs(m.index! - word.index);
    if (!best || gap < best.gap) best = { value, gap };
  }
  return best && best.gap <= 160 ? best.value : null;
}
