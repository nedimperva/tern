// Settling what was asked or promised (idea 153). One thing can stand in three places: under "You owe" or "Owed to you"
// in the companion, in Waiting, and as a task in Todoist. Ticked off in one it is settled in all, and undo opens it in
// all again. The waiting's own actions (nudge, remind, let go) are here too, for the Waiting screen and the companion.

import { batch, createSignal } from "solid-js";
import { api, type TaskRow } from "../api";
import { waitedFor } from "../listDays";
import { type Pledge, promisesIn } from "../promises";
import { setSetting, settings } from "../settings";
import { type Waiting, waitingKey } from "../waiting";
import { isMine } from "./actions";
import { readAhead, setNudgedFor, waitingFor } from "./ahead";
import { sendShort } from "./composing";
import { loadTasks, todoistOn } from "./tasks";
import { showToast } from "./toast";
import { until } from "../times";

export const pledgeDone = (key: string) => settings.promisesDone.includes(key);

// The newest 500 of each are plenty: old conversations' ticks can go.
const put = (list: string[], keys: string[], on: boolean) => (on ? [...list.filter((k) => !keys.includes(k)), ...keys] : list.filter((k) => !keys.includes(k))).slice(-500);

/** Marks these promises, and the wait about their mail, settled or open; returns what puts back how it was. */
function mark(pledges: string[], wait: { key: string; id: number; remind: number | null } | null, done: boolean): () => Promise<void> {
  const before = { promises: settings.promisesDone, letGo: settings.waitingLetGo };
  batch(() => {
    if (pledges.length) setSetting("promisesDone", put(before.promises, pledges, done));
    if (wait) setSetting("waitingLetGo", put(before.letGo, [wait.key], done));
  });
  const ring = wait && done ? wait.remind : null;
  if (ring != null) void api.setFollowUp(wait!.id, null).then(readAhead, () => {});
  return async () => {
    batch(() => {
      const [was, went] = [pledges.filter((k) => before.promises.includes(k)), pledges.filter((k) => !before.promises.includes(k))];
      if (pledges.length) setSetting("promisesDone", put(put(settings.promisesDone, was, true), went, false));
      if (wait) setSetting("waitingLetGo", put(settings.waitingLetGo, [wait.key], before.letGo.includes(wait.key)));
    });
    if (ring != null) await api.setFollowUp(wait!.id, ring).then(readAhead, () => {});
  };
}

/** The mail a promise was read in. */
type Said = { id: number; accountId: number; threadId: string; date: number };
/** The person's questions in one mail settle its wait once none is open. */
const waitOf = (p: Pledge, m: Said, others: Pledge[], done: boolean) => {
  if (!p.asked || p.yours) return null;
  if (done && others.some((o) => o.message === p.message && o.asked && o.key !== p.key && !pledgeDone(o.key))) return null;
  const w = waitingFor(m);
  const key = waitingKey(m);
  return { key, id: m.id, remind: w && waitingKey(w) === key ? w.remind : null };
};

/** Ticks a promise off, or opens it again, with the task made of it and the wait about it. `others`: the promises read
 * beside it. */
export async function tickPledge(p: Pledge, m: Said, others: Pledge[] = []) {
  const done = !pledgeDone(p.key);
  const wait = waitOf(p, m, others, done);
  const waits = wait && waitingFor(m);
  const back = mark([p.key], wait, done);
  const task = todoistOn() ? (await api.tasksOf(m.id).catch(() => [] as TaskRow[])).find((t) => t.source === p.key && t.done !== done) : undefined;
  if (task) return finishTask(task, done, m.id, back);
  if (done && waits) showToast(`No longer waiting for ${waitNames(waits)}`, [], undefined, back);
}

/** Ticks a task off, or opens it again, and what it was made from with it. `m`: the conversation it is shown in. */
export function tickTask(t: TaskRow, m: Said, pledges: Pledge[]) {
  const p = pledges.find((x) => x.key === t.source);
  return finishTask(t, !t.done, m.id, t.source ? mark([t.source], p ? waitOf(p, m, pledges, !t.done) : null, !t.done) : undefined);
}

async function finishTask(t: TaskRow, done: boolean, id: number, back?: () => Promise<void>) {
  try {
    const token = await api.taskDone(t.id, done);
    loadTasks(id);
    showToast(done ? `Done: ${t.title}` : `Open again: ${t.title}`, token, () => (loadTasks(id), back?.()));
  } catch (e) {
    void back?.();
    loadTasks(id);
    showToast(String(e), []);
  }
}

/** Who a mail waits for: "Jonas Weber", "Ana Rossi and 2 others". */
export function waitNames(w: Pick<Waiting, "to">): string {
  const said = w.to.map((p) => p.name || p.email);
  return said.length > 2 ? `${said[0]} and ${said.length - 1} others` : said.join(" and ");
}

/** How long it has waited, or when its reminder rings: "9 days", "Back Sat 9:00". */
export const waitSaid = (w: Waiting) => (w.remind != null && w.remind > Date.now() / 1000 ? `Back ${until(w.remind)}` : waitedFor(w.date));

/** "Let it go": it stops waiting, and its questions are settled in the companion too. */
export function letGo(w: Waiting, undone?: () => void) {
  const asked = promisesIn([{ ...w, bodyText: w.text }], isMine).filter((p) => p.asked);
  const back = mark(asked.map((p) => p.key), { key: waitingKey(w), id: w.id, remind: w.remind }, true);
  showToast(`No longer waiting for ${waitNames(w)}`, [], undefined, async () => (await back(), undone?.()));
}

/** Sends a nudge as a reply to all. It leaves Waiting at once; `undone` runs if it is taken back or did not go. */
export async function sendNudge(w: Waiting, text: string, undone?: () => void) {
  const key = waitingKey(w);
  setNudgedFor(key, true);
  const back = () => (setNudgedFor(key, false), undone?.());
  if (!(await sendShort(w.id, "replyAll", text, `Nudge to ${waitNames(w)} on its way`, back))) back();
}

/** The mail a "Remind me if nobody answers" is choosing a time for. */
export const [reminding, setReminding] = createSignal<Waiting | null>(null);

export async function remindIfQuiet(w: Waiting, due: number) {
  setReminding(null);
  try {
    await api.setFollowUp(w.id, due);
    showToast(`Back ${until(due)} if nobody answers`, [], undefined, async () => {
      await api.setFollowUp(w.id, w.remind);
      void readAhead();
    });
  } catch (e) {
    showToast(String(e), []);
  }
  void readAhead();
}
