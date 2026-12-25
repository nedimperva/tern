// @vitest-environment jsdom
import { expect, test } from "vitest";
import type { MessageRow } from "../api";
import { around, bareSubject, billIn, clashes, comingDays, comingIn, nextDays, shortName, type Source } from "../coming";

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

test("a deadline stands on its own day, with the question it is for, and the other day keeps its line", () => {
  const got = read([mail("Lease renewal", "They need our answer by Thursday. Are you happy with the new notice period?\n\nThe lease itself starts on 1 January.", { fromName: "Priya Nair" })]);
  expect(got.map((c) => [c.kind, on(c.at), c.what])).toEqual([
    ["yours", "Thu Dec 24 2026", "Are you happy with the new notice period?"],
    ["plan", "Fri Jan 01 2027", "Lease renewal"],
  ]);
  const plain = read([mail("Lease renewal", "They need our answer by Thursday.", { fromName: "Priya Nair" })]);
  expect(plain.map((c) => [c.kind, c.what, c.from])).toEqual([["yours", "They need our answer by Thursday.", "Priya, Lease renewal"]]);
  // It is not the person's to do.
  expect(read([mail("Parcel", "It arrives by Thursday.")])).toEqual([]);
});

test("an answer takes the question out of the days ahead", () => {
  const asked = mail("Keys", "Can you bring the keys by Thursday?", { threadId: "k", days: 1 });
  expect(read([asked])).toHaveLength(1);
  expect(read([mail("Re: Keys", "Yes.", { threadId: "k", fromAddr: "me@example.com", days: 0 }), asked])).toEqual([]);
});

test("a bill to pay says its day and how much; a receipt does not", () => {
  const sent = now - 86_400;
  const bill = billIn("Invoice INV-7", "Your invoice INV-7 is ready.\nAmount due: $19.00\nDue date: 24 December 2026", sent, false, now);
  expect(bill && on(bill.at)).toBe("Thu Dec 24 2026");
  expect(bill?.amount).toContain("19");
  expect(billIn("Your receipt", "Order number: CC-88231\nTotal: €11.00\nPaid on 24 December 2026.", sent, false, now)).toBeNull();
});

test("two things at the same time are found", () => {
  const got = read([mail("Offsite", "The offsite is on 28 December, 10:00 to 16:00."), mail("Review", "Design review on 28 December at 14:00."), mail("Dinner", "Dinner on 28 December at 19:00.")]);
  const [offsite, review, dinner] = got;
  expect(clashes(offsite, got).map((c) => c.what)).toEqual(["Review"]);
  expect(clashes(review, got).map((c) => c.what)).toEqual(["Offsite"]);
  expect(clashes(dinner, got)).toEqual([]);
});

test("the morning's next days: a line a day, for today and the four after it", () => {
  const got = nextDays(
    read([
      mail("Budget", "Hello. Can you send me the numbers by Wednesday?", { fromName: "Priya Nair", fromAddr: "priya@example.com" }),
      mail("Trip", "Hello. Can you book the hotel by Wednesday?", { fromName: "Tomas Vega", fromAddr: "tomas@example.com" }),
      mail("Invoice INV-2026-1142", "Your invoice INV-2026-1142 is ready.\nAmount due: €19.00\nDue date: 24 December 2026", { fromName: "Cloud Host", fromAddr: "hello@cloud-host.example" }),
      mail("January offsite", "The offsite is set for Friday 1 January, 10:00 to 16:00."),
    ]),
    now * 1000,
  );
  expect(got.map((d) => [d.what, d.under, d.when])).toEqual([
    ["Answer Priya, then Tomas", "Two things tomorrow", "tomorrow"],
    ["Cloud Host, €19.00 due", "Invoice INV-2026-1142", "Thursday"],
  ]);
});

test("a name short enough for the middle of a line", () => {
  expect(shortName({ kind: "plan", what: "Offsite on Monday: the plan for the day" })).toBe("Offsite");
  expect(shortName({ kind: "booking", what: "Your tickets: Bergen to Oslo" })).toBe("Bergen to Oslo");
});
