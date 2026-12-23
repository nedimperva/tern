// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { setSetting, settings, stepTextSize } from "../settings";

// jsdom has no matchMedia, which the settings read as they load.
vi.hoisted(() => {
  window.matchMedia = (() => ({ matches: false, addEventListener: () => {} })) as unknown as typeof window.matchMedia;
});

test("text goes up and down a size, stops at the ends, and back to its own", () => {
  setSetting("textSize", 100);
  expect(stepTextSize(1)).toBe(110);
  expect(settings.textSize).toBe(110);
  for (let i = 0; i < 6; i++) stepTextSize(1);
  expect(settings.textSize).toBe(130);
  for (let i = 0; i < 9; i++) stepTextSize(-1);
  expect(settings.textSize).toBe(90);
  expect(stepTextSize(0)).toBe(100);
});

test("a size the slider does not have steps from 100 %", () => {
  setSetting("textSize", 104);
  expect(stepTextSize(1)).toBe(110);
  stepTextSize(0);
});
