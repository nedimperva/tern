import { createEffect, on, untrack } from "solid-js";

export type ScrollContainer = {
  clientHeight: number;
  scrollHeight: number;
  scrollTop: number;
};

/** Keeps `selected` inside the middle 60% band when selection or row geometry changes, and resets to top when
 * `resetKey` changes. Does NOT track `top` or `items`/`layout`, so manual scrolling and `loadMore()` never snap back. */
export function createScrollFollow(opts: {
  el: () => ScrollContainer | undefined;
  selected: () => number;
  rowHeight: () => number;
  hasHeading: () => boolean;
  resetKey: () => string | number | undefined;
  rowTop: (index: number) => number;
  onScrollTop: (top: number) => void;
  onEnd?: () => void;
}) {
  createEffect(
    on(
      opts.resetKey,
      () => {
        const el = opts.el();
        if (!el) return;
        el.scrollTop = 0;
        opts.onScrollTop(0);
      },
      { defer: true },
    ),
  );

  createEffect(
    on(
      () => [opts.selected(), opts.rowHeight(), opts.hasHeading()] as const,
      ([selected, h]) => {
        const el = opts.el();
        if (!el || el.clientHeight === 0) return;
        const y = untrack(() => opts.rowTop(selected));
        const band = el.clientHeight * 0.2;
        if (y < el.scrollTop + band) el.scrollTop = Math.max(0, y - band);
        else if (y + h > el.scrollTop + el.clientHeight - band) el.scrollTop = y + h - el.clientHeight + band;
        opts.onScrollTop(el.scrollTop);
        if (opts.onEnd && el.scrollTop + el.clientHeight > el.scrollHeight - h * 50) opts.onEnd();
      },
    ),
  );
}
