import { describe, expect, it } from "vitest";
import { dragged, fitPanes, ICONS_W } from "../panes";

const none = { side: 0, list: 0, companion: 0 };
const all = { side: true, list: true, companion: true };
const mail = (window: number, f: { side: number; list: number; companion: number }) => window - f.side - f.list - f.companion;

describe("fitPanes", () => {
  it("keeps every column at its own width where there is room", () => {
    expect(fitPanes(1920, none, all)).toEqual({ side: 240, list: 340, companion: 400, icons: false });
    expect(fitPanes(1440, none, all).icons).toBe(false);
  });
  it("folds the sidebar to icons when the companion needs the space", () => {
    const f = fitPanes(1280, none, all);
    expect(f).toMatchObject({ side: ICONS_W, icons: true });
    expect(mail(1280, f)).toBeGreaterThanOrEqual(600);
  });
  it("folds nothing with the companion closed", () => {
    expect(fitPanes(1280, none, { ...all, companion: false })).toMatchObject({ side: 240, list: 340, icons: false });
  });
  it("takes the widths the person set, within the limits", () => {
    expect(fitPanes(2000, { side: 300, list: 420, companion: 900 }, all)).toEqual({ side: 300, list: 420, companion: 520, icons: false });
  });
  it("keeps a width the person set, until the mail could not be read beside it", () => {
    expect(fitPanes(1280, { ...none, list: 338 }, all)).toMatchObject({ list: 338, companion: 320, icons: true });
    expect(mail(1200, fitPanes(1200, { side: 0, list: 520, companion: 520 }, all))).toBeGreaterThanOrEqual(420);
  });
});

describe("dragged", () => {
  it("stops at the limits and leaves the mail its room", () => {
    expect(dragged("list", 100, 1200)).toBe(280);
    expect(dragged("list", 900, 1200)).toBe(520);
    expect(dragged("list", 500, 800)).toBe(380);
  });
});
