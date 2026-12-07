import { createMemo, createRoot, createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { createScrollFollow, type ScrollContainer } from "../virtualScroll";

function setup(initialCount = 100) {
  let dispose!: () => void;
  let el!: ScrollContainer;
  let setTop!: (n: number) => void;
  let top!: () => number;
  let setSelected!: (n: number) => void;
  let setRowHeight!: (n: number) => void;
  let setHasHeading!: (b: boolean) => void;
  let setResetKey!: (k: string) => void;
  let setItems!: (items: number[]) => void;
  let items!: () => number[];
  const onEnd = vi.fn();

  createRoot((d) => {
    dispose = d;
    const [getItems, updateItems] = createSignal(Array.from({ length: initialCount }, (_, i) => i));
    const [getTop, updateTop] = createSignal(0);
    const [getSelected, updateSelected] = createSignal(0);
    const [getRowHeight, updateRowHeight] = createSignal(56);
    const [getHasHeading, updateHasHeading] = createSignal(true);
    const [getResetKey, updateResetKey] = createSignal("inbox");
    items = getItems;
    setItems = updateItems;
    top = getTop;
    setTop = updateTop;
    setSelected = updateSelected;
    setRowHeight = updateRowHeight;
    setHasHeading = updateHasHeading;
    setResetKey = updateResetKey;

    const layout = createMemo(() => {
      const list = getItems();
      const h = getRowHeight();
      const headOffset = getHasHeading() ? 30 : 0;
      // Add a heading every 5 rows when enabled so toggling headings shifts later rows significantly.
      const tops = list.map((_, i) => (getHasHeading() ? Math.floor(i / 5) * 30 + headOffset : 0) + i * h);
      const lastTop = tops[tops.length - 1] ?? 0;
      return { tops, total: list.length ? lastTop + h : 0 };
    });

    el = {
      clientHeight: 800,
      get scrollHeight() {
        return layout().total;
      },
      scrollTop: 0,
    };

    createScrollFollow({
      el: () => el,
      selected: getSelected,
      rowHeight: getRowHeight,
      hasHeading: getHasHeading,
      resetKey: getResetKey,
      rowTop: (i) => layout().tops[i] ?? i * getRowHeight(),
      onScrollTop: (next) => {
        if (el.scrollTop !== next) el.scrollTop = next;
        updateTop(next);
      },
      onEnd,
    });
  });

  return {
    dispose,
    el,
    top,
    setTop,
    setSelected,
    setRowHeight,
    setHasHeading,
    setResetKey,
    items,
    setItems,
    onEnd,
  };
}

describe("createScrollFollow", () => {
  it("does not snap back to selected=0 when scrolling manually", () => {
    const s = setup(100);
    try {
      s.el.scrollTop = 2000;
      s.setTop(2000);
      expect(s.el.scrollTop).toBe(2000);
      expect(s.top()).toBe(2000);
    } finally {
      s.dispose();
    }
  });

  it("does not snap back when appending rows recomputes layout while scrolled down", () => {
    const s = setup(100);
    try {
      s.el.scrollTop = 2400;
      s.setTop(2400);
      s.setItems([...s.items(), ...Array.from({ length: 100 }, (_, i) => i + 100)]);
      expect(s.el.scrollTop).toBe(2400);
      expect(s.top()).toBe(2400);
    } finally {
      s.dispose();
    }
  });

  it("scrolls to keep the focused row in the middle 60% band and calls onEnd near bottom", () => {
    const s = setup(100);
    try {
      s.setSelected(40);
      // Row 40 top = (8 * 30 + 30) + 40 * 56 = 2510, bottom = 2566. band = 160, clientHeight = 800.
      // 2566 > 0 + 800 - 160 -> scrollTop = 2566 - 800 + 160 = 1926.
      expect(s.el.scrollTop).toBe(1926);
      expect(s.top()).toBe(1926);
      expect(s.onEnd).not.toHaveBeenCalled();

      // Row 80 top = (16 * 30 + 30) + 80 * 56 = 4990, bottom = 5046 -> scrollTop = 5046 - 800 + 160 = 4406.
      // total = (19 * 30 + 30) + 100 * 56 = 6200. 4406 + 800 = 5206 > 6200 - 2800 (3400), so onEnd fires.
      s.setSelected(80);
      expect(s.el.scrollTop).toBe(4406);
      expect(s.top()).toBe(4406);
      expect(s.onEnd).toHaveBeenCalledTimes(1);
    } finally {
      s.dispose();
    }
  });

  it("keeps the focused row in the middle 60% band when rowHeight or hasHeading changes", () => {
    const s = setup(100);
    try {
      s.setSelected(40);
      expect(s.el.scrollTop).toBe(1926);

      s.setRowHeight(72);
      // Row 40 top = 270 + 40 * 72 = 3150, bottom = 3222 -> scrollTop = 3222 - 800 + 160 = 2582.
      expect(s.el.scrollTop).toBe(2582);
      expect(s.top()).toBe(2582);

      s.setHasHeading(false);
      // Row 40 top = 40 * 72 = 2880, bottom = 2952 -> still inside [2582 + 160, 2582 + 640]?
      // 2880 < 2582 + 160 (2742) is false; let's check row 80 where heading offset is 510px!
      s.setHasHeading(true);
      s.setSelected(80);
      // Row 80 top = 510 + 80 * 72 = 6270, bottom = 6342 -> scrollTop = 6342 - 800 + 160 = 5702.
      expect(s.el.scrollTop).toBe(5702);

      s.setHasHeading(false);
      // Row 80 top = 80 * 72 = 5760 < 5702 + 160 (5862) -> scrollTop = 5760 - 160 = 5600.
      expect(s.el.scrollTop).toBe(5600);
      expect(s.top()).toBe(5600);
    } finally {
      s.dispose();
    }
  });

  it("resets scroll to top when resetKey changes even if selected stays 0", () => {
    const s = setup(100);
    try {
      s.el.scrollTop = 2000;
      s.setTop(2000);
      s.setResetKey("all-mail");
      expect(s.el.scrollTop).toBe(0);
      expect(s.top()).toBe(0);
    } finally {
      s.dispose();
    }
  });
});
