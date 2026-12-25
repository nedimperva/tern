// Coming up (docs/design/ui.md §4.7c): the days ahead the person's mail names and their calendars hold, by day, each
// with the sentence it was read in. An invitation is answered here, with what else runs at the same time said beside it
// (idea 162). The mail is read on this computer; calendars come from src/app/calendars.ts.

import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { api } from "../api";
import { remindAt } from "../app/actions";
import { calendarAccounts, hasCalendars, lookAgain } from "../app/calendars";
import { aheadError, backAt, coming, comingAt, readAhead, setComingAt } from "../app/ahead";
import { leaveScreen, openFrom } from "../app/conversation";
import { CHOICES, sayTo } from "../app/inviting";
import { asRow } from "../app/rows";
import { pledgeDone, tickPledge } from "../app/settled";
import { hasKeys, setSettingsOpen } from "../app/state";
import { showToast } from "../app/toast";
import { mostDays } from "../calendars";
import { type Coming, clashes, comingDays, type ComingKind, shortName } from "../coming";
import { typing } from "../keys";
import { waitingSince } from "../listDays";
import { setSetting, settings } from "../settings";
import { clock, clockRange, daysTo, until } from "../times";
import { Icon, type IconName } from "./Icon";
import { createFind, ScreenHead } from "./ScreenHead";
import { SnoozePicker } from "./SnoozePicker";

const ICONS: Record<ComingKind, IconName> = { plan: "calendar", event: "calendar", yours: "message", theirs: "reply", bill: "file-text", booking: "hash", renewal: "repeat" };
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "long" });
const longDay = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });

const label = (c: Coming) => (c.kind === "bill" ? "Due" : c.kind === "renewal" ? "Renews" : c.allDay ? "" : clock(c.at));
const whole = (c: Coming) => {
  const day = longDay.format(new Date(c.at * 1000));
  // It ends at the midnight after its last day.
  if (c.allDay) return c.end && daysTo(c.end - 1, c.at * 1000) > 0 ? `${day}, until ${longDay.format(new Date((c.end - 1) * 1000))}` : day;
  return `${day}, ${c.end ? clockRange(c.at, c.end) : clock(c.at)}`;
};
/** How far ahead a calendar's own events are listed, in days; and those that are on most days, like a standup. */
const FAR = 60;
const FAR_DAILY = 7;

export function ComingScreen() {
  const find = createFind();
  const all = () => coming() ?? [];
  const [far, setFar] = createSignal(false);
  const daily = createMemo(() => mostDays(all()));
  const isDaily = (c: Coming) => daily().has(c.calendar?.uid ?? "");
  const near = (c: Coming) => c.kind !== "event" || far() || !!find.typed() || c.key === comingAt() || daysTo(c.at) <= (isDaily(c) ? FAR_DAILY : FAR);
  const list = createMemo(() => all().filter((c) => near(c) && find.matches(`${c.what} ${c.from} ${c.where ?? ""}`)));
  /** What is not listed, in words: "Standup after the next 7 days, and your calendars after the next 60." */
  const leftOut = createMemo(() => {
    const out = all().filter((c) => !near(c));
    const names = [...new Set(out.filter(isDaily).map((c) => c.what))];
    return [
      names.length ? `${names[0]}${names.length === 2 ? ` and ${names[1]}` : names.length > 2 ? ` and ${names.length - 1} more` : ""} after the next ${FAR_DAILY} days` : "",
      out.some((c) => daysTo(c.at) > FAR) ? `your calendars after the next ${FAR}${names.length ? "" : " days"}` : "",
    ]
      .filter(Boolean)
      .join(", and ");
  });
  const days = createMemo(() => comingDays(list()));
  const current = () => list().find((c) => c.key === comingAt()) ?? list()[0];
  const [reminding, setReminding] = createSignal<Coming | null>(null);
  // What was owed when this one was picked, so a ticked line stays to be unticked.
  const [owed, setOwed] = createSignal<Coming["owed"]>([]);
  createEffect(on(() => current()?.key, () => setOwed(current()?.owed ?? [])));

  const openMail = (c: Coming) => {
    setComingAt(c.key);
    if (c.row) void openFrom("coming", asRow(c.row));
    else if (c.calendar?.link) void api.openUrl(c.calendar.link);
  };
  /** The one under the row that leaves takes its place. */
  const next = (c: Coming) => {
    const i = list().indexOf(c);
    setComingAt((list()[i + 1] ?? list()[i - 1])?.key ?? null);
  };
  const notADate = (c: Coming) => {
    next(c);
    setSetting("comingHidden", [...settings.comingHidden, c.key].slice(-500));
    showToast(`Left out: ${c.what}`, [], undefined, () => {
      setSetting("comingHidden", settings.comingHidden.filter((k) => k !== c.key));
      setComingAt(c.key);
    });
  };
  const remind = (c: Coming, due: number) => {
    setReminding(null);
    void remindAt(c.row!, due).then(readAhead);
  };

  /** What runs at the same time, for hours that the person has not turned down. */
  const beside = (c: Coming) => (c.kind === "plan" || c.kind === "event" || c.kind === "booking" ? clashes(c, all().filter((o) => o.kind !== "yours" && o.kind !== "theirs")) : []);
  /** Under the name: who, what became of it, and a clash said on the one that can still be answered. */
  const under = (c: Coming) => {
    const at = backAt(c.row);
    const clash = c.invite?.open && !c.invite.answer ? beside(c)[0] : undefined;
    return [
      c.from,
      c.kind === "plan" && !c.invite && !c.allDay && c.end && beside(c).length ? `until ${clock(c.end)}` : "",
      clash ? `at the same time as ${shortName(clash)}` : "",
      at ? `reminder on ${until(at)}` : "",
    ]
      .filter(Boolean)
      .join(", ");
  };

  const point = (by: number) => {
    const c = list()[Math.max(0, Math.min(list().length - 1, list().indexOf(current()) + by))];
    if (!c) return;
    setComingAt(c.key);
    queueMicrotask(() => document.querySelector(".coming-row.active")?.scrollIntoView({ block: "nearest" }));
  };
  const onKey = (e: KeyboardEvent) => {
    if (!hasKeys("coming") || reminding() || e.ctrlKey || e.metaKey || e.altKey) return;
    const searching = find.inside(e);
    if (typing(e) && !searching) return;
    const c = current();
    const inDetail = e.target instanceof Element && !!e.target.closest(".coming-detail :is(button, input), .screen-head button");
    if (find.key(e)) void 0;
    else if (e.key === "Escape") leaveScreen();
    else if (e.key === "ArrowDown" || (e.key === "j" && !searching)) point(1);
    else if (e.key === "ArrowUp" || (e.key === "k" && !searching)) point(-1);
    else if (!c) return;
    else if (e.key === "Enter" && !inDetail) openMail(c);
    else if (searching) return;
    else if (e.key === "h" && c.row) setReminding(c);
    else if (e.key === "Delete") notADate(c);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  onMount(() => {
    void readAhead();
    lookAgain();
    window.addEventListener("keydown", onKey, true);
    // Opened at one thing, from the morning or an invitation.
    if (comingAt()) requestAnimationFrame(() => document.querySelector(".coming-row.active")?.scrollIntoView({ block: "center" }));
  });
  onCleanup(() => window.removeEventListener("keydown", onKey, true));

  return (
    <section class="tool-screen coming-screen" aria-label="Coming up">
      <ScreenHead title="Coming up" count={list().length} hint={hasCalendars() ? "From your mail and your calendars" : "From your mail"} find={find} findHint="Find by name, person or place" />
      <Show when={coming()} fallback={<p class="quiet empty">{aheadError() || "Reading your mail…"}</p>}>
        <Show when={list().length} fallback={<p class="quiet empty">{find.typed() ? "Nothing ahead by those words." : hasCalendars() ? "Nothing ahead in your mail or calendars." : "Your mail names no days ahead."}</p>}>
          <div class="coming-body">
            <div class="screen-list">
              <For each={days()}>
                {(d) => (
                  <>
                    <Show when={d.month}>
                      <h2 class="coming-month">{d.month}</h2>
                    </Show>
                    <section class="coming-day" classList={{ today: d.today }} aria-label={longDay.format(d.date)}>
                      <div class="date">
                        <strong>{d.date.getDate()}</strong>
                        <span>{d.today ? "Today" : weekday.format(d.date)}</span>
                      </div>
                      <div class="rows">
                        <For each={d.rows}>
                          {(c) => (
                            <button
                              type="button"
                              class="coming-row"
                              classList={{ active: current()?.key === c.key }}
                              aria-current={current()?.key === c.key ? "true" : undefined}
                              onClick={() => setComingAt(c.key)}
                              onDblClick={() => openMail(c)}
                            >
                              <span class="time">{label(c)}</span>
                              <Show when={c.calendar} fallback={<Icon name={ICONS[c.kind]} size={15} />}>
                                {(cal) => <span class="calendar-dot" title={cal().name} style={{ "--label": cal().colour }} />}
                              </Show>
                              <span class="text">
                                <span class="what">{c.what}</span>
                                <span class="from">{under(c)}</span>
                              </span>
                              <Show when={c.amount}>
                                <span class="amount">{c.amount}</span>
                              </Show>
                            </button>
                          )}
                        </For>
                      </div>
                    </section>
                  </>
                )}
              </For>
              <Show when={leftOut()}>
                <p class="coming-foot">
                  Not listed: {leftOut()}.{" "}
                  <button type="button" class="link" onClick={() => setFar(true)}>
                    Show everything
                  </button>
                </p>
              </Show>
              <Show when={!calendarAccounts().length && !find.typed()}>
                <p class="coming-foot">
                  These are the days your mail names.{" "}
                  <button type="button" class="link" onClick={() => setSettingsOpen("Calendars")}>
                    Add your Google Calendar
                  </button>
                </p>
              </Show>
            </div>
            <Show when={current()}>
              {(c) => (
                <aside class="coming-detail" aria-label={c().what}>
                  <h2>{c().what}</h2>
                  <p class="line">
                    {whole(c())}
                    <Show when={c().amount}>, {c().amount}</Show>
                  </p>
                  <Show when={c().where}>
                    {(where) => (
                      <p class="line">
                        <Show when={/^https:\/\/\S+$/.test(where())} fallback={where()}>
                          {new URL(where()).hostname}
                        </Show>{" "}
                        <button
                          type="button"
                          class="link"
                          onClick={() => void api.openUrl(/^https:\/\/\S+$/.test(where()) ? where() : `https://www.openstreetmap.org/search?query=${encodeURIComponent(where())}`)}
                          title={/^https:\/\/\S+$/.test(where()) ? where() : "Open the map"}
                        >
                          {/^https:\/\/\S+$/.test(where()) ? "Join" : "Map"}
                        </button>
                      </p>
                    )}
                  </Show>
                  <For each={beside(c())}>
                    {(o) => (
                      <p class="line clash">
                        <span class="dot" />
                        <button type="button" class="link" onClick={() => setComingAt(o.key)} title={o.what}>
                          At the same time as {shortName(o)}, {o.end ? clockRange(o.at, o.end) : clock(o.at)}
                        </button>
                      </p>
                    )}
                  </For>
                  <Show when={backAt(c().row)}>{(due) => <p class="line">The mail comes back {until(due())}</p>}</Show>
                  <Show
                    when={c().row}
                    fallback={
                      <>
                        <h3>From your calendar</h3>
                        <p class="line calendar-line">
                          <span class="calendar-dot" style={{ "--label": c().calendar?.colour }} />
                          {c().calendar?.name}
                        </p>
                      </>
                    }
                  >
                    {(row) => (
                      <>
                        <h3>Where Tern read it</h3>
                        <blockquote>
                          {c().read.before} <mark>{c().read.said}</mark> {c().read.after}
                        </blockquote>
                        <p class="quiet">
                          {row().fromName || row().fromAddr}, {waitingSince(row().date)}
                        </p>
                        <Show when={c().calendar}>
                          {(cal) => (
                            <p class="line calendar-line">
                              <span class="calendar-dot" style={{ "--label": cal().colour }} />
                              Also in {cal().name}
                              <Show when={cal().link}>
                                {(link) => (
                                  <button type="button" class="link" onClick={() => void api.openUrl(link())} title="Open it in Google Calendar">
                                    Open
                                  </button>
                                )}
                              </Show>
                            </p>
                          )}
                        </Show>
                      </>
                    )}
                  </Show>
                  <Show when={owed().length}>
                    <h3>You owe for it</h3>
                    <For each={owed()}>
                      {(p) => (
                        <label class="owed" classList={{ done: pledgeDone(p.key) }}>
                          <input type="checkbox" checked={pledgeDone(p.key)} onChange={() => void tickPledge(p, c().row!, owed())} />
                          <span>{p.text}</span>
                        </label>
                      )}
                    </For>
                  </Show>
                  <Show when={c().invite?.open && c().row}>
                    <fieldset class="answers" aria-label="Your answer">
                      <For each={CHOICES}>
                        {([id, name]) => {
                          const on = () => c().invite!.answer === id;
                          return (
                            <button
                              type="button"
                              aria-pressed={on()}
                              classList={{ primary: on() || (!c().invite!.answer && id === "yes"), word: !on() && (!!c().invite!.answer || id !== "yes") }}
                              disabled={on()}
                              onClick={() => {
                                const it = c();
                                // Turned down, it leaves the list.
                                if (id === "no") next(it);
                                void sayTo(it.row!, it.invite!.file, id, "", () => setComingAt(it.key));
                              }}
                            >
                              <Show when={on()}>
                                <Icon name="check" size={14} />
                              </Show>
                              {name}
                            </button>
                          );
                        }}
                      </For>
                    </fieldset>
                  </Show>
                  <div class="acts">
                    <Show when={c().row || c().calendar?.link}>
                      <button type="button" classList={{ primary: !c().invite?.open, word: !!c().invite?.open }} onClick={() => openMail(c())} title={c().row ? "Open the mail (Enter)" : "Open it in the browser (Enter)"}>
                        {c().row ? "Open the mail" : "Open in Google Calendar"}
                      </button>
                    </Show>
                    <Show when={c().row}>
                      <button type="button" class="word" onClick={() => setReminding(c())} title="The mail comes back to the inbox then (H)">
                        {backAt(c().row) ? "Change the reminder" : "Remind me"}
                      </button>
                    </Show>
                    <span class="spacer" />
                    <button type="button" class="word" onClick={() => notADate(c())} title="Leave it out of this list (Delete)">
                      {c().row && !c().invite ? "Not a date" : "Leave it out"}
                    </button>
                  </div>
                </aside>
              )}
            </Show>
          </div>
        </Show>
      </Show>
      <Show when={reminding()}>
        {(c) => (
          <SnoozePicker
            count={1}
            title="Remind me"
            verb="Remind me"
            says={(due) => `The mail comes back to the inbox ${due}`}
            fromMail={async () => timesBefore(c())}
            onPick={(due) => remind(c(), due)}
            onClose={() => setReminding(null)}
          />
        )}
      </Show>
    </section>
  );
}

/** The day before, and that morning or an hour before: what the picker offers first. */
function timesBefore(c: Coming) {
  const day = new Date(c.at * 1000);
  const on = (back: number, hour: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate() - back, hour).getTime() / 1000;
  const times = [
    { name: "The day before", due: on(1, 9) },
    { name: "That morning", due: on(0, 8) },
    ...(c.allDay ? [] : [{ name: "An hour before", due: c.at - 3600 }]),
  ].filter((t) => t.due > Date.now() / 1000 + 60);
  return { times: times.slice(0, 2), day: c.at };
}
