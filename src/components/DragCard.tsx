// What is being dragged, beside the pointer: who it is from and what letting go here does.

import { Show } from "solid-js";
import { drag } from "../app/drag";
import { participants } from "./ConversationRow";
import { Avatar } from "./ConversationView";

export function DragCard() {
  return (
    <Show when={drag()}>
      {(d) => (
        <div class="drag-card" aria-hidden="true" style={{ transform: `translate(${d().x + 12}px, ${d().y + 10}px)` }}>
          <Avatar addr={d().rows[0].fromAddr} name={d().rows[0].fromName} />
          <span class="text">
            <strong>{d().rows.length === 1 ? participants(d().rows[0]) : `${d().rows.length} conversations`}</strong>
            <span classList={{ does: d().ok }}>{d().says || d().rows[0].subject || "(no subject)"}</span>
          </span>
        </div>
      )}
    </Show>
  );
}
