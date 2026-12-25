// Todoist beside the open conversation (package 17 G): whether it is connected, the conversation's tasks, and the
// task box in the companion. Tasks go through the outbox with the usual undo; nothing reaches Todoist from here.

import { createSignal } from "solid-js";
import { api, type TaskRow, type ThreadMessage } from "../api";
import { bareSubject } from "../coming";
import { type Pledge, promisesIn, taskWords } from "../promises";
import { setSetting, settings } from "../settings";
import { daysTo } from "../times";
import { newWords } from "../words";
import { isMine } from "./actions";
import { messages } from "./state";
import { showToast } from "./toast";

export const [todoistOn, setTodoistOn] = createSignal(false);
/** Reads the keyring once (Settings changes it), never Todoist. */
export const checkTodoist = () => void api.todoistConnected().then(setTodoistOn, () => {});

/** The open conversation's tasks, for its Tasks section and the pill under its subject. */
export const [taskRows, setTaskRows] = createSignal<TaskRow[]>([]);
let shownFor = 0;
export const loadTasks = (id: number) => {
  shownFor = id;
  if (!todoistOn()) return setTaskRows([]);
  void api.tasksOf(id).then((rows) => shownFor === id && setTaskRows(rows), () => {});
};
/** On opening a conversation: Todoist is asked where its tasks stand (ticked or deleted there), once. */
export const checkTasks = (id: number) => {
  shownFor = id;
  if (!todoistOn()) return setTaskRows([]);
  void api.checkTasks(id).then((rows) => shownFor === id && setTaskRows(rows), () => loadTasks(id));
};

/** The task box, open in the companion: from which message, what it starts with, and the ask it came from. */
export type TaskDraft = { message: number; title: string; due: string; source?: string };
export const [taskBox, setTaskBox] = createSignal<TaskDraft | null>(null);

/** What a conversation's mail asks and promises, both ways. Mail that is only HTML is read too. */
export const pledgesOf = (messages: ThreadMessage[], mine: (addr: string) => boolean): Pledge[] =>
  promisesIn(messages.map((m) => ({ ...m, bodyText: newWords(m) || m.bodyText })), mine);

/** A promise as a task: worded as one, with its day. */
export const taskOf = (p: Pledge, messages: ThreadMessage[]) => ({ title: taskWords(p, bareSubject(messages[0]?.subject ?? "")), due: p.due ? dayWord(p.due) : "" });

/** What a task from this conversation starts as: the last thing asked of the person or that they said they'd do, else
 * the subject; with the day it names. */
export function suggestTask(messages: ThreadMessage[], mine: (addr: string) => boolean): { title: string; due: string; source?: string } {
  const owed = pledgesOf(messages, mine).filter((p) => p.yours && !settings.promisesDone.includes(p.key));
  const p = owed[owed.length - 1];
  if (p) return { ...taskOf(p, messages), source: taskRows().some((t) => t.source === p.key) ? undefined : p.key };
  return { title: messages[0]?.subject || "", due: "" };
}

/** A day as Todoist reads it, in English: "today" (also for one that has passed), "tomorrow", "fri", or "14 Nov" past
 * the next week. */
export function dayWord(seconds: number, now = Date.now()): string {
  const d = new Date(seconds * 1000);
  const days = daysTo(seconds, now);
  if (days <= 0) return "today";
  if (days === 1) return "tomorrow";
  if (days < 7) return d.toLocaleDateString("en-GB", { weekday: "short" }).toLowerCase();
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(d.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}) });
}

/** Opens the task box in the companion (opening the companion too). */
export function startTask(message: number, title: string, due = "", source?: string) {
  if (!todoistOn()) return showToast("Connect Todoist in Settings → Todoist first", []);
  setSetting("companion", true);
  setTaskBox({ message, title, due, source });
}

/** A task from the open conversation, its words and day suggested (T). */
export function taskHere() {
  const s = suggestTask(messages, isMine);
  const last = messages[messages.length - 1];
  if (last) startTask(last.id, s.title, s.due, s.source);
}

/** Adds the task to the project chosen in Settings → Todoist (its Inbox when none is). */
export async function addTask(draft: TaskDraft, title: string, due: string, note: string) {
  setTaskBox(null);
  try {
    const label = settings.todoist.label.trim();
    const projectId = settings.todoist.project || null;
    const token = await api.queueTask(draft.message, {
      title,
      due,
      projectId,
      label: label || null,
      note: note || null,
      source: draft.source ?? null,
    });
    loadTasks(draft.message);
    showToast(`Added to Todoist: ${title}`, token, () => loadTasks(draft.message));
  } catch (e) {
    showToast(String(e), []);
  }
}
