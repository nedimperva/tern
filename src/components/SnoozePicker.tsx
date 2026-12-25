import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { api } from "../api";
import { coming, dayNotes, readAhead } from "../app/ahead";
import { dayKey, monthGrid } from "../dateRange";
import type { MailTimes } from "../snoozeTimes";
import { clock, until } from "../times";
import { Icon } from "./Icon";

/** The choices before anything is typed; each is what the engine's time reader understands. */
export type Preset = { name: string; text: string };
const PRESETS: Preset[] = [
  { name: "Later today", text: "later" },
  { name: "This evening", text: "tonight" },
  { name: "Tomorrow", text: "tomorrow" },
  { name: "This weekend", text: "weekend" },
  { name: "Next week", text: "next week" },
];

type Choice = { name: string; due: number; said?: string };

const monthName = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });
const WEEK = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(undefined, { weekday: "narrow" }).format(new Date(2026, 10, 16 + i)));
const longDay = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });
const shortDay = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "long", day: "numeric" });
/** "today at 6:00 PM", "on Thursday, December 31 at 9:00 AM". */
const said = (due: number) => {
  const d = new Date(due * 1000);
  return `${dayKey(d) === dayKey(new Date()) ? "today" : `on ${longDay.format(d)}`} at ${clock(due)}`;
};
/** The hour a day picked in the month means, as "tomorrow" does. */
const MORNING = 8;

/** `h`: until when a conversation is snoozed. Times made from the mail lead (§4.6), then the usual ones; typing
 * reads a time ("tomorrow 9am", "3h", "mon", "dec 3"), and the month picks a day. Compose uses the same picker for
 * Send later and Remind me, with its own title and words. */
export function SnoozePicker(props: {
  count: number;
  onPick: (due: number) => void;
  onClose: () => void;
  title?: string;
  placeholder?: string;
  presets?: Preset[];
  /** The button's word, and the line beside it for a time. */
  verb?: string;
  says?: (when: string) => string;
  /** Said under that line, when it needs saying. */
  note?: string;
  /** Times the mail itself names, read when the picker opens. */
  fromMail?: () => Promise<MailTimes>;
}) {
  const [presets, setPresets] = createSignal<Choice[]>([]);
  const [typed, setTyped] = createSignal("");
  const [parsed, setParsed] = createSignal<number | null>(null);
  const [index, setIndex] = createSignal(0);
  const [mail, setMail] = createSignal<MailTimes>({ times: [], day: null });
  /** The day under the mouse, whose things are named below the month; else the one in hand. */
  const [over, setOver] = createSignal<Date | null>(null);
  /** A day picked in the month, instead of a line of the list. */
  const [picked, setPicked] = createSignal<number | null>(null);
  const today = new Date();
  const [month, setMonth] = createSignal(new Date(today.getFullYear(), today.getMonth(), 1));
  let input!: HTMLInputElement;

  onMount(() => {
    void props.fromMail?.().then((m) => {
      setMail(m);
      if (index() > 0 && !typed().trim()) setIndex(index() + m.times.length);
    }, () => {});
    // A window of its own (a mail opened in one) has not read the days ahead yet.
    if (!coming()) void readAhead();
  });
  onMount(async () => {
    const out: Choice[] = [];
    for (const p of props.presets ?? PRESETS) {
      const due = await api.parseWhen(p.text);
      // "This evening" is gone once the evening has started.
      if (due != null) out.push({ name: p.name, due });
    }
    setPresets(out);
  });
  let asked = 0;
  createEffect(
    on(typed, async (text) => {
      const ticket = ++asked;
      const due = text.trim() ? await api.parseWhen(text) : null;
      if (ticket === asked) (setParsed(due), setIndex(0), setPicked(null));
    }),
  );
  const choices = (): Choice[] => {
    // A usual time the mail already offers is not offered twice.
    if (!typed().trim()) return [...mail().times, ...presets().filter((p) => !mail().times.some((t) => Math.abs(t.due - p.due) < 1800))];
    const due = parsed();
    return due == null ? [] : [{ name: typed().trim(), due }];
  };
  const chosen = () => picked() ?? choices()[index()]?.due ?? null;
  /** What is on the day pointed at, or on the one in hand: "Tue 5 January: Dr. Okafor's practice, 8:30". */
  const onDay = () => {
    const d = over() ?? (chosen() == null ? null : new Date(chosen()! * 1000));
    const things = d && dayNotes().get(dayKey(d));
    if (!d || !things) return "";
    return `${shortDay.format(d)}: ${things.slice(0, 2).join("; ")}${things.length > 2 ? `; ${things.length - 2} more` : ""}`;
  };
  const lineAt = (i: number) => (setPicked(null), setIndex(i));
  // The month follows the time in hand.
  createEffect(
    on(chosen, (due) => {
      if (due == null) return;
      const d = new Date(due * 1000);
      setMonth((m) => (m.getFullYear() === d.getFullYear() && m.getMonth() === d.getMonth() ? m : new Date(d.getFullYear(), d.getMonth(), 1)));
    }),
  );
  const pickDay = (d: Date) => {
    const due = Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate(), MORNING).getTime() / 1000);
    // Today's morning has passed: an hour from now, as "later" would.
    setPicked(due * 1000 > Date.now() ? due : Math.floor(Date.now() / 1000) + 3600);
    input.focus();
  };

  // 1–5 on an empty field pick that time (idea 38). A time typed with a digit first ("3h") must still work, so the
  // pick waits a moment: a second key before then makes the digit the start of what is typed.
  let digitTimer: number | undefined;
  const pending = { digit: "" };
  const cancelDigit = () => {
    clearTimeout(digitTimer);
    const d = pending.digit;
    pending.digit = "";
    return d;
  };
  onCleanup(() => clearTimeout(digitTimer));
  const onKeyDown = (e: KeyboardEvent) => {
    const list = choices();
    const waiting = cancelDigit();
    if (waiting && e.key.length === 1) {
      // Typing went on: the digit belongs to the text, before this key.
      setTyped(waiting + typed());
      (e.currentTarget as HTMLInputElement).value = typed();
      return;
    }
    if (!typed() && /^[1-9]$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey && list[Number(e.key) - 1]) {
      e.preventDefault();
      pending.digit = e.key;
      lineAt(Number(e.key) - 1);
      const pick = list[Number(e.key) - 1];
      digitTimer = window.setTimeout(() => {
        pending.digit = "";
        props.onPick(pick.due);
      }, 350);
      return;
    }
    if (e.key === "Escape") props.onClose();
    else if (e.key === "ArrowDown") lineAt((index() + 1) % Math.max(1, list.length));
    else if (e.key === "ArrowUp") lineAt((index() - 1 + list.length) % Math.max(1, list.length));
    else if (e.key === "Enter") {
      const due = chosen();
      if (due != null) props.onPick(due);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a click beside the dialog closes it, as Esc does
    <div class="overlay" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div class="command-bar snooze" role="dialog" aria-modal="true" aria-label={props.title ?? "Snooze"}>
        <div class="head">
          <strong>{props.title ?? (props.count === 1 ? "Snooze" : `Snooze ${props.count} conversations`)}</strong>
          <input
            ref={(el) => ((input = el), queueMicrotask(() => el.focus()))}
            aria-label="Until when"
            placeholder={props.placeholder ?? "tomorrow 9am, 3h, mon, dec 28"}
            value={typed()}
            onInput={(e) => setTyped(e.currentTarget.value)}
            onKeyDown={onKeyDown}
          />
          <button type="button" class="icon-button" aria-label="Close" title="Close (Esc)" onClick={props.onClose}>
            <Icon name="x" size={15} />
          </button>
        </div>
        <div class="snooze-body">
          <ul>
            <For
              each={choices()}
              fallback={<li class="none">{typed().trim() ? "Not a time Tern can read, or it has passed" : ""}</li>}
            >
              {(c, i) => (
                <>
                  <Show when={!typed().trim() && mail().times.length > 0 && (i() === 0 || i() === mail().times.length)}>
                    <li class="snooze-group">{i() === 0 ? "From this mail" : "Or"}</li>
                  </Show>
                  <li
                    classList={{ active: picked() == null && i() === index(), said: !!c.said }}
                    onMouseMove={() => i() !== index() && lineAt(i())}
                    onMouseDown={() => props.onPick(c.due)}
                  >
                    <Show when={!typed().trim() && i() < 9}>
                      <kbd class="pick-key">{i() + 1}</kbd>
                    </Show>
                    <span class="name">
                      {c.name}
                      <Show when={c.said}>
                        <span class="why">{c.said}</span>
                      </Show>
                    </span>
                    <span class="when">{until(c.due)}</span>
                  </li>
                </>
              )}
            </For>
          </ul>
          <div class="calendar">
            <div class="cal-head">
              <strong>{monthName.format(month())}</strong>
              <button
                type="button"
                class="icon-button"
                onClick={() => setMonth(new Date(month().getFullYear(), month().getMonth() - 1, 1))}
                aria-label="Previous month"
                disabled={month() <= today}
              >
                <Icon name="chevron-left" size={15} />
              </button>
              <button type="button" class="icon-button" onClick={() => setMonth(new Date(month().getFullYear(), month().getMonth() + 1, 1))} aria-label="Next month">
                <Icon name="chevron-right" size={15} />
              </button>
            </div>
            {/* biome-ignore lint/a11y/noStaticElementInteractions: pointing only names what each day's own label says too */}
            <div class="cal-grid" onMouseLeave={() => setOver(null)}>
              <For each={WEEK}>{(w) => <span class="wd">{w}</span>}</For>
              <For each={monthGrid(month().getFullYear(), month().getMonth()).flat()}>
                {(d) => {
                  if (!d) return <span />;
                  const k = dayKey(d);
                  const on = () => chosen() != null && dayKey(new Date(chosen()! * 1000)) === k;
                  const taken = () => dayNotes().get(k);
                  const named = () => mail().day != null && dayKey(new Date(mail().day! * 1000)) === k;
                  return (
                    <button
                      type="button"
                      disabled={k < dayKey(today)}
                      aria-pressed={on()}
                      aria-label={`${longDay.format(d)}${named() ? ", the day in the mail" : ""}${taken() ? `, ${taken()!.join("; ")}` : ""}`}
                      classList={{ today: k === dayKey(today), end: on(), named: named(), taken: k >= dayKey(today) && !!taken() }}
                      onMouseEnter={() => setOver(d)}
                      onFocus={() => setOver(d)}
                      onBlur={() => setOver(null)}
                      onClick={() => pickDay(d)}
                      onDblClick={() => props.onPick(chosen()!)}
                    >
                      {d.getDate()}
                    </button>
                  );
                }}
              </For>
            </div>
            <Show when={dayNotes().size || mail().day != null}>
              <p class="cal-key">
                <Show when={mail().day != null}>
                  <span>
                    <i class="named" /> The day in the mail
                  </span>
                </Show>
                <Show when={dayNotes().size}>
                  <span>
                    <i class="taken" /> Something is on
                  </span>
                </Show>
              </p>
              <p class="cal-day">{onDay()}</p>
            </Show>
          </div>
        </div>
        <div class="snooze-foot">
          <p>
            <Show when={chosen()}>{(due) => (props.says ?? ((w: string) => `Back ${w}, or sooner if someone replies`))(said(due()))}</Show>
            <Show when={props.note}>
              <span>{props.note}</span>
            </Show>
          </p>
          <button type="button" class="primary" disabled={chosen() == null} onClick={() => props.onPick(chosen()!)}>
            {props.verb ?? "Snooze"}
          </button>
        </div>
      </div>
    </div>
  );
}
