// @vitest-environment jsdom
import { expect, test } from "vitest";
import type { MessageRow } from "../api";
import { around, bareSubject, comingDays, comingIn, type Source } from "../coming";

// Tuesday, 22 December 2026, 9:00.
const now = new Date(2026, 11, 22, 9).getTime() / 1000;
const mine = (a: string) => a === "me@example.com";
let id = 0;
const mail = (subject: string, text: string, extra: Partial<MessageRow> & { days?: number } = {}): Source => {
  id++;
  const { days = 1, ...row } = extra;
  const from = row.fromAddr ?? "ada@example.com";
  return { row: { id, accountId: 1, threadId: `t${id}`, subject, fromName: "Ada Lovelace", fromAddr: from, date: now - days * 86_400, snippet: "", hasAttachments: false, ...row } as MessageRow, text, mine: mine(from) };
};
const read = (list: Source[], skip: string[] = []) => comingIn(list, mine, new Set(skip), now);
const on = (seconds: number) => new Date(seconds * 1000).toDateString();

test("a plan carries its time, its place, its sentence and what is owed for it", () => {
  const [c, ...rest] = read([mail("Re: January offsite", "Morning all. The offsite is set for Friday 1 January, 10:00 to 16:00, at Studio 4, Keizersgracht 120. Can you bring the Q3 deck?")]);
  expect(rest).toEqual([]);
  expect(c).toMatchObject({ kind: "plan", what: "January offsite", from: "Ada Lovelace", allDay: false });
  expect(on(c.at)).toBe("Fri Jan 01 2027");
  expect(c.where).toContain("Keizersgracht 120");
  expect(c.read.said).toMatch(/^The offsite is set for .*120\.$/);
  expect(c.owed.map((p) => p.text)).toEqual(["Can you bring the Q3 deck?"]);
});

test("bills say when they are due, bookings when they are, plans that renew when they do", () => {
  const got = read([
    mail("Invoice INV-2026-1142", "Your invoice INV-2026-1142 is ready.\nAmount due: $19.00\nDue date: 24 December 2026", { fromName: "Cloud Host" }),
    mail("Your tickets: Sarajevo to Mostar", "Booking reference: RX4K9Q\nTotal paid: 24,00 KM\nTravel date: 7 January 2027 at 16:46", { fromName: "Rail Example" }),
    mail("Your subscription renewal", "Your plan renews on 15 January 2027.\nTotal: $19.00", { fromName: "Cloud Host" }),
    mail("Invoice INV-9", "Invoice INV-9\nAmount due: $19.00\nDue date: 1 December 2026", { days: 40 }),
  ]);
  expect(got.map((c) => [c.kind, on(c.at), c.amount !== null])).toEqual([
    ["bill", "Thu Dec 24 2026", true],
    ["booking", "Thu Jan 07 2027", false],
    ["renewal", "Fri Jan 15 2027", true],
  ]);
  expect(got[1].from).toBe("Rail Example, booking RX4K9Q");
});

test("promises with a day, both ways; the past, the ticked and the left out are not there", () => {
  const list = [
    mail("Numbers", "Hello, I'll send the final sheet by Friday."),
    mail("Notes", "Hi Alan, I'll send them tomorrow.", { fromAddr: "me@example.com", days: 0 }),
    mail("Old", "Hello, I'll send it by Friday.", { days: 20 }),
  ];
  const got = read(list);
  expect(got.map((c) => [c.kind, on(c.at), c.from])).toEqual([
    ["yours", "Wed Dec 23 2026", "You said you would, Notes"],
    ["theirs", "Fri Dec 25 2026", "Ada said they would, Numbers"],
  ]);
  expect(read(list, [got[0].key]).map((c) => c.kind)).toEqual(["theirs"]);
});

test("a conversation's newest day replaces the one before", () => {
  const got = read([mail("Re: Lunch", "Let's make it 30 December at 13:00.", { threadId: "x" }), mail("Lunch", "Lunch on 29 December at 12:30?", { threadId: "x", days: 2 })]);
  expect(got.map((c) => on(c.at))).toEqual(["Wed Dec 30 2026"]);
});

test("days group under their month once it is a later one", () => {
  const days = comingDays(read([mail("a", "See you 24 December 2026."), mail("b", "See you 1 January 2027."), mail("c", "See you 1 January 2027."), mail("d", "See you 9 January 2027.")]), new Date(now * 1000));
  expect(days.map((d) => [d.month === null, d.rows.length])).toEqual([[true, 1], [false, 2], [true, 1]]);
});

test("the sentence is cut at its ends, the subject loses its Re:", () => {
  const text = "One. Two is here on Friday. Three.";
  expect(around(text, text.indexOf("Friday"), 6)).toEqual({ before: "One.", said: "Two is here on Friday.", after: "Three." });
  expect(bareSubject("Re: FW: Hello")).toBe("Hello");
});

test("an invitation says its own day, until it is called off or declined", () => {
  const ics = (method: string) => `BEGIN:VCALENDAR\nMETHOD:${method}\nBEGIN:VEVENT\nUID:e1\nDTSTART:20270107T140000\nDTEND:20270107T150000\nSUMMARY:Design review\nLOCATION:Studio 4\nEND:VEVENT\nEND:VCALENDAR`;
  const asked = { ...mail("Invitation: Design review", "Does it still work? See you 9 January 2027.", { days: 2 }), invite: ics("REQUEST") };
  const with_ = (list: Source[], answer?: "yes" | "no") => comingIn(list, mine, new Set(), now, new Map(answer ? [["1:e1", answer]] : []));
  const [c, ...rest] = with_([asked]);
  expect(rest).toEqual([]);
  expect(c).toMatchObject({ kind: "plan", what: "Design review", where: "Studio 4", from: "Ada Lovelace, not answered" });
  expect(on(c.at)).toBe("Thu Jan 07 2027");
  expect(with_([asked], "yes")[0].from).toBe("Ada Lovelace");
  expect(with_([asked], "no")).toEqual([]);
  expect(with_([{ ...mail("Cancelled", "Sorry"), invite: ics("CANCEL") }, asked])).toEqual([]);
});
