// The mail Coming up and an invitation's "The same day" read: from people, and papers, newest first.

import { api } from "../api";
import { type Coming, comingIn, LOOK_BACK, type Source } from "../coming";
import type { Answer } from "../invite";
import { settings } from "../settings";
import { isMine } from "./actions";

export async function aheadSources(): Promise<Source[]> {
  const since = Math.floor(Date.now() / 1000) - LOOK_BACK * 86_400;
  const [people, papers] = await Promise.all([api.aheadCandidates(since), api.paperCandidates(since)]);
  const byId = new Map<number, Source>();
  for (const { text, mine, invite, ...row } of people) byId.set(row.id, { row, text, mine, invite });
  for (const [row, text] of papers) if (!byId.has(row.id)) byId.set(row.id, { row, text, mine: false });
  return [...byId.values()].sort((a, b) => b.row.date - a.row.date);
}

/** What the person answered, by account and event: `accountId:uid`. */
export async function answersGiven(): Promise<Map<string, Answer>> {
  return new Map((await api.inviteAnswers()).map((a) => [`${a.accountId}:${a.uid}`, a.answer]));
}

export const comingFrom = (mails: Source[], answers: ReadonlyMap<string, Answer>): Coming[] =>
  comingIn(mails, isMine, new Set([...settings.comingHidden, ...settings.promisesDone]), Math.floor(Date.now() / 1000), answers);
