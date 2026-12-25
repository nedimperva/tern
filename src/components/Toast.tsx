import { createEffect, createSignal, on, Show } from "solid-js";
import { panes } from "../app/panes";
import { compose, openRow, toolScreen, width } from "../app/state";
import { toast, undo } from "../app/toast";

/** Over the reply bar (or a reply being written) by this much. */
const CLEAR = 12;

/** The latest change with its Undo, as a pill at the foot of the window, only while it can be undone. (A selection
 * says so in the title bar.) A thin line along its foot runs out with the undo window. */
export function Toast() {
  // The middle of the mail, above where the answer goes: across the reply bar it hid both for five seconds after
  // every Done (idea 177). Read from the page, as the bar grows with suggested replies.
  const [at, setAt] = createSignal<{ x: number; y: number } | null>(null);
  const place = () => {
    const pane = toolScreen() === null ? document.querySelector(".conversation-pane")?.getBoundingClientRect() : undefined;
    if (!pane?.width) return setAt(null);
    const foot = document.querySelector(".conversation-pane :is(.reply-end, .inline-reply)")?.getBoundingClientRect();
    const y = foot ? window.innerHeight - foot.top + CLEAR : 0;
    // A long reply fills the pane: then the foot of the window is the better place after all.
    setAt({ x: pane.left + pane.width / 2, y: y > 0 && y < window.innerHeight * 0.6 ? y : 0 });
  };
  createEffect(on([toast, openRow, compose, toolScreen, width, panes], () => toast() && requestAnimationFrame(place)));
  return (
    <div class="float-pills" role="status" style={at() ? { "--pill-x": `${at()!.x}px`, ...(at()!.y ? { "--pill-y": `${at()!.y}px` } : {}) } : {}}>
      <Show when={toast()} keyed>
        {(t) => (
          <span class="pill">
            <span class="text">{t.text}</span>
            <Show when={t.token.length || t.undo}>
              <button type="button" onClick={undo}>
                Undo <kbd>Z</kbd>
              </button>
              <span class="undo-time" aria-hidden="true" style={{ "animation-duration": `${Math.max(0, t.until - Date.now())}ms` }} />
            </Show>
          </span>
        )}
      </Show>
    </div>
  );
}
