// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { findDeadline, findWhen, findWhenSaid } from "../facts";

const secs = (...d: [number, number, number, number?, number?]) => Math.floor(new Date(d[0], d[1], d[2], d[3] ?? 0, d[4] ?? 0).getTime() / 1000);
// A Wednesday.
const sent = secs(2026, 11, 16, 9);
const day = (text: string, now?: number) => {
  const w = findWhen(text, sent, now);
  return w && new Date(w.at * 1000).toDateString();
};
const on = (y: number, m: number, d: number) => new Date(y, m, d).toDateString();

describe("a deadline beats every other date", () => {
  const lease = "They need our answer by Friday. Are you happy with the new notice period?\n\nThe lease itself starts on 1 January.";
  it("takes the day something is wanted by, with its sentence", () => {
    const w = findWhenSaid(lease, sent)!;
    expect(new Date(w.when.at * 1000).toDateString()).toBe(on(2026, 11, 18));
    expect(w.said).toBe("by Friday");
    expect(lease.slice(w.index)).toMatch(/^by Friday/);
    expect(w.when).toMatchObject({ allDay: true, by: "They need our answer by Friday." });
  });
  it("goes back to the other date once the deadline has passed", () => {
    expect(day(lease, secs(2026, 11, 20))).toBe(on(2027, 0, 1));
  });
  it("reads the ways a deadline is said", () => {
    expect(day("Please send it no later than 8 January.")).toBe(on(2027, 0, 8));
    expect(day("We can hold them until 8 January. After that the spring prices apply.")).toBe(on(2027, 0, 8));
    expect(day("We need your numbers Monday.")).toBe(on(2026, 11, 21));
    expect(day("The deadline is tomorrow.")).toBe(on(2026, 11, 17));
    expect(day("Can you confirm by the end of the week?")).toBe(on(2026, 11, 18));
    expect(day("Trebam odgovor do petka.")).toBe(on(2026, 11, 18));
    expect(day("Rok je 5. januar.")).toBe(on(2027, 0, 5));
    expect(findWhenSaid("Send it by Friday 18 December at 17:00, please.", sent)).toMatchObject({ said: "by Friday 18 December at 17:00", when: { at: secs(2026, 11, 18, 17), allDay: false } });
  });
  it("leaves alone what asks for nothing by then", () => {
    expect(findDeadline("The museum is open from Monday to Friday.", sent)).toBeNull();
    expect(findDeadline("I am out of the office until Friday, back by Monday.", sent)).toBeNull();
    expect(findDeadline("Radimo od ponedjeljka do petka.", sent)).toBeNull();
    expect(findDeadline("We need to talk about Friday.", sent)).toBeNull();
    expect(findDeadline("Written by Tomas.", sent)).toBeNull();
  });
});

describe("a price is not a time", () => {
  it("keeps the day of a bill without its amount as the hour", () => {
    expect(findWhen("Amount due: €19.00\nDue date: 20 December 2026", sent)).toMatchObject({ at: secs(2026, 11, 20), allDay: true });
    expect(findWhen("Račun za 20.12.2026: 19.00 KM", sent)?.allDay).toBe(true);
    expect(findWhen("Total: 12.50 on 20 December", sent)?.allDay).toBe(true);
    expect(findWhen("Dinner on 20 December at 19.00, about €30.", sent)).toMatchObject({ at: secs(2026, 11, 20, 19), allDay: false });
  });
});
