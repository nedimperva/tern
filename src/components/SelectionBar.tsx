import { For, Show } from "solid-js";
import { act, inTrash, labelsOf, moveToSplit, screen, startLabel, targets, toggleRead } from "../app/actions";
import type { MenuItem } from "../app/menu";
import { role, searching, setSelection, setSnoozing } from "../app/state";
import { settings } from "../settings";
import { ActionMenu } from "./ActionMenu";
import { participants } from "./ConversationRow";
import { Icon } from "./Icon";

type Act = { name: string; key?: string; run: () => void; main?: boolean };

/** Conversations selected (x, Shift+J/K, Ctrl+A): the list's own head becomes what can be done with all of them at
 * once, in place of the tabs, search and sync, so the rows stay where they are (idea 172). Esc or the cross clears
 * it. */
export function SelectionBar(props: { /** The list is narrow, beside a mail: two actions, the rest in the menu. */ narrow: boolean }) {
  const hit = () => targets();
  const from = () => {
    const names = [...new Set(hit().map((r) => participants(r)))];
    return names.length > 6 ? `${names.slice(0, 6).join(", ")} and ${names.length - 6} more` : names.join(", ");
  };
  const unread = () => hit().some((r) => r.unread > 0);
  const actions = (): Act[] =>
    role() === "new_people" && !searching()
      ? [
          { name: "Let in", key: "Y", run: () => void screen(false), main: true },
          { name: "To Other", key: "Shift O", run: () => void screen(true) },
        ]
      : [
          { name: "Done", key: "E", run: () => void act("archive"), main: true },
          { name: "Snooze", key: "H", run: () => setSnoozing(hit()) },
          ...(hit()[0] && labelsOf(hit()[0].accountId).length ? [{ name: "Label", key: "L", run: startLabel }] : []),
          { name: unread() ? "Mark read" : "Mark unread", key: "U", run: () => void toggleRead() },
          ...(settings.splitInbox && !searching() && ["important", "bulk"].includes(role())
            ? [{ name: role() === "bulk" ? "Move to Important" : "Move to Other", run: () => void moveToSplit(role() !== "bulk") }]
            : []),
        ];
  const trash = (): Act => ({ name: !searching() && inTrash() ? "Delete permanently" : "Trash", key: "#", run: () => void act("trash") });
  const button = (a: Act) => (
    <button type="button" class="select-act" classList={{ main: !!a.main }} title={a.key ? `${a.name} (${a.key})` : a.name} onClick={a.run}>
      {a.name}
    </button>
  );
  const rest = (): MenuItem[] => [...actions().slice(2), trash()].map((a) => ({ name: a.name, keys: a.key, run: a.run }));

  return (
    <div class="select-bar" role="toolbar" aria-label={`${hit().length} selected`}>
      <button type="button" class="icon-button" aria-label="Clear the selection" title="Clear the selection (Esc)" onClick={() => setSelection(new Set<string>())}>
        <Icon name="x" size={15} />
      </button>
      <strong title={from()}>{hit().length} selected</strong>
      <Show
        when={!props.narrow}
        fallback={
          <>
            <For each={actions().slice(0, 2)}>{button}</For>
            <span class="spacer" />
            <ActionMenu items={rest} />
          </>
        }
      >
        <For each={actions()}>{button}</For>
        <span class="spacer" />
        {button(trash())}
      </Show>
    </div>
  );
}
