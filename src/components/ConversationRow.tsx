import { createSignal, For, Show } from "solid-js";
import { oneTimeCode } from "../facts";
import { litPieces } from "../hits";
import { underHeading, when } from "../listDays";
import { callName } from "../names";
import { clock, daysTo, until } from "../times";
import { Icon } from "./Icon";
import type { ThreadRow } from "../api";
import { labelName } from "../app/labels";
import { labelColour } from "../colours";

/** "Ana Rossi" alone, or what to call each when several wrote: "Ana, Tom, me". In Sent, and where only the person
 * wrote, it is who they wrote to (idea 173): every row there was from "me". */
export function participants(row: ThreadRow, sent = false): string {
  const to = row.sentTo ?? [];
  if (to.length && (sent || row.participants.every((n) => n === "me"))) return `To ${to.length === 1 ? to[0] : to.map((n) => callName(n)).join(", ")}`;
  const names = row.participants.length ? row.participants : [row.fromName || row.fromAddr];
  if (names.length === 1) return names[0];
  return names.map((n) => callName(n)).join(", ");
}

/** Text with the words searched for marked. */
function Lit(props: { text: string; words?: string[] }) {
  return (
    <Show when={props.words?.length} fallback={props.text}>
      <For each={litPieces(props.text, props.words!)}>{(p) => (typeof p === "string" ? p : <mark class="hit">{p.hit}</mark>)}</For>
    </Show>
  );
}

/** One conversation on one line (docs/design/ui.md §4.1). */
// Sign-in codes stop working within minutes; after half an hour the chip is noise.
const CODE_FRESH = 30 * 60;

export function ConversationRow(props: {
  row: ThreadRow;
  focused: boolean;
  selected: boolean;
  /** The list is beside an open conversation: no room for the snippet. */
  narrow: boolean;
  /** The list has day headings, so a row under one says its time, not its day again. */
  dated?: boolean;
  /** The list is Sent: who it went to, not who wrote it. */
  sent?: boolean;
  /** It waits for an answer, as Waiting says. */
  unanswered?: boolean;
  /** New people: the three answers, on the row. */
  onScreen?: (what: "in" | "other" | "block") => void;
  /** Its newest message is someone else's and waits on the person (the start of the day). */
  needsYou?: boolean;
  onClick: (e: MouseEvent) => void;
  onOpen: () => void;
  /** The words searched for, lit up in the row (search results only). */
  hits?: string[];
  /** Its account's colour and address, in a list of several accounts' mail. */
  account?: { colour: string; email: string };
  /** The element's id, for the list's aria-activedescendant. */
  id?: string;
  /** How long it takes to read, in Read later (idea 54). */
  minutes?: number | null;
  /** Done, Snooze and Star on this row, shown over its date while the pointer is on it (idea 17). */
  onQuick?: (what: "done" | "snooze" | "star") => void;
  /** A right-click on it. */
  onMenu?: (e: MouseEvent) => void;
  /** Its menu is open, or it is being dragged. */
  aimed?: boolean;
  dragged?: boolean;
}) {
  const lit = (text: string) => <Lit text={text} words={props.hits} />;
  // A sign-in code is worth a chip only while it can still be used (idea 114).
  const code = () =>
    Date.now() / 1000 - props.row.date < CODE_FRESH ? oneTimeCode(`${props.row.subject}\n${props.row.snippet}`) : null;
  const [copied, setCopied] = createSignal(false);
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: focus stays on the list, which points at the focused row
    <div
      id={props.id}
      class="crow"
      role="option"
      aria-selected={props.selected}
      classList={{ focused: props.focused, selected: props.selected, unread: props.row.unread > 0, two: props.narrow, aimed: props.aimed, dragged: props.dragged }}
      onMouseDown={(e) => !e.button && props.onClick(e)}
      onContextMenu={props.onMenu}
      onDblClick={props.onOpen}
    >
      <span class="mark">
        {props.selected ? (
          <Icon name="check" size={12} />
        ) : props.needsYou ? (
          <span class="needs" title="Waits on you" />
        ) : props.account ? (
          <span class="account-dot" style={{ background: props.account.colour }} title={props.account.email} />
        ) : (
          ""
        )}
      </span>
      {/* New people: a row is a person, by name and address (the address is what tells a stranger from a fake). How
          many more of their conversations wait follows the newest one's subject, in words: a bare number beside an
          address read as part of it. */}
      <Show
        when={props.row.group}
        fallback={
          <span class="who">
            <span class="names">{lit(participants(props.row, props.sent))}</span>
            <Show when={props.row.count > 1}>
              <span class="count">{props.row.count}</span>
            </Show>
          </span>
        }
      >
        <span class="who person" title={props.row.fromAddr}>
          <span class="names">{props.row.fromName || props.row.fromAddr}</span>
          <Show when={props.row.fromName}>
            <span class="addr">{props.row.fromAddr}</span>
          </Show>
        </span>
      </Show>
      <span class="what">
        <span class="subject">{lit(props.row.subject || "(no subject)")}</span>
        <Show when={props.row.group?.length}>
          {(more) => <span class="more">and {more()} more</span>}
        </Show>
        <Show when={!props.narrow && props.row.snippet}>
          <span class="snippet">{lit(props.row.snippet)}</span>
        </Show>
        {/* Labels after the words, in a column of their own at the end of the row (idea 96). Beside a mail there is
            no room for their names: a dot each, the name on hover. */}
        <Show when={props.row.labels?.length || code()}>
          <span class="labels">
            <For each={props.row.labels?.slice(0, 2)}>
              {(l) => (
                <span class="label-chip" style={{ "--label": labelColour(l) }} title={l}>
                  <span class="name">{labelName(l)}</span>
                </span>
              )}
            </For>
            <Show when={(props.row.labels?.length ?? 0) > 2}>
              <span class="label-chip rest" title={props.row.labels!.slice(2).join(", ")}>
                +{props.row.labels!.length - 2}
              </span>
            </Show>
            <Show when={code()}>
              {(c) => (
                <button
                  type="button"
                  class="chip code"
                  tabIndex={-1}
                  title="Copy the sign-in code"
                  onMouseDown={(e) => (e.stopPropagation(), e.preventDefault())}
                  onDblClick={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    void navigator.clipboard.writeText(c()).then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    }, () => {});
                  }}
                >
                  <Icon name={copied() ? "check" : "copy"} size={12} />
                  {copied() ? "Copied" : c()}
                </button>
              )}
            </Show>
          </span>
        </Show>
      </span>
      <span class="glyphs">
        <Show when={props.row.hasAttachments}>
          <span class="clip" role="img" title="Has attachments" aria-label="Has attachments">
            <Icon name="paperclip" size={13} />
          </span>
        </Show>
        <Show when={props.row.flagged}>
          <span class="star" role="img" title="Starred" aria-label="Starred">
            <Icon name="star" size={13} filled />
          </span>
        </Show>
      </span>
      <Show when={props.unanswered}>
        <span class="unanswered">no answer yet</span>
      </Show>
      <Show when={props.onScreen}>
        {(decide) => (
          <span class="row-screen">
            <For
              each={
                [
                  ["in", "Let in", "Their mail comes to Important from now on (Y)"],
                  ["other", "To Other", "Their mail goes to Other from now on (Shift+O)"],
                  ["block", "Block", "Their mail is done as it arrives (Shift+X)"],
                ] as const
              }
            >
              {([what, name, says]) => (
                <button
                  type="button"
                  tabIndex={-1}
                  title={says}
                  onMouseDown={(e) => (e.stopPropagation(), e.preventDefault())}
                  onDblClick={(e) => e.stopPropagation()}
                  onClick={(e) => (e.stopPropagation(), decide()(what))}
                >
                  {name}
                </button>
              )}
            </For>
          </span>
        )}
      </Show>
      <Show when={props.row.fromServer}>
        <span class="chip from-server" title="Found by the server's search; its text is on its way to this computer">
          From the server
        </span>
      </Show>
      <Show when={props.row.followUp}>
        <span class="chip follow-up" title="You asked to be reminded if nobody replied. Done (e) dismisses it.">
          No reply yet
        </span>
      </Show>
      {/* For the mouse: the keys do the same, and the list keeps the focus (the buttons take none). */}
      <Show when={props.onQuick}>
        {(quick) => (
          <span class="row-quick">
            <For
              each={
                [
                  ["done", "check", "Done (E)"],
                  ["snooze", "clock", "Snooze (H)"],
                  ["star", "star", props.row.flagged ? "Unstar (S)" : "Star (S)"],
                ] as const
              }
            >
              {([what, icon, name]) => (
                <button
                  type="button"
                  tabIndex={-1}
                  title={name}
                  aria-label={name}
                  onMouseDown={(e) => (e.stopPropagation(), e.preventDefault())}
                  onDblClick={(e) => e.stopPropagation()}
                  onClick={(e) => (e.stopPropagation(), quick()(what))}
                >
                  <Icon name={icon} size={14} filled={what === "star" && props.row.flagged} />
                </button>
              )}
            </For>
          </span>
        )}
      </Show>
      <Show when={props.minutes}>
        {(m) => <span class="chip read-time">{m()} min read</span>}
      </Show>
      <Show when={props.row.snoozedUntil} fallback={<span class="date">{(props.dated ? underHeading : when)(props.row.date)}</span>}>
        {(due) => (
          <span class="date snoozed" title="Snoozed until then">
            <Icon name="clock" size={12} />
            {/* Under Today and Tomorrow the heading has the day. */}
            {props.dated && daysTo(due()) <= 1 ? clock(due()) : until(due())}
          </span>
        )}
      </Show>
    </div>
  );
}
