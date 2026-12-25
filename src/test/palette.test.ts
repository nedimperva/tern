import { describe, expect, it } from "vitest";
import { type Command, firstLit, ranked, starting } from "../palette";

const commands: Command[] = [
  { name: "Next conversation", keys: "J", group: "Moving around" },
  { name: "Done", keys: "E", also: "archive", group: "Actions" },
  { name: "Move to Trash", keys: "#", also: "delete remove bin", careful: true, group: "Actions" },
  { name: "Block Priya Nair", careful: true, group: "Actions" },
  { name: "Waiting for a reply", detail: "what you asked and nobody answered", keys: "G then W", group: "Go to" },
  { name: "Go to Sent", keys: "G then T", group: "Go to" },
  { name: "Settings", group: "Settings" },
  { name: "Who fills your inbox", group: "Settings" },
];
const priya: Command[] = [
  { group: "People", name: "Priya Nair", detail: "All mail with Priya, 14" },
  { group: "Mail", name: "Lease renewal" },
];
const names = (rows: { c: Command }[]) => rows.map((m) => m.c.name);

describe("the palette with words typed", () => {
  it("puts people and mail before what only mentions them, and never lights a block", () => {
    const rows = ranked(commands, priya, "priya", []);
    expect(names(rows)).toEqual(["Priya Nair", "Lease renewal", "Block Priya Nair"]);
    expect(rows.map((m) => m.group)).toEqual(["People", "Mail", "Commands"]);
    expect(firstLit(rows)).toBe(0);
    expect(firstLit(ranked(commands, [], "priya", []))).toBe(-1);
  });
  it("keeps a command that starts with the words ahead of a person", () => {
    const seth = [{ group: "People", name: "Seth Oduya" }];
    expect(names(ranked(commands, seth, "set", []))).toEqual(["Settings", "Seth Oduya"]);
  });
  it("finds a command by its other words, without marking letters it does not have", () => {
    const [done] = ranked(commands, [], "archive", []);
    expect(done.c.name).toBe("Done");
    expect(done.at).toEqual([]);
    expect(done.c.detail).toBe("archive");
    expect(names(ranked(commands, [], "delete", []))).toEqual(["Move to Trash"]);
    expect(names(ranked(commands, [], "nobody", []))).toEqual(["Waiting for a reply"]);
  });
});

describe("the palette before anything is typed", () => {
  it("starts with the mail in hand, then the last three, and ends with moving around", () => {
    const first = [{ name: "Done", keys: "E", group: "This conversation" }];
    const rows = starting(first, commands, ["Go to Sent", "Block Priya Nair", "Done"]);
    expect(names(rows)).toEqual(["Done", "Go to Sent", "Waiting for a reply", "Move to Trash", "Block Priya Nair", "Settings", "Who fills your inbox", "Next conversation"]);
    expect([...new Set(rows.map((m) => m.group))]).toEqual(["This conversation", "Recent", "Go to", "Actions", "Settings", "Moving around"]);
  });
  it("says only the place under Go to", () => {
    expect(names(starting([], commands, []))).toContain("Sent");
  });
});
