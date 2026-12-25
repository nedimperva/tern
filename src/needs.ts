// What needs the person (docs/design/ui.md §4.7a, idea 143): of the conversations somebody else wrote last in, the ones
// that ask something, carry an invitation not answered yet, or a bill due by tomorrow. The rest came in and asks nothing.
// Read on this computer from the same finders as the companion and Coming up. Unit-tested in src/test/needs.test.ts.

import type { ThreadRow } from "./api";
import { type Coming, lastWords, openPledges, paperOf, type Source, threadOf } from "./coming";
import { oneTimeCode } from "./facts";
import { isCompany } from "./names";
import { dayName, daysTo, weekdayClock } from "./times";
import { isRobot } from "./waiting";

export type Need = { row: ThreadRow; kind: "ask" | "invite" | "bill"; /** Said after the subject: what is wanted. */ why: string };
export type Needs = { list: Need[]; /** How many ask nothing, and what they are: "receipts, tickets, notes". */ rest: number; kinds: string[] };

/** A sign-in code: from a system, near the top. A friend's "the door code is 4821, can you come?" is not one. */
const isCode = ({ row, text }: Source) => isCompany(row.fromName, row.fromAddr) && oneTimeCode(`${row.subject}\n${text.slice(0, 600)}`) !== null;

const KIND: Record<string, string> = { Receipt: "receipts", Payment: "receipts", Order: "orders", Booking: "tickets", Invoice: "invoices", Subscription: "subscriptions" };

/** `candidates`: conversations from people and known senders, newest first, the last word somebody else's. `mails`: what
 * they say; `coming`: the days ahead read from them; `done`: what was ticked off. `now` in seconds. */
export function needsIn(candidates: ThreadRow[], mails: Source[], coming: Coming[], mine: (addr: string) => boolean, done: ReadonlySet<string>, now: number): Needs {
  const threads = new Map<string, Source[]>();
  for (const m of mails) {
    const key = threadOf(m.row);
    const list = threads.get(key);
    if (list) list.push(m);
    else threads.set(key, [m]);
  }
  const last = lastWords(mails);
  const list: Need[] = [];
  const kinds = new Map<string, number>();
  let rest = 0;
  for (const row of candidates) {
    const key = threadOf(row);
    const need = needOf(threads.get(key) ?? [], coming.filter((c) => c.row && threadOf(c.row) === key));
    if (need) list.push({ row, ...need });
    else {
      rest++;
      const mail = threads.get(key)?.[0];
      const paper = mail && paperOf(mail, mine, now);
      const kind = paper ? KIND[paper.kind] : mail && isCode(mail) ? "sign-in codes" : "notes";
      kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    }
  }
  // "Notes" stands for everything else, so it comes last.
  const named = [...kinds].sort((a, b) => Number(a[0] === "notes") - Number(b[0] === "notes") || b[1] - a[1]).map(([k]) => k);
  return { list, rest, kinds: named };

  function needOf(thread: Source[], ahead: Coming[]): Omit<Need, "row"> | null {
    const invite = ahead.find((c) => c.invite?.open && !c.invite.answer);
    if (invite) return { kind: "invite", why: `Invitation, ${invite.allDay ? dayName(invite.at, now * 1000) : weekdayClock(invite.at)}, not answered` };
    const bill = ahead.find((c) => c.kind === "bill" && daysTo(c.at, now * 1000) <= 1);
    if (bill) return { kind: "bill", why: `${bill.amount ? `${bill.amount} due` : "Due"} ${dayName(bill.at, now * 1000)}` };
    // Newest first, back to what the person wrote last.
    for (const mail of thread) {
      if (mail.mine) break;
      if (isRobot(mail.row.fromAddr) || paperOf(mail, mine, now) || isCode(mail)) continue;
      const asked = openPledges(mail, mine, last.get(threadOf(mail.row)), now).filter((p) => p.asked && p.yours && !done.has(p.key));
      if (asked.length) return { kind: "ask", why: asked[asked.length - 1].text };
    }
    return null;
  }
}

/** "14 others came in and ask nothing: receipts, tickets, notes." */
export function restSaid(n: Needs): string {
  if (!n.rest) return "";
  const what = n.kinds.length === 1 && n.kinds[0] === "notes" ? "" : `: ${n.kinds.slice(0, 3).join(", ")}`;
  return n.rest === 1 ? "One other came in and asks nothing. It is in the inbox." : `${n.rest} others came in and ask nothing${what}. They are in the inbox.`;
}
