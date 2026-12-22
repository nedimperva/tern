// The `…` menu's lines: what shows at once and what waits in a submenu.

/** `group`: items of one group sit together, with a gap before the next group. `sub`: the submenu it waits in. */
export type MenuItem = { name: string; keys?: string; group?: string; sub?: string; run: () => void };

/** A line of the menu: something to do, or a submenu's name with what it holds. */
export type MenuLine = { name: string; group?: string; item?: MenuItem; held?: MenuItem[] };

const SUBS = ["View", "Sender", "More"];

/** The everyday items, then a line per submenu that holds something. Where nothing is everyday (a
 * conversation's own window) the few there are show at once. */
export function menuLines(items: MenuItem[]): MenuLine[] {
  const top = items.filter((i) => !i.sub);
  if (!top.length) return items.map((i) => ({ name: i.name, group: i.sub, item: i }));
  const subs = SUBS.filter((s) => items.some((i) => i.sub === s));
  return [
    ...top.map((i) => ({ name: i.name, group: i.group, item: i })),
    ...subs.map((s) => ({ name: s, group: "subs", held: items.filter((i) => i.sub === s) })),
  ];
}
