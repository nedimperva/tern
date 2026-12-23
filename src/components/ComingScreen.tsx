// Coming up (docs/design/ui.md §4.7c, canvas "Tern next ideas", 12): the days ahead the person's mail names, by day,
// each with the sentence it was read in. No calendar account, and nothing leaves this computer.

import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { api } from "../api";
import { remindAt } from "../app/actions";
import { aheadSources, answersGiven, comingFrom } from "../app/ahead";
import { open } from "../app/conversation";
import { asRow } from "../app/rows";
import { compose, mailTick, setToolScreen } from "../app/state";
import { showToast } from "../app/toast";
import { type Coming, comingDays, type ComingKind, type Source } from "../coming";
import type { Answer } from "../invite";
import { typing } from "../keys";
import { waitingSince } from "../listDays";
import { setSetting, settings } from "../settings";
import { Icon, type IconName } from "./Icon";
import { ScreenHead } from "./ScreenHead";
import { SnoozePicker } from "./SnoozePicker";

const ICONS: Record<ComingKind, IconName> = { plan: "calendar", yours: "message", theirs: "reply", bill: "file-text", booking: "hash", renewal: "repeat" };
const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "long" });
const longDay = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });

const label = (c: Coming) => (c.kind === "bill" ? "Due" : c.kind === "renewal" ? "Renews" : c.allDay ? "" : time.format(new Date(c.at * 1000)));
const whole = (c: Coming) => {
  const day = longDay.format(new Date(c.at * 1000));
  if (c.allDay) return day;
  return `${day}, ${time.format(new Date(c.at * 1000))}${c.end ? `–${time.format(new Date(c.end * 1000))}` : ""}`;
};

export function ComingScreen() {
  const [mails, setMails] = createSignal<Source[] | null>(null);
  const [failed, setFailed] = createSignal("");
  const [answers, setAnswers] = createSignal<ReadonlyMap<string, Answer>>(new Map());
  const load = async () => {
    try {
      const [found, given] = await Promise.all([aheadSources(), answersGiven()]);
      batch(() => (setAnswers(given), setMails(found)));
    } catch (e) {
      setFailed(String(e));
    }
  };
  const list = createMemo(() => comingFrom(mails() ?? [], answers()));
  const days = createMemo(() => comingDays(list()));
  const [at, setAt] = createSignal<string | null>(null);
  const current = () => list().find((c) => c.key === at()) ?? list()[0];
  const [reminding, setReminding] = createSignal<Coming | null>(null);
  // What was owed when this one was picked, so a ticked line stays to be unticked.
  const [owed, setOwed] = createSignal<Coming["owed"]>([]);
  createEffect(on(() => current()?.key, () => setOwed(current()?.owed ?? [])));

  const close = () => setToolScreen(null);
  const openMail = (c: Coming) => {
    close();
    void open(asRow(c.row), false);
  };
  const notADate = (c: Coming) => {
    const i = list().indexOf(c);
    const to = list()[i + 1] ?? list()[i - 1];
    setAt(to?.key ?? null);
    setSetting("comingHidden", [...settings.comingHidden, c.key].slice(-500));
    showToast(`Left out: ${c.what}`, [], undefined, () => {
      setSetting("comingHidden", settings.comingHidden.filter((k) => k !== c.key));
      setAt(c.key);
    });
  };
  const tick = (key: string) => setSetting("promisesDone", (settings.promisesDone.includes(key) ? settings.promisesDone.filter((k) => k !== key) : [...settings.promisesDone, key]).slice(-500));

  const point = (by: number) => {
    const c = list()[Math.max(0, Math.min(list().length - 1, list().indexOf(current()) + by))];
    if (!c) return;
    setAt(c.key);
    queueMicrotask(() => document.querySelector(".coming-row.active")?.scrollIntoView({ block: "nearest" }));
  };
  const onKey = (e: KeyboardEvent) => {
    if (reminding() || compose() !== null || typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    const c = current();
    const inDetail = e.target instanceof Element && !!e.target.closest(".coming-detail :is(button, input)");
    if (e.key === "Escape") close();
    else if (e.key === "ArrowDown" || e.key === "j") point(1);
    else if (e.key === "ArrowUp" || e.key === "k") point(-1);
    else if (!c) return;
    else if (e.key === "Enter" && !inDetail) openMail(c);
    else if (e.key === "h") setReminding(c);
    else if (e.key === "Delete") notADate(c);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  onMount(() => {
    void load();
    window.addEventListener("keydown", onKey, true);
  });
  onCleanup(() => window.removeEventListener("keydown", onKey, true));
  createEffect(on(mailTick, () => void load(), { defer: true }));

  return (
    <section class="tool-screen coming-screen" aria-label="Coming up">
      <ScreenHead title="Coming up" note="from your mail" onClose={close} />
      <Show when={mails()} fallback={<p class="quiet empty">{failed() || "Reading your mail…"}</p>}>
        <Show when={list().length} fallback={<p class="quiet empty">Your mail names no days ahead.</p>}>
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
                              onClick={() => setAt(c.key)}
                              onDblClick={() => openMail(c)}
                            >
                              <span class="time">{label(c)}</span>
                              <Icon name={ICONS[c.kind]} size={15} />
                              <span class="text">
                                <span class="what">{c.what}</span>
                                <span class="from">{c.from}</span>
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
                        {where()}{" "}
                        <button type="button" class="link" onClick={() => void api.openUrl(`https://www.openstreetmap.org/search?query=${encodeURIComponent(where())}`)} title="Open the map">
                          Map
                        </button>
                      </p>
                    )}
                  </Show>
                  <h3>Where Tern read it</h3>
                  <blockquote>
                    {c().read.before} <mark>{c().read.said}</mark> {c().read.after}
                  </blockquote>
                  <p class="quiet">
                    {c().row.fromName || c().row.fromAddr}, {waitingSince(c().row.date)}
                  </p>
                  <Show when={owed().length}>
                    <h3>You owe for it</h3>
                    <For each={owed()}>
                      {(p) => (
                        <label class="owed" classList={{ done: settings.promisesDone.includes(p.key) }}>
                          <input type="checkbox" checked={settings.promisesDone.includes(p.key)} onChange={() => tick(p.key)} />
                          <span>{p.text}</span>
                        </label>
                      )}
                    </For>
                  </Show>
                  <div class="acts">
                    <button type="button" class="primary" onClick={() => openMail(c())} title="Open the mail (Enter)">
                      Open the mail
                    </button>
                    <button type="button" class="word" onClick={() => setReminding(c())} title="The mail comes back to the inbox then (H)">
                      Remind me
                    </button>
                    <span class="spacer" />
                    <button type="button" class="word" onClick={() => notADate(c())} title="Leave it out of this list (Delete)">
                      Not a date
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
            onPick={(due) => (setReminding(null), void remindAt(c().row, due))}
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
