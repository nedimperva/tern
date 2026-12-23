import { foldAt, HTML_FOLD_SELECTOR, markQuotes } from "./fold";

/** A message's own words: without the quote it carries or its signature. */
export function newWords(m: { bodyText: string | null; bodyHtml: string | null }): string {
  if (m.bodyText?.trim()) {
    const at = foldAt(m.bodyText);
    return at < 0 ? m.bodyText : m.bodyText.slice(0, at);
  }
  if (!m.bodyHtml) return "";
  const doc = new DOMParser().parseFromString(m.bodyHtml, "text/html");
  markQuotes(doc);
  doc.querySelectorAll(`style, script, ${HTML_FOLD_SELECTOR}`).forEach((n) => n.remove());
  doc.querySelectorAll("br, p, div, li, tr, h1, h2, h3").forEach((n) => n.append("\n"));
  return doc.body.textContent ?? "";
}
