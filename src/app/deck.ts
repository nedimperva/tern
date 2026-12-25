// The start of the day as the list sees it (src/day.ts holds the counts): the one-at-a-time run through what
// needs the person.

import { api } from "../api";
import { closeScreen, deck, olderRows, refreshStart, setDeck, setOlderRows, start } from "../day";
import { settings } from "../settings";
import { act } from "./actions";
import { needRows, readAhead, waitingNow } from "./ahead";
import { load } from "./list";
import { keyOf } from "./rows";
import { accounts } from "./state";

/** The person's first name for a greeting; none for a display name that is an address or a stand-in like "You". */
export const firstName = () => {
  const first = (accounts()[0]?.displayName ?? "").trim().split(/\s+/)[0] ?? "";
  return first.includes("@") || /^(you|me)$/i.test(first) ? "" : first;
};

/** Whether anything waits on the person today, for the morning screen: read once the mail has been. */
export async function anythingWaits(): Promise<boolean> {
  await readAhead();
  const s = start();
  return !!s && needRows().length + s.back.length + s.waiting.length + waitingNow().length > 0;
}

/** The conversations a run goes through: one group from the line, or everything that waits, from the screen. */
export const deckRows = () => {
  const s = start();
  if (!s) return [];
  const which = deck();
  if (which === "older") return olderRows();
  const all = which === "need" ? needRows() : which === "back" ? s.back : which === "waiting" ? s.waiting : [...needRows(), ...s.back, ...s.waiting];
  const seen = new Set<string>();
  return all.filter((r) => !seen.has(keyOf(r)) && !!seen.add(keyOf(r)));
};

export const runDeck = (which: "need" | "back" | "waiting" | "all") => {
  closeScreen();
  setDeck(which);
};

/** Goes through the older conversations, newest first. */
export async function runOlder() {
  setOlderRows(await api.olderNeed(settings.olderLetGo));
  closeScreen();
  setDeck("older");
}

export const closeDeck = () => {
  setDeck(null);
  void refreshStart();
  void readAhead();
  void load();
};

/** The updates that came in since the person was last here, all done at once (undo brings them back). */
export async function doneUpdates() {
  const s = start();
  if (!s) return;
  const rows = (await api.listThreads({ role: "bulk" }, null, 500)).filter((r) => r.date > s.since);
  if (rows.length) await act("archive", rows);
  void refreshStart();
}

