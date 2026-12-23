// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { olderSpan, todaysWords } from "../day";

// jsdom has no matchMedia, which the settings read as they load.
vi.hoisted(() => {
  window.matchMedia = (() => ({ matches: false, addEventListener: () => {} })) as unknown as typeof window.matchMedia;
});

test("today's count in words, up to ten", () => {
  expect([0, 1, 3, 10, 11].map(todaysWords)).toEqual([
    "Nothing waits on you today.",
    "One thing for today.",
    "Three things for today.",
    "Ten things for today.",
    "11 things for today.",
  ]);
});

test("the older ones' span names a month once, and a year only when it is another one", () => {
  const at = new Date(2026, 11, 22);
  const on = (y: number, m: number, d: number) => new Date(y, m, d).getTime() / 1000;
  // The months are in this computer's language.
  const month = (m: number) => new Date(2026, m, 1).toLocaleDateString(undefined, { month: "long" });
  expect(olderSpan(on(2026, 11, 2), on(2026, 11, 8), at)).toBe(`From ${month(11)}`);
  expect(olderSpan(on(2026, 2, 2), on(2026, 11, 8), at)).toMatch(new RegExp(`^From ${month(2)} to .*8`));
  expect(olderSpan(on(2025, 2, 2), on(2026, 11, 8), at)).toMatch(/^From .*2025.* to /);
  // The same month a year apart is two months.
  expect(olderSpan(on(2025, 11, 2), on(2026, 11, 8), at)).toContain(" to ");
});
