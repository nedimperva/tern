// "From now on" (docs/design/ui.md §4.8): the words around a rule. The engine keeps and runs them
// (crates/tern-core/src/store/rules.rs).

import type { Rule } from "./api";
import { isCompany } from "./names";

const WORD = /[\p{L}][\p{L}\p{N}'’-]{3,}/gu;
/** Words that say nothing about which mail it is, in English and Bosnian. */
const COMMON = new Set("your this that from with have about need will please vaš vaša vaše vašu this week today january february march april june july august september october november december".split(" "));

const words = (subject: string) => [...new Set((subject.toLowerCase().match(WORD) ?? []).filter((w) => !COMMON.has(w)))];

/** The word of this subject the sender's other subjects share most, for the rule to start from. Empty when none
 * stands in at least one other: then the sender alone is the better guess. */
export function commonWord(subject: string, others: string[]): string {
  const seen = others.map((s) => new Set(words(s)));
  let best = "";
  let most = 1;
  for (const w of words(subject)) {
    const n = seen.filter((s) => s.has(w)).length;
    if (n > most || (n === most && best && w.length > best.length)) [best, most] = [w, n];
  }
  return best;
}

/** A rule in one line, as Settings lists it. */
export function ruleSays(rule: Rule, place: string): string {
  const to = rule.to ? ` sent to ${rule.to}` : "";
  const parts = [
    rule.place === "inbox" ? "" : rule.place === "archive" ? "goes to the archive" : `goes to ${place}`,
    rule.read ? "is marked read" : "",
    rule.star ? "is starred" : "",
  ].filter(Boolean);
  const does = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
  return `${rule.from ? "Mail" : "Any mail"}${to}${rule.subject.trim() ? ` with “${rule.subject.trim()}” in the subject` : ""}${rule.attachment ? `${rule.subject.trim() ? " and" : " with"} an attachment` : ""} ${does}`;
}

/** Whether a rule sorts this sender's mail by who it is from; one for anyone says nothing about them. */
export const rulesFor = (rules: Rule[], m: { accountId: number; fromAddr: string }) => {
  const addr = m.fromAddr.toLowerCase();
  return rules.filter((r) => r.accountId === m.accountId && r.from && (r.from.startsWith("@") ? addr.endsWith(r.from.toLowerCase()) : r.from.toLowerCase() === addr));
};

/** The same rule, said beside the sender (idea 160): "A rule files its mail under Receipts, marked read." */
export function ruleBeside(rule: Rule, place: string, m: { fromName: string; fromAddr: string }): string {
  const narrow = [rule.subject.trim() && `“${rule.subject.trim()}” in the subject`, rule.attachment && "an attachment"].filter(Boolean).join(" and ");
  const mail = `${isCompany(m.fromName, m.fromAddr) ? "its" : "their"} mail${narrow ? ` with ${narrow}` : ""}`;
  const marks = [rule.read && "marked read", rule.star && "starred"].filter(Boolean).join(" and ");
  if (rule.place === "inbox") return rule.read ? `A rule marks ${mail} read${rule.star ? " and stars it" : ""}.` : `A rule stars ${mail}.`;
  return `A rule ${rule.place === "archive" ? `sends ${mail} to the archive` : `files ${mail} under ${place}`}${marks ? `, ${marks}` : ""}.`;
}
