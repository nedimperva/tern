// @vitest-environment jsdom
import { expect, test } from "vitest";
import type { MessageRow, ThreadRow } from "../api";
import { asRow } from "../app/rows";
import { comingIn, type Source } from "../coming";
import { needsIn, restSaid } from "../needs";

// Thursday, 17 December 2026, 9:00.
const now = new Date(2026, 11, 17, 9).getTime() / 1000;
const mine = (a: string) => a === "me@example.com";
let id = 0;
const mail = (from: string, subject: string, text: string, extra: Partial<MessageRow> & { ago?: number; invite?: string } = {}): Source => {
  id++;
  const { ago = 3600, invite, ...row } = extra;
  const addr = row.fromAddr ?? `${from.toLowerCase().replace(/\s/g, ".")}@example.com`;
  return { row: { id, accountId: 1, threadId: `t${id}`, subject, fromName: from, fromAddr: addr, date: now - ago, snippet: "", hasAttachments: false, seen: true, flagged: false, folderId: 1, ...row }, text, mine: mine(addr), invite };
};
const read = (list: Source[], done: string[] = []) => {
  const newest = new Map<string, ThreadRow>();
  for (const m of list) if (!newest.has(m.row.threadId)) newest.set(m.row.threadId, asRow(m.row));
  const candidates = [...newest.values()].filter((r) => !mine(r.fromAddr));
  return needsIn(candidates, list, comingIn(list, mine, new Set(done), now), mine, new Set(done), now);
};
const invitation = (day: string) =>
  ["BEGIN:VCALENDAR", "METHOD:REQUEST", "BEGIN:VEVENT", "UID:r@example.com", "SUMMARY:Design review", `DTSTART:${day}T140000`, `DTEND:${day}T150000`, "ORGANIZER:mailto:samir@example.com", "ATTENDEE:mailto:me@example.com", "END:VEVENT", "END:VCALENDAR"].join("\r\n");

test("a question, an invitation and a bill due tomorrow need the person; the rest asks nothing", () => {
  const got = read([
    mail("Priya Nair", "Lease renewal", "They need our answer by Friday. Are you happy with the new notice period?"),
    mail("Samir Haddad", "Design review", "Please see the invitation.", { invite: invitation("20261221") }),
    mail("Cloud Host", "Invoice CH-1142", "Your invoice CH-1142 is ready.\nAmount due: €19.00\nDue date: 18 December 2026"),
    mail("Cloud Host", "Invoice CH-1143", "Your invoice CH-1143 is ready.\nAmount due: €19.00\nDue date: 28 December 2026"),
    mail("Corner Coffee", "Your receipt", "Order number: CC-88231\nTotal: €11.00\nWas everything to your liking? Can you leave a review?"),
    mail("Code Forge", "Your sign-in code", "Your verification code is 482913. Can you not see it? Ask for another.", { fromAddr: "hello@codeforge.example" }),
    mail("Ada Lovelace", "Notes", "Here are the notes. Thanks!"),
  ]);
  expect(got.list.map((n) => [n.row.fromName, n.kind])).toEqual([["Priya Nair", "ask"], ["Samir Haddad", "invite"], ["Cloud Host", "bill"]]);
  expect(got.list[0].why).toBe("Are you happy with the new notice period?");
  expect(got.list[1].why).toMatch(/^Invitation, Mon .*, not answered$/);
  expect(got.list[2].why).toMatch(/due tomorrow$/);
  expect(restSaid(got)).toBe("4 others came in and ask nothing: invoices, receipts, sign-in codes. They are in the inbox.");
});

test("an answered or ticked question no longer needs anything, a second one does", () => {
  const first = mail("Ana Rossi", "Keys", "Can you bring the keys?", { threadId: "k", ago: 7200 });
  const answer = mail("Me", "Re: Keys", "Yes.", { threadId: "k", ago: 5400, fromAddr: "me@example.com" });
  const thanks = mail("Ana Rossi", "Re: Keys", "Great, thank you!", { threadId: "k", ago: 3600 });
  expect(read([first]).list).toHaveLength(1);
  expect(read([thanks, answer, first]).list).toEqual([]);
  const again = mail("Ana Rossi", "Re: Keys", "And could you bring the badge too?", { threadId: "k", ago: 1800 });
  const open = read([again, thanks, answer, first]);
  expect(open.list.map((n) => n.why)).toEqual(["And could you bring the badge too?"]);
});

test("what asks nothing is said in one line", () => {
  expect(restSaid(read([mail("Ada Lovelace", "Notes", "Here are the notes.")]))).toBe("One other came in and asks nothing. It is in the inbox.");
  expect(restSaid({ list: [], rest: 0, kinds: [] })).toBe("");
});
