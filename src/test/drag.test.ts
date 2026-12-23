// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import type { Folder, ThreadRow } from "../api";
import { dropOn } from "../app/drag";
import { setFolders } from "../app/state";

// jsdom has no matchMedia, which the settings read as they load.
vi.hoisted(() => {
  window.matchMedia = (() => ({ matches: false, addEventListener: () => {} })) as unknown as typeof window.matchMedia;
});

// What the drops run is tested where it lives; here only what they say.
vi.mock("../app/actions", () => ({ act: vi.fn(), label: vi.fn(), shelve: vi.fn() }));
vi.mock("../components/Rail", () => ({ ROLE_NAMES: { trash: "Trash", sent: "Sent", inbox: "Inbox" } }));

const folder = (id: number, role: string, name: string, accountId = 1) => ({ id, accountId, name, role }) as Folder;
const row = (id: number, folderId: number, accountId = 1) => ({ id, threadId: `t${id}`, folderId, accountId }) as ThreadRow;
const says = (place: string, hit: ThreadRow[]) => {
  const d = dropOn(place, hit);
  return typeof d === "string" ? `no: ${d}` : d.says;
};

beforeEach(() => {
  setFolders([folder(1, "inbox", "INBOX"), folder(2, "user", "Clients"), folder(3, "label", "Work"), folder(4, "sent", "Sent"), folder(5, "user", "Theirs", 2), folder(6, "trash", "Trash")]);
});

test("the card says what letting go does", () => {
  expect(says("2", [row(1, 1)])).toBe("Move to Clients");
  expect(says("2", [row(1, 1), row(2, 1)])).toBe("Move 2 conversations to Clients");
  expect(says("3", [row(1, 1)])).toBe("Label Work");
  expect(says("snoozed", [row(1, 1)])).toBe("Snooze");
  expect(says("inbox", [row(1, 2)])).toBe("Move to the inbox");
  expect(says("6", [row(1, 1)])).toBe("Move to Trash");
});

test("and why it does nothing: the same place, Sent, or another account's folder", () => {
  expect(says("2", [row(1, 2)])).toBe("no: Already here");
  expect(says("inbox", [row(1, 1)])).toBe("no: Already here");
  expect(says("4", [row(1, 1)])).toBe("no: Not here");
  expect(says("5", [row(1, 1), row(2, 1)])).toBe("no: Another account's folder");
});
