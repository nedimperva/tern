import { createEffect, createSignal, For, Show } from "solid-js";
import { api, type Mark } from "../api";
import { showComing } from "../app/ahead";
import { type Coming, shortName } from "../coming";
import type { Facts, Link } from "../facts";
import { clock, clockRange, daysTo } from "../times";
import { Icon } from "./Icon";

const day = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const dayYear = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const longDay = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" });

/** "Thu 6 Nov · 10:00–16:00", "Sun 20 Dec, €19.00 due". */
export function whenSaid(w: NonNullable<Facts["when"]>): string {
  const at = new Date(w.at * 1000);
  const d = (at.getFullYear() === new Date().getFullYear() ? day : dayYear).format(at);
  if (w.due) return `${d}, ${w.due}`;
  if (w.allDay) return d;
  return `${d} · ${w.end ? clockRange(w.at, w.end) : clock(w.at)}`;
}

/** "Standup is at the same time, 9:30–9:45". */
export const atOnceSaid = (c: Coming) => `${shortName(c)} is at the same time, ${c.end ? clockRange(c.at, c.end) : clock(c.at)}`;

/** What is wanted by when, its day said in full, as "Friday" alone could be the last one (idea 154): "They need our
 * answer by tomorrow, Friday 18 December". */
export function wantedSaid(w: NonNullable<Facts["when"]>): string {
  const away = daysTo(w.at);
  const full = longDay.format(new Date(w.at * 1000));
  const said = `${away === 0 ? "today, " : away === 1 ? "tomorrow, " : ""}${full}${w.allDay ? "" : `, ${clock(w.at)}`}`;
  const lead = /^(?:no(?:t)? later than|by|before|until|najkasnije do|do|prije)\s/i.exec(w.words ?? "")?.[0];
  const by = w.by ?? "";
  return lead && by.length <= 140 && by.includes(w.words!) ? by.replace(w.words!, () => `${lead}${said}`).replace(/[.!]$/, "") : `Wanted by ${said}`;
}

/** When a snooze for that day brings the mail back: an hour before a time, else 08:00 that morning. */
export function snoozeFor(w: NonNullable<Facts["when"]>): number {
  if (!w.allDay) return w.at - 3600;
  const d = new Date(w.at * 1000);
  d.setHours(8, 0, 0, 0);
  return d.getTime() / 1000;
}

function copy(text: string) {
  void navigator.clipboard.writeText(text).catch(() => {});
}

/** Details, at the top of the companion (docs/design/ui.md §4.2a–c): a newsletter's parts in reading view, what the
 * newest message holds, its links, and the person's marks. The open conversation draws it, as all of it is its own. */
export function Details(props: {
  facts: Facts | null;
  /** What else runs at the time it names. */
  atOnce: Coming | null;
  /** The headings of a newsletter in reading view. */
  contents: string[];
  onContents: (index: number) => void;
  /** "Links in this issue" for a newsletter, else "Links". */
  issue: boolean;
  onSnooze: (due: number) => void;
  marks: Mark[];
  /** The mark the keys are on. */
  current: number | null;
  /** Marks whose message is folded or whose text is gone. */
  hidden: (id: number) => boolean;
  onShowMark: (id: number) => void;
  onChanged: () => void;
  /** A mark just made with "Note": its field takes the keys. */
  noting: number | null;
}) {
  const facts = () => props.facts;
  const links = (): Link[] => facts()?.links ?? [];
  // Five links, then the rest on asking: a newsletter can carry a dozen.
  const [allLinks, setAllLinks] = createSignal(false);
  const shownLinks = () => (allLinks() || links().length <= 6 ? links() : links().slice(0, 5));
  const future = () => {
    const w = facts()?.when;
    return w && snoozeFor(w) > Date.now() / 1000 ? w : null;
  };
  // What was asked of the person is under Promises, for the whole conversation, so it is not repeated here.
  const found = () => !!facts() && !!(facts()!.when || facts()!.where || facts()!.codes.length);
  return (
    <div class="details">
      <Show when={props.contents.length > 1}>
        <section>
          <h2>In this issue</h2>
          <nav class="contents">
            <For each={props.contents}>{(h, i) => <button onClick={() => props.onContents(i())}>{h}</button>}</For>
          </nav>
        </section>
      </Show>
      <Show when={found()}>
        <section>
          <h2 title="Found on this computer, from the words of the mail">In this message</h2>
          <div class="facts">
            <Show when={facts()!.when}>
              {(w) => (
                <div class="fact">
                  <Icon name="calendar" size={15} />
                  <span class="what">{whenSaid(w())}</span>
                  <Show when={future()}>
                    {(f) => (
                      <button class="link" onClick={() => props.onSnooze(snoozeFor(f()))} title="Snooze it until then; it comes back unread">
                        Snooze
                      </button>
                    )}
                  </Show>
                </div>
              )}
            </Show>
            <Show when={props.atOnce}>
              {(c) => (
                <div class="fact clash">
                  <Icon name="clock" size={15} />
                  <span class="what">{atOnceSaid(c())}</span>
                  <button class="link" onClick={() => showComing(c().key)} title="Open it in Coming up">
                    Show
                  </button>
                </div>
              )}
            </Show>
            <Show when={facts()!.where}>
              {(where) => (
                <div class="fact">
                  <Icon name="map-pin" size={15} />
                  <span class="what">{where()}</span>
                  <button class="link" onClick={() => api.openUrl(`https://www.openstreetmap.org/search?query=${encodeURIComponent(where())}`)} title="Open the map">
                    Map
                  </button>
                </div>
              )}
            </Show>
            <For each={facts()!.codes}>
              {(code) => (
                <div class="fact">
                  <Icon name="hash" size={15} />
                  <span class="what">
                    <span class="code">{code.value}</span> <span class="kind">{code.label}</span>
                  </span>
                  <button class="link" onClick={() => copy(code.value)} aria-label={`Copy ${code.label}`}>
                    Copy
                  </button>
                </div>
              )}
            </For>
          </div>
        </section>
      </Show>
      <Show when={links().length}>
        <section>
          <h2>{props.issue ? "Links in this issue" : "Links"}</h2>
          <div class="links">
            <For each={shownLinks()}>
              {(l) => (
                <button class="link-card" title={l.href} onClick={() => api.openUrl(l.href)}>
                  <span class="text">{l.text}</span>
                  <span class="host">{l.host}</span>
                </button>
              )}
            </For>
            <Show when={shownLinks().length < links().length}>
              <button class="more" onClick={() => setAllLinks(true)}>
                {links().length - shownLinks().length} more
              </button>
            </Show>
          </div>
        </section>
      </Show>
      {/* An empty part says nothing worth the room: selecting text offers Mark by itself. */}
      <Show when={props.marks.length}>
        <section>
          <h2 title="[ and ] go from mark to mark">Your marks</h2>
          <div class="marks">
            <For each={props.marks}>
              {(m) => <MarkCard mark={m} on={props.current === m.id} hidden={props.hidden(m.id)} noting={props.noting === m.id} onShow={() => props.onShowMark(m.id)} onChanged={props.onChanged} />}
            </For>
          </div>
        </section>
      </Show>
    </div>
  );
}

function MarkCard(props: { mark: Mark; on: boolean; hidden: boolean; noting: boolean; onShow: () => void; onChanged: () => void }) {
  let field: HTMLTextAreaElement | undefined;
  createEffect(() => props.noting && field?.focus());
  const save = (note: string) => {
    if (note.trim() !== props.mark.note) void api.setMarkNote(props.mark.id, note).then(props.onChanged);
  };
  return (
    <div class="mark" classList={{ on: props.on }}>
      <button class="passage" onClick={props.onShow} title={props.hidden ? "In a folded message: opens it" : "Show it in the message"}>
        {props.mark.text}
      </button>
      <textarea
        ref={field}
        aria-label="Note, only on this computer"
        placeholder="Add a note"
        value={props.mark.note}
        rows={2}
        onBlur={(e) => save(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
      <button class="remove" aria-label="Remove this mark" title="Remove this mark" onClick={() => void api.deleteMark(props.mark.id).then(props.onChanged)}>
        <Icon name="x" size={12} />
      </button>
    </div>
  );
}
