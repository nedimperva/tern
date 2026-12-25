// Waiting for a reply (docs/design/ui.md §4.7b): the conversations where the person asked last, longest first, and
// beside them the conversation of the one in hand with the question marked (idea 161), so a nudge is sent without
// opening the mail. Nothing here is sent or moved without a press.

import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { api, type ThreadMessage } from "../api";
import { isMine } from "../app/actions";
import { aheadError, readAhead, waitingList } from "../app/ahead";
import { respondTo } from "../app/composing";
import { leaveScreen, openFrom } from "../app/conversation";
import { letGo, reminding, sendNudge, setReminding, waitNames, waitSaid } from "../app/settled";
import { hasKeys, mailTick } from "../app/state";
import { bareSubject } from "../coming";
import { typing } from "../keys";
import { when } from "../listDays";
import { clock, daysTo } from "../times";
import { askAt, nudges, type Waiting, waitingGroups, waitingKey } from "../waiting";
import { newWords } from "../words";
import { Avatar } from "./ConversationView";
import { createFind, ScreenHead } from "./ScreenHead";

const seconds = () => Math.floor(Date.now() / 1000);

export function WaitingScreen() {
  const find = createFind();
  const list = createMemo(() => (waitingList() ?? []).filter((w) => find.matches(`${waitNames(w)} ${w.to.map((p) => p.email).join(" ")} ${w.subject} ${w.ask ?? ""}`)));
  const groups = createMemo(() => waitingGroups(list(), seconds()));
  const flat = createMemo(() => groups().flatMap((g) => g.rows));
  const [at, setAt] = createSignal<string | null>(null);
  const current = () => flat().find((w) => waitingKey(w) === at()) ?? flat()[0];
  const [line, setLine] = createSignal(0);
  createEffect(on(() => current() && waitingKey(current()), () => setLine(0)));
  const nudge = (w: Waiting) => nudges(w.to, w.text)[line() % 3];

  /** The row under the one that leaves takes its place. */
  const next = (w: Waiting) => {
    const i = flat().indexOf(w);
    const to = flat()[i + 1] ?? flat()[i - 1];
    setAt(to ? waitingKey(to) : null);
  };
  const openMail = (w: Waiting) => {
    setAt(waitingKey(w));
    void openFrom("waiting", w);
  };
  const drop = (w: Waiting) => {
    next(w);
    letGo(w, () => setAt(waitingKey(w)));
  };
  const send = (w: Waiting) => {
    const text = nudge(w);
    next(w);
    void sendNudge(w, text, () => setAt(waitingKey(w)));
  };

  const point = (by: number) => {
    const i = Math.max(0, Math.min(flat().length - 1, flat().indexOf(current()) + by));
    const w = flat()[i];
    if (!w) return;
    setAt(waitingKey(w));
    queueMicrotask(() => document.querySelector(".wait-row.active")?.scrollIntoView({ block: "nearest" }));
  };
  const onKey = (e: KeyboardEvent) => {
    if (!hasKeys("waiting") || reminding() || e.ctrlKey || e.metaKey || e.altKey) return;
    const searching = find.inside(e);
    if (typing(e) && !searching) return;
    const w = current();
    const onButton = e.target instanceof HTMLButtonElement && !e.target.matches(".wait-head");
    if (find.key(e)) void 0;
    else if (e.key === "Escape") leaveScreen();
    else if (e.key === "ArrowDown" || (e.key === "j" && !searching)) point(1);
    else if (e.key === "ArrowUp" || (e.key === "k" && !searching)) point(-1);
    else if (!w) return;
    else if (e.key === "Enter" && !onButton) openMail(w);
    else if (searching) return;
    else if (e.key === "r") void respondTo(w.id, nudge(w));
    else if (e.key === "h") setReminding(w);
    else if (e.key === "e") drop(w);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  onMount(() => {
    void readAhead();
    window.addEventListener("keydown", onKey, true);
  });
  onCleanup(() => window.removeEventListener("keydown", onKey, true));

  const said = (w: Waiting) => (w.ask ? `You asked: ${w.ask}` : `You wrote: ${w.snippet}`);
  return (
    <section class="tool-screen waiting-screen" aria-label="Waiting for a reply">
      <ScreenHead title="Waiting" count={list().length} find={find} findHint="Find by person, subject or question" />
      <div class="screen-body">
        <div class="screen-list">
          <Show when={waitingList()} fallback={<p class="quiet empty">{aheadError() || "Reading your mail…"}</p>}>
            <For each={groups()} fallback={<p class="quiet empty">{find.typed() ? "Nothing here by those words." : "Nobody owes you an answer."}</p>}>
              {(g) => (
                <>
                  <h3 class="day">{g.title}</h3>
                  <For each={g.rows}>
                    {(w) => {
                      const active = () => current() === w;
                      return (
                        <div class="wait-row" classList={{ active: active(), long: g.title === "More than a week" }}>
                          <button type="button" class="wait-head" aria-expanded={active()} onClick={() => setAt(waitingKey(w))} onDblClick={() => openMail(w)}>
                            <Avatar addr={w.to[0].email} name={w.to[0].name} />
                            <span class="text">
                              <span class="top">
                                <strong>{waitNames(w)}</strong>
                                <span class="subject">{bareSubject(w.subject)}</span>
                              </span>
                              <span class="ask">{said(w)}</span>
                            </span>
                            <span class="since">{waitSaid(w)}</span>
                          </button>
                          <Show when={active()}>
                            <div class="wait-nudge">
                              <p class="quiet">
                                <span>A short nudge, sent as a reply in the same conversation</span>
                                <button type="button" class="link" onClick={() => setLine(line() + 1)}>
                                  Another line
                                </button>
                              </p>
                              <p class="words">{nudge(w)}</p>
                              <div class="acts">
                                <button type="button" class="primary" onClick={() => send(w)}>
                                  Send nudge
                                </button>
                                <button type="button" class="word" onClick={() => void respondTo(w.id, nudge(w))} title="Opens it in compose (R)">
                                  Write it myself
                                </button>
                                <span class="spacer" />
                                <button type="button" class="word" onClick={() => setReminding(w)} title="Remind me if nobody answers by then (H)">
                                  Remind me
                                </button>
                                <button type="button" class="word" onClick={() => drop(w)} title="It stops waiting here. The mail stays (E)">
                                  Let it go
                                </button>
                              </div>
                            </div>
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                </>
              )}
            </For>
            <p class="screen-foot">Found on this computer: conversations from the last two months where you wrote last and asked something.</p>
          </Show>
        </div>
        <Show when={current()}>{(w) => <Asked w={w()} onOpen={() => openMail(w())} />}</Show>
      </div>
    </section>
  );
}

const shortDay = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const dayOf = (s: number) => (daysTo(s) === 0 ? "Today" : shortDay.format(new Date(s * 1000)));

/** The conversation as it stands: a line per mail, the one that asks open with its question marked. */
function Asked(props: { w: Waiting; onOpen: () => void }) {
  const [thread, setThread] = createSignal<ThreadMessage[]>([]);
  const [opened, setOpened] = createSignal<ReadonlySet<number>>(new Set());
  createEffect(
    on([() => props.w.id, mailTick], ([id], before) => {
      if (before?.[0] !== id) {
        setThread([]);
        setOpened(new Set([id]));
      }
      void api.thread(id).then((t) => props.w.id === id && setThread(t.filter((m) => m.draftId == null)), () => {});
    }),
  );
  const toggle = (id: number) => {
    const next = new Set(opened());
    if (!next.delete(id)) next.add(id);
    setOpened(next);
  };
  const span = () => {
    const t = thread();
    const [first, last] = [dayOf(t[0].date), dayOf(t[t.length - 1].date)];
    return `${t.length === 1 ? "1 message" : `${t.length} messages`}, ${first === last ? first : `${first} – ${last}`}`;
  };
  return (
    <aside class="asked" aria-label="The conversation">
      <div class="top">
        <h2>{bareSubject(props.w.subject)}</h2>
        <button type="button" class="word" onClick={() => props.onOpen()} title="Open the conversation (Enter)">
          Open
        </button>
      </div>
      <Show when={thread().length}>
        <p class="quiet">{span()}</p>
        <For each={thread()}>
          {(m) => {
            const mine = () => isMine(m.fromAddr);
            const open = () => opened().has(m.id);
            const text = () => newWords(m).trim() || m.snippet;
            const marked = () => (m.id === props.w.id ? askAt(text(), props.w.ask) : null);
            return (
              <article classList={{ open: open() }}>
                <button type="button" class="by" aria-expanded={open()} onClick={() => toggle(m.id)}>
                  <strong>{mine() ? "You" : m.fromName || m.fromAddr}</strong>
                  <span class="first">{open() ? (mine() ? `to ${waitNames(props.w)}` : "") : text().replace(/\s+/g, " ").slice(0, 200)}</span>
                  <span class="date">{open() ? `${dayOf(m.date)}, ${clock(m.date)}` : daysTo(m.date) === 0 ? when(m.date) : dayOf(m.date)}</span>
                </button>
                <Show when={open()}>
                  <p class="body">
                    <Show when={marked()} fallback={text()}>
                      {(at) => (
                        <>
                          {at().before}
                          <mark>{at().said}</mark>
                          {at().after}
                        </>
                      )}
                    </Show>
                  </p>
                </Show>
              </article>
            );
          }}
        </For>
      </Show>
    </aside>
  );
}
