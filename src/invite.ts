// Invitations in mail (docs/design/ui.md §4.2e): reads the calendar part (iCalendar, RFC 5545) and writes the answer
// to it (RFC 5546, a REPLY the organiser's calendar takes in). No calendar account is involved. The text is the
// sender's, so everything here ends up as plain text on the screen. Plain functions, tested in
// src/test/invite.test.ts.

export type Answer = "yes" | "maybe" | "no";
export type Guest = { email: string; name: string; state: Answer | null };
export type Invite = {
  /** request asks for an answer; publish only tells; cancel calls it off; reply is somebody's answer. */
  method: "request" | "publish" | "cancel" | "reply";
  uid: string;
  sequence: number;
  what: string;
  /** Unix seconds; `end` is null when it says none. An all-day event runs from midnight here. */
  at: number;
  end: number | null;
  allDay: boolean;
  where: string;
  /** "Every week", or null for once. */
  repeats: string | null;
  organizer: Guest | null;
  guests: Guest[];
  /** Lines the answer repeats as they came. */
  raw: { zones: string[]; lines: string[] };
};

type Line = { name: string; params: Record<string, string>; value: string; raw: string };

/** One line of the file, its parameters unquoted. */
function read(raw: string): Line | null {
  let quoted = false;
  let colon = -1;
  const cuts: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === ";") cuts.push(i);
    else if (!quoted && c === ":") {
      colon = i;
      break;
    }
  }
  if (colon < 0) return null;
  const parts = [...cuts, colon].map((end, i) => raw.slice(i ? cuts[i - 1] + 1 : 0, end));
  const params: Record<string, string> = {};
  for (const p of parts.slice(1)) {
    const eq = p.indexOf("=");
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name: parts[0].toUpperCase(), params, value: raw.slice(colon + 1), raw };
}

const plain = (s: string) => s.replace(/\\([nN,;\\])/g, (_, c) => (c === "n" || c === "N" ? "\n" : c)).trim();
const oneLine = (s: string) => plain(s).replace(/\s*\n\s*/g, ", ").replace(/\s+/g, " ");

type Clock = { y: number; mo: number; d: number; h: number; mi: number; s: number };
const asUtc = (c: Clock) => Date.UTC(c.y, c.mo - 1, c.d, c.h, c.mi, c.s) / 1000;

/** A wall clock in a named zone, as Unix seconds. Null when the system does not know the name (Outlook's). */
function inZone(c: Clock, zone: string): number | null {
  try {
    const f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    const wall = asUtc(c);
    const offset = (at: number) => {
      const p = Object.fromEntries(f.formatToParts(new Date(at * 1000)).map((x) => [x.type, Number(x.value)]));
      return asUtc({ y: p.year, mo: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second }) - at;
    };
    // Twice: the first guess can stand on the other side of a clock change.
    const guess = wall - offset(wall);
    return wall - offset(guess);
  } catch {
    return null;
  }
}

/** Days of the month a yearly rule names ("last Sunday of March"). */
function onset(year: number, start: Clock, rule: string): number {
  const month = Number(/BYMONTH=(\d+)/.exec(rule)?.[1] ?? start.mo);
  const by = /BYDAY=([+-]?\d)?(SU|MO|TU|WE|TH|FR|SA)/.exec(rule);
  let day = start.d;
  if (by) {
    const week = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"].indexOf(by[2]);
    const n = Number(by[1] ?? 1);
    if (n > 0) {
      const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
      day = 1 + ((week - first + 7) % 7) + (n - 1) * 7;
    } else {
      const last = new Date(Date.UTC(year, month, 0));
      day = last.getUTCDate() - ((last.getUTCDay() - week + 7) % 7) + (n + 1) * 7;
    }
  }
  return asUtc({ ...start, y: year, mo: month, d: day });
}

/** A wall clock by the file's own description of its zone (VTIMEZONE), for names only Outlook knows. */
function byRules(c: Clock, zone: string[]): number | null {
  const wall = asUtc(c);
  let best: { at: number; to: number } | null = null;
  let part: { start?: Clock; rule: string; to?: number } | null = null;
  for (const raw of zone) {
    const l = read(raw);
    if (!l) continue;
    if (l.name === "BEGIN" && /STANDARD|DAYLIGHT/.test(l.value)) part = { rule: "" };
    else if (part && l.name === "DTSTART") part.start = clock(l.value)?.c;
    else if (part && l.name === "RRULE") part.rule = l.value;
    else if (part && l.name === "TZOFFSETTO") {
      const m = /^([+-])(\d\d)(\d\d)/.exec(l.value);
      if (m) part.to = (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 3600 + Number(m[3]) * 60);
    } else if (part?.start && part.to != null && l.name === "END" && /STANDARD|DAYLIGHT/.test(l.value)) {
      for (const at of part.rule ? [onset(c.y - 1, part.start, part.rule), onset(c.y, part.start, part.rule)] : [asUtc(part.start)])
        if (at <= wall && (!best || at > best.at)) best = { at, to: part.to };
      best ??= { at: Number.NEGATIVE_INFINITY, to: part.to };
      part = null;
    }
  }
  return best && wall - best.to;
}

function clock(value: string): { c: Clock; day: boolean; utc: boolean } | null {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  return { c: { y: +m[1], mo: +m[2], d: +m[3], h: +(m[4] ?? 0), mi: +(m[5] ?? 0), s: +(m[6] ?? 0) }, day: !m[4], utc: !!m[7] };
}

function moment(line: Line, zones: Map<string, string[]>): { at: number; day: boolean } | null {
  const t = clock(line.value);
  if (!t) return null;
  const { c } = t;
  const here = new Date(c.y, c.mo - 1, c.d, c.h, c.mi, c.s).getTime() / 1000;
  if (t.day) return { at: here, day: true };
  if (t.utc) return { at: asUtc(c), day: false };
  const zone = line.params.TZID;
  if (!zone) return { at: here, day: false };
  // Some send the Olson name behind a prefix: /citadel.org/20210210_1/Europe/Sarajevo.
  const known = /[A-Z]\w+\/[A-Z][\w+-]*(?:\/\w+)?$/.exec(zone)?.[0] ?? zone;
  return { at: inZone(c, known) ?? byRules(c, zones.get(zone) ?? []) ?? here, day: false };
}

/** "P1DT2H30M" in seconds. */
function lasting(value: string): number {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  return m ? +(m[1] ?? 0) * 604_800 + +(m[2] ?? 0) * 86_400 + +(m[3] ?? 0) * 3600 + +(m[4] ?? 0) * 60 + +(m[5] ?? 0) : 0;
}

const EVERY: Record<string, [string, string]> = { DAILY: ["day", "days"], WEEKLY: ["week", "weeks"], MONTHLY: ["month", "months"], YEARLY: ["year", "years"] };
function repeating(rule: string | undefined): string | null {
  const unit = EVERY[/FREQ=(\w+)/.exec(rule ?? "")?.[1] ?? ""];
  if (!unit) return null;
  const n = Number(/INTERVAL=(\d+)/.exec(rule!)?.[1] ?? 1);
  if (/FREQ=WEEKLY/.test(rule!) && /BYDAY=MO,TU,WE,TH,FR(;|$)/.test(rule!) && n === 1) return "Every weekday";
  return n > 1 ? `Every ${n} ${unit[1]}` : `Every ${unit[0]}`;
}

const STATES: Record<string, Answer> = { ACCEPTED: "yes", TENTATIVE: "maybe", DECLINED: "no" };
function guest(l: Line): Guest | null {
  const email = l.value.replace(/^mailto:/i, "").trim();
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) return null;
  const name = plain(l.params.CN ?? "");
  return { email, name: name.toLowerCase() === email.toLowerCase() ? "" : name, state: STATES[(l.params.PARTSTAT ?? "").toUpperCase()] ?? null };
}

/** The event a calendar part is about, or null when there is none to show. */
export function readInvite(text: string | null | undefined): Invite | null {
  if (!text) return null;
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const zones = new Map<string, string[]>();
  const zoneLines: string[] = [];
  const events: string[][] = [];
  let method = "";
  let zone: string[] | null = null;
  let event: string[] | null = null;
  // An alarm inside an event has lines of its own (DESCRIPTION, TRIGGER) that are not the event's.
  let inside = 0;
  for (const raw of lines) {
    const l = read(raw);
    if (!l) continue;
    const what = l.value.trim().toUpperCase();
    if (l.name === "BEGIN" && what === "VTIMEZONE") zone = [];
    if (zone) {
      zone.push(raw);
      if (l.name === "TZID") zones.set(l.value, zone);
      if (l.name === "END" && what === "VTIMEZONE") {
        zoneLines.push(...zone);
        zone = null;
      }
    } else if (l.name === "BEGIN" && what === "VEVENT") event = [];
    else if (l.name === "END" && what === "VEVENT") {
      if (event) events.push(event);
      event = null;
    } else if (event) {
      if (l.name === "BEGIN") inside++;
      else if (l.name === "END") inside--;
      else if (!inside) event.push(raw);
    } else if (l.name === "METHOD") method = what;
  }
  // The series itself before a change to one day of it.
  const chosen = events.find((e) => !e.some((r) => /^RECURRENCE-ID/i.test(r))) ?? events[0];
  if (!chosen) return null;
  const all = chosen.map(read).filter((l): l is Line => !!l);
  const one = (name: string) => all.find((l) => l.name === name);
  const uid = one("UID")?.value.trim();
  const start = one("DTSTART");
  const from = start && moment(start, zones);
  if (!uid || !from) return null;
  const endLine = one("DTEND");
  const till = endLine && moment(endLine, zones);
  const span = one("DURATION");
  const end = till ? till.at : span ? from.at + lasting(span.value) : null;
  const organizer = one("ORGANIZER");
  return {
    method: one("STATUS")?.value.trim().toUpperCase() === "CANCELLED" || method === "CANCEL" ? "cancel" : method === "REQUEST" ? "request" : method === "REPLY" ? "reply" : "publish",
    uid,
    sequence: Number(one("SEQUENCE")?.value) || 0,
    what: oneLine(one("SUMMARY")?.value ?? "") || "(no title)",
    at: from.at,
    end: end != null && end > from.at ? end : null,
    allDay: from.day,
    where: oneLine(one("LOCATION")?.value ?? ""),
    repeats: repeating(one("RRULE")?.value),
    organizer: organizer ? guest(organizer) : null,
    guests: all.filter((l) => l.name === "ATTENDEE").map(guest).filter((g): g is Guest => !!g),
    raw: { zones: zoneLines, lines: chosen.filter((r) => /^(UID|SEQUENCE|ORGANIZER|DTSTART|DTEND|DURATION|RECURRENCE-ID|SUMMARY)[;:]/i.test(r)) },
  };
}

/** Lines of at most 75 octets, as the format asks. */
function fold(line: string): string {
  const out: string[] = [];
  let piece = "";
  let size = 0;
  for (const c of line) {
    const n = new TextEncoder().encode(c).length;
    if (size + n > (out.length ? 74 : 75)) {
      out.push(piece);
      piece = "";
      size = 0;
    }
    piece += c;
    size += n;
  }
  return [...out, piece].join("\r\n ");
}

const PARTSTAT: Record<Answer, string> = { yes: "ACCEPTED", maybe: "TENTATIVE", no: "DECLINED" };

/** The answer as the organiser's calendar reads it. `now` in Unix seconds. */
export function answerFile(invite: Invite, me: { email: string; name: string }, answer: Answer, now: number): string {
  const stamp = new Date(now * 1000).toISOString().replace(/[-:]|\.\d+/g, "");
  const name = me.name.replace(/["\r\n]/g, "").trim();
  return [
    "BEGIN:VCALENDAR",
    "PRODID:-//Tern//Tern Mail//EN",
    "VERSION:2.0",
    "METHOD:REPLY",
    ...invite.raw.zones,
    "BEGIN:VEVENT",
    ...invite.raw.lines,
    `DTSTAMP:${stamp}`,
    `ATTENDEE;PARTSTAT=${PARTSTAT[answer]}${name ? `;CN="${name}"` : ""}:mailto:${me.email}`,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ]
    .map(fold)
    .join("\r\n");
}

/** What the mail says beside it, for people whose mail app shows only words. */
export const ANSWER_WORDS: Record<Answer, string> = { yes: "Yes, I'll be there.", maybe: "Maybe. I'll let you know.", no: "Sorry, I can't make it." };
export const ANSWER_SUBJECT: Record<Answer, string> = { yes: "Accepted", maybe: "Tentative", no: "Declined" };

/** The event's hours: "2:00–3:00 PM" where both ends share the half of the day; the last day when it runs past one. */
export function hours(i: Pick<Invite, "at" | "end" | "allDay">): string {
  const from = new Date(i.at * 1000);
  const to = i.end == null ? null : new Date((i.allDay ? i.end - 43_200 : i.end) * 1000);
  const days = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });
  const later = to && to.toDateString() !== from.toDateString() ? to : null;
  if (i.allDay) return later ? `All day, until ${days.format(later)}` : "All day";
  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  if (later) return `${time.format(from)}, until ${days.format(later)} at ${time.format(later)}`;
  return to ? time.formatRange(from, to) : time.format(from);
}
