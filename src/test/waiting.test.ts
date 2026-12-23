// @vitest-environment jsdom
import { expect, test } from "vitest";
import type { WaitingMail } from "../api";
import { askedIn, nudges, waitingGroups, waitingIn, waitingKey } from "../waiting";

const now = 1_800_000_000;
const day = 86_400;
const mail = (id: number, days: number, text: string, extra: Partial<WaitingMail> = {}) =>
  ({ id, accountId: 1, threadId: `t${id}`, date: now - days * day, text, to: [{ email: "ada@example.com", name: "Ada Lovelace" }], remind: null, ...extra }) as WaitingMail;

test("the last question is what was asked, not the quote's and not a greeting", () => {
  expect(askedIn("Hi Ada,\n\nHow are you? Can we move it? Or is Friday better?\n\nThanks")).toBe("Or is Friday better?");
  expect(askedIn("Hi,\nHow are you doing?")).toBeNull();
  expect(askedIn("Sounds good, thanks.\n\nOn Mon, Ada wrote:\n> Will you come?")).toBeNull();
  expect(askedIn("Please send me the key by post.")).toBe("Please send me the key by post.");
  expect(askedIn("Zdravo,\nMožete li potvrditi termin?")).toBe("Možete li potvrditi termin?");
});

test("only asks a day old or more wait, until they are let go; a reminder shows whatever was written", () => {
  const list = [mail(1, 3, "Who has the key?"), mail(2, 0.5, "Who has the key?"), mail(3, 3, "Thanks, bye now."), mail(4, 90, "Who has the key?"), mail(5, 90, "Thanks, bye now.", { remind: now + day }), mail(6, 3, "Are you there?", { to: [{ email: "no-reply@shop.example", name: "" }] })];
  expect(waitingIn(list, new Set(), now).map((w) => w.id)).toEqual([1, 5]);
  expect(waitingIn(list, new Set([waitingKey(list[0])]), now).map((w) => w.id)).toEqual([5]);
});

test("the longest waits lead, reminders still to ring come last", () => {
  const asked = "Who has the key?";
  const list = waitingIn([mail(1, 3, asked), mail(2, 12, asked), mail(3, 9, asked), mail(4, 2, asked, { remind: now + day }), mail(5, 5, asked, { remind: now - day })], new Set(), now);
  expect(waitingGroups(list, now).map((g) => [g.title, g.rows.map((w) => w.id)])).toEqual([
    ["More than a week", [2, 3]],
    ["This week", [5, 1]],
    ["Reminders you set", [4]],
  ]);
});

test("a nudge names the person and keeps the mail's language", () => {
  const ada = [{ email: "ada@example.com", name: "Ada Lovelace" }];
  expect(nudges(ada, "Who has the key?")[0]).toMatch(/^Hi Ada, /);
  expect(nudges(ada, "Možete li potvrditi?")[0]).toMatch(/^Zdravo Ada, /);
  expect(nudges([...ada, { email: "bo@example.com", name: "" }], "Who has the key?")[1]).toMatch(/^Hi all, /);
  expect(nudges([{ email: "bo@example.com", name: "" }], "Who has the key?")[2]).toMatch(/^Hi, /);
});
