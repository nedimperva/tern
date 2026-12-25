// The times the snooze picker makes from the mail itself (docs/design/ui.md §4.6): the day a mail names becomes the
// morning before it, and that morning or an hour before. Plain functions, unit-tested in src/test/snoozeTimes.test.ts.

import type { ThreadMessage } from "./api";
import { findWhenSaid } from "./facts";
import { readInvite } from "./invite";
import { daysTo } from "./times";
import { newWords } from "./words";

export type MailTime = { name: string; due: number; said?: string };
/** What a conversation's mail says about when: the times to offer, and the day it names (seconds). */
export type MailTimes = { times: MailTime[]; day: number | null };

const at = (day: Date, back: number, hour: number) => Math.floor(new Date(day.getFullYear(), day.getMonth(), day.getDate() - back, hour).getTime() / 1000);

/** The times for one message's words, still ahead of `now` (seconds). */
export function timesFrom(text: string, sent: number, now: number): MailTimes {
  const found = findWhenSaid(text, sent, now);
  if (!found) return { times: [], day: null };
  const said = `It says “${found.said.replace(/\s+/g, " ").trim()}”`;
  // Wanted by tomorrow: while there is still time to do it, not the day before that has begun already (idea 154).
  if (found.when.by && daysTo(found.when.at, now * 1000) === 1) {
    const today = new Date(now * 1000);
    const times: MailTime[] = [
      { name: "This evening", due: at(today, 0, 18) },
      { name: "Tomorrow, first thing", due: at(today, -1, 8) },
    ].filter((t) => t.due > now + 60);
    times[0].said = said;
    return { times, day: found.when.at };
  }
  return timesBefore(found.when.at, found.when.allDay, said, now);
}

function timesBefore(when: number, allDay: boolean, said: string, now: number): MailTimes {
  const day = new Date(when * 1000);
  const times: MailTime[] = [
    { name: "The day before", due: at(day, 1, 9) },
    { name: "That morning", due: at(day, 0, 8) },
    ...(allDay ? [] : [{ name: "An hour before", due: when - 3600 }]),
  ]
    .filter((t) => t.due > now + 60)
    // "An hour before" a nine o'clock meeting is that morning.
    .filter((t, i, all) => all.findIndex((o) => Math.abs(o.due - t.due) < 1800) === i)
    .slice(0, 2);
  if (times.length) times[0].said = said;
  return { times, day: times.length ? when : null };
}

/** The newest message that names a day still to come has the word. */
export function mailTimes(messages: ThreadMessage[], now = Math.floor(Date.now() / 1000)): MailTimes {
  for (const m of [...messages].reverse().slice(0, 5)) {
    if (!m.bodyLoaded || m.draftId != null || m.listUnsubscribe) continue;
    // An invitation knows its day; its words often don't say it.
    const invite = readInvite(m.invite);
    const got =
      invite?.at && invite.method !== "cancel"
        ? timesBefore(invite.at, invite.allDay, `For “${invite.what}”`, now)
        : timesFrom(newWords(m), m.date, now);
    if (got.times.length) return got;
  }
  return { times: [], day: null };
}
