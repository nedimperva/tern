// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, type Draft, type ThreadRow } from "../api";
import { act } from "../app/actions";
import { send } from "../app/composing";
import { compose, setCompose, setOpenRow } from "../app/state";
import { toast, undo } from "../app/toast";
import { settings } from "../settings";

// The desktop bridge is replaced only at the send/undo/save boundary. The real
// compose state and toast undo queue run, without SMTP or an account.
vi.hoisted(() => {
  window.matchMedia = (() => ({ matches: false, addEventListener: () => {} })) as unknown as typeof window.matchMedia;
});
vi.mock("../components/Compose", () => ({ defaultSignature: vi.fn() }));
vi.mock("../components/RecipientField", () => ({ knownName: () => "" }));
vi.mock("../components/ConversationView", () => ({ takeQuote: vi.fn() }));
vi.mock("../app/actions", () => ({ act: vi.fn() }));
vi.mock("../app/conversation", () => ({ open: vi.fn(), shut: vi.fn() }));
vi.mock("../app/list", () => ({ load: vi.fn(), loadSignatures: vi.fn(), refresh: vi.fn() }));

const draft: Draft = { to: ["test@localhost"], subject: "Keep these words", body: "My draft" };
const original = { accountId: 1, ...draft, draftId: 42 };
const row = { id: 10, threadId: "thread", accountId: 1, folderId: 2 } as ThreadRow;
const pending = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

let clock = Date.now();
beforeEach(() => {
  vi.useFakeTimers();
  // Each test has a fresh undo window; expired toasts cannot leak between cases.
  vi.setSystemTime(clock += 60_000);
  setCompose(original);
  setOpenRow(null);
  vi.mocked(act).mockReset().mockResolvedValue([]);
  vi.spyOn(api, "send").mockResolvedValue([101]);
  vi.spyOn(api, "undo").mockResolvedValue(true);
  vi.spyOn(api, "saveDraft").mockResolvedValue(42);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("undo pressed before the queue write completes waits and restores the same draft", async () => {
  const queue = pending<number[]>();
  vi.mocked(api.send).mockReturnValueOnce(queue.promise);
  const sending = send(1, draft, false, 42);
  expect(compose()).toBeNull();
  expect(api.send).toHaveBeenCalledWith(1, draft, settings.sendDelay, 42, {});
  const undoing = undo();
  expect(api.undo).not.toHaveBeenCalled();

  queue.resolve([101]);
  await Promise.all([sending, undoing]);
  expect(api.undo).toHaveBeenCalledWith([101]);
  expect(compose()).toMatchObject({ ...original, focus: "body", unsaved: true });
});

test("a failed send restores the draft and does not leave an undo token", async () => {
  vi.mocked(api.send).mockRejectedValueOnce(new Error("queue unavailable"));
  await send(1, draft, false, 42);
  expect(compose()).toMatchObject({ ...original, unsaved: true });
  expect(toast()?.text).toContain("Not sent");
  await undo();
  expect(api.undo).not.toHaveBeenCalled();
});

test("a failed send preserves another compose window and saves the original draft", async () => {
  const queue = pending<number[]>();
  vi.mocked(api.send).mockReturnValueOnce(queue.promise);
  const sending = send(1, draft, false, 42);
  const newer = { accountId: 1, body: "New message being written" };
  setCompose(newer);
  queue.reject(new Error("queue unavailable"));
  await sending;

  expect(compose()).toEqual(newer);
  expect(api.saveDraft).toHaveBeenCalledWith(42, 1, draft, false);
  expect(toast()?.text).toContain("Not sent");
});

test("send and archive combines both undo tokens", async () => {
  setOpenRow(row);
  setCompose({ ...original, inline: true });
  vi.mocked(act).mockResolvedValueOnce([202]);
  await send(1, draft, true, 42);
  expect(act).toHaveBeenCalledWith("archive", [row], false);
  await undo();
  expect(api.undo).toHaveBeenCalledWith([101, 202]);
  expect(compose()).toMatchObject({ ...original, inline: true, unsaved: true });
});

test("archive failure after a successful queue write leaves the mail queued and undoable", async () => {
  setOpenRow(row);
  setCompose({ ...original, inline: true });
  vi.mocked(act).mockRejectedValueOnce(new Error("archive unavailable"));
  await send(1, draft, true, 42);
  expect(compose()).toBeNull();
  expect(api.saveDraft).not.toHaveBeenCalled();
  expect(toast()?.text).toContain("could not mark done");
  await undo();
  expect(api.undo).toHaveBeenCalledWith([101]);
  expect(compose()).toMatchObject({ ...original, unsaved: true });
});

test("a too-late undo never reopens a sent message", async () => {
  vi.mocked(api.undo).mockResolvedValueOnce(false);
  await send(1, draft, false, 42);
  await undo();
  expect(compose()).toBeNull();
  expect(toast()?.text).toBe("Too late to undo");
});
