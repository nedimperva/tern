import { expect, test } from "vitest";
import { type MenuItem, menuLines } from "../app/menu";
import { underHeading, waitedFor } from "../listDays";

const item = (name: string, sub?: string): MenuItem => ({ name, sub, run: () => {} });

test("the menu shows the everyday items and folds the rest into submenus, in one order", () => {
  const lines = menuLines([item("Add a note", "More"), item("Reply"), item("Reading view", "View"), item("Star")]);
  expect(lines.map((l) => l.name)).toEqual(["Reply", "Star", "View", "More"]);
  expect(lines[2].held?.map((i) => i.name)).toEqual(["Reading view"]);
});

test("a menu without everyday items shows its few at once", () => {
  const lines = menuLines([item("Reading view", "View"), item("Block", "Sender")]);
  expect(lines.map((l) => l.name)).toEqual(["Reading view", "Block"]);
  expect(lines.every((l) => l.item)).toBe(true);
});

test("under a day's heading a date is the time; older mail keeps its date", () => {
  const now = new Date(2026, 11, 22, 10, 0).getTime();
  const at = (...d: [number, number, number, number, number]) => new Date(...d).getTime() / 1000;
  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const yesterday = at(2026, 11, 21, 22, 47);
  expect(underHeading(yesterday, now)).toBe(time.format(new Date(yesterday * 1000)));
  expect(underHeading(at(2026, 11, 1, 9, 5), now)).not.toContain("05");
});

test("how long mail has waited, in the largest unit that says it", () => {
  const now = new Date(2026, 11, 22, 10, 0).getTime();
  const ago = (days: number) => waitedFor(now / 1000 - days * 86_400, now);
  expect([3, 13, 14, 59, 60, 800].map(ago)).toEqual(["3 days", "13 days", "2 weeks", "8 weeks", "2 months", "2 years"]);
});
