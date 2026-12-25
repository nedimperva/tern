import { describe, expect, it } from "vitest";
import { clock, clockRange, daysTo, fullClock, until } from "../times";

const at = (d: number, h: number, m = 0) => Math.floor(new Date(2026, 11, d, h, m).getTime() / 1000);
const now = new Date(2026, 11, 17, 8, 40).getTime();

describe("times", () => {
  it("write a range as its two times, the half of the day once", () => {
    const [a, b] = [clock(at(17, 14)), clock(at(17, 15, 30))];
    const said = clockRange(at(17, 14), at(17, 15, 30));
    expect(said.endsWith(b)).toBe(true);
    expect(said).toBe(/[AP]M$/i.test(a) ? `${a.replace(/\s?[AP]M$/i, "")}–${b}` : `${a}–${b}`);
    // Morning into afternoon keeps both.
    expect(clockRange(at(17, 11), at(17, 13))).toBe(`${clock(at(17, 11))}–${clock(at(17, 13))}`);
  });
  it("say until when by the nearest word", () => {
    expect(until(at(17, 18), now)).toBe(clock(at(17, 18)));
    expect(until(at(18, 8), now)).toMatch(/^Fri /);
    expect(until(at(30, 8), now)).toContain(",");
  });
  it("give the whole day in a tooltip, with the clock written as everywhere", () => {
    expect(fullClock(at(17, 8, 5), now).endsWith(clock(at(17, 8, 5)))).toBe(true);
    expect(daysTo(at(18, 0), now)).toBe(1);
  });
});
