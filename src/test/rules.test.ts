import { expect, test } from "vitest";
import type { Rule } from "../api";
import { commonWord, ruleSays } from "../rules";

test("a rule starts from the word the sender's subjects share", () => {
  expect(commonWord("Your tickets: Sarajevo to Mostar", ["Your tickets: Mostar to Sarajevo", "Your tickets: Zagreb to Ljubljana", "Seat change on your tickets"])).toBe("tickets");
  expect(commonWord("Račun za decembar", ["Račun za novembar", "Račun za oktobar"])).toBe("račun");
  expect(commonWord("Lunch on Friday", ["The second draft"])).toBe("");
  expect(commonWord("Lunch", [])).toBe("");
});

test("Settings says a rule as one line", () => {
  const rule: Rule = { id: 1, accountId: 1, from: "a@b.c", subject: "tickets", to: "", attachment: false, place: { folder: "INBOX.Travel" }, read: false, star: false, created: 0 };
  expect(ruleSays(rule, "Travel")).toBe("Mail with “tickets” in the subject goes to Travel");
  expect(ruleSays({ ...rule, subject: " ", attachment: true, place: "archive", read: true, star: true }, "")).toBe("Mail with an attachment goes to the archive, is marked read and is starred");
  expect(ruleSays({ ...rule, from: "", to: "me@b.c", attachment: true, place: "inbox", read: true }, "")).toBe("Any mail sent to me@b.c with “tickets” in the subject and an attachment is marked read");
});
