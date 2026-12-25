import { expect, test } from "vitest";
import type { Rule } from "../api";
import { commonWord, ruleBeside, ruleSays, rulesFor } from "../rules";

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

test("a sender's rule is said beside them", () => {
  const shop = { accountId: 1, fromName: "Corner Coffee", fromAddr: "hello@corner-coffee.example" };
  const rule = { id: 1, accountId: 1, from: "@corner-coffee.example", subject: "", to: "", attachment: false, place: { folder: "Receipts" }, read: true, star: false, created: 0 };
  expect(rulesFor([rule, { ...rule, from: "" }, { ...rule, accountId: 2 }, { ...rule, from: "ada@example.com" }], shop)).toEqual([rule]);
  expect(ruleBeside(rule, "Receipts", shop)).toBe("A rule files its mail under Receipts, marked read.");
  expect(ruleBeside({ ...rule, subject: "receipt", place: "archive", star: true }, "", shop)).toBe("A rule sends its mail with “receipt” in the subject to the archive, marked read and starred.");
  expect(ruleBeside({ ...rule, place: "inbox" }, "", { fromName: "Ada Lovelace", fromAddr: "ada@example.com" })).toBe("A rule marks their mail read.");
});
