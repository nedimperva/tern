// Waiting for a reply (docs/design/ui.md §4.7b, canvas "Tern next ideas", 2): the conversations where the person
// asked last, longest first, in the place of the list and the open mail. One open row holds a short nudge to send as
// a reply; reminding and letting go are beside it. Nothing here is sent or moved without a press.

import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { api, type WaitingMail } from "../api";
import { respondTo, sendShort } from "../app/composing";
import { open } from "../app/conversation";
import { compose, mailTick, setToolScreen } from "../app/state";
import { showToast } from "../app/toast";
import { bareSubject } from "../coming";
import { typing } from "../keys";
import { waitedFor } from "../listDays";
import { setSetting, settings } from "../settings";
import { mailTimes } from "../snoozeTimes";
import { nudges, type Waiting, WAITING_DAYS, waitingGroups, waitingIn, waitingKey } from "../waiting";
import { Avatar } from "./ConversationView";
import { until } from "./ConversationRow";
import { ScreenHead } from "./ScreenHead";
import { SnoozePicker } from "./SnoozePicker";

const seconds = () => Math.floor(Date.now() / 1000);

export function WaitingScreen() {
  const [mails, setMails] = createSignal<WaitingMail[] | null>(null);
  const [failed, setFailed] = createSignal("");
  const load = () => api.waitingCandidates(seconds() - WAITING_DAYS * 86_400).then(setMails, (e) => setFailed(String(e)));
  const letGo = createMemo(() => new Set(settings.waitingLetGo));
  // Nudged here: gone at once, before the copy in Sent is back.
  const [nudged, setNudged] = createSignal<ReadonlySet<string>>(new Set());
  const list = createMemo(() => waitingIn(mails() ?? [], letGo(), seconds()).filter((w) => !nudged().has(waitingKey(w))));
  const groups = createMemo(() => waitingGroups(list(), seconds()));
  const flat = createMemo(() => groups().flatMap((g) => g.rows));
  const [at, setAt] = createSignal<string | null>(null);
  const current = () => flat().find((w) => waitingKey(w) === at()) ?? flat()[0];
  const [line, setLine] = createSignal(0);
  createEffect(on(() => current() && waitingKey(current()), () => setLine(0)));
  const nudge = (w: Waiting) => nudges(w.to, w.text)[line() % 3];
  const [reminding, setReminding] = createSignal<Waiting | null>(null);

  const close = () => setToolScreen(null);
  const names = (w: Waiting) => {
    const said = w.to.map((p) => p.name || p.email);
    return said.length > 2 ? `${said[0]} and ${said.length - 1} others` : said.join(" and ");
  };
  /** The row under the one that leaves takes its place. */
  const next = (w: Waiting) => {
    const i = flat().indexOf(w);
    const to = flat()[i + 1] ?? flat()[i - 1];
    setAt(to ? waitingKey(to) : null);
  };
  const openMail = (w: Waiting) => {
    close();
    void open(w, false);
  };
  const drop = (w: Waiting) => {
    const key = waitingKey(w);
    const remind = w.remind;
    next(w);
    setSetting("waitingLetGo", [...settings.waitingLetGo.filter((k) => k !== key), key].slice(-500));
    if (remind != null) void api.setFollowUp(w.id, null).then(load, () => {});
    showToast(`No longer waiting for ${names(w)}`, [], undefined, async () => {
      setSetting("waitingLetGo", settings.waitingLetGo.filter((k) => k !== key));
      if (remind != null) await api.setFollowUp(w.id, remind);
      setAt(key);
      void load();
    });
  };
  const send = async (w: Waiting) => {
    const key = waitingKey(w);
    const text = nudge(w);
    next(w);
    setNudged(new Set([...nudged(), key]));
    const back = () => (setNudged(new Set([...nudged()].filter((k) => k !== key))), setAt(key));
    if (!(await sendShort(w.id, "replyAll", text, `Nudge to ${names(w)} on its way`, back))) back();
  };
  const remind = async (w: Waiting, due: number) => {
    setReminding(null);
    try {
      await api.setFollowUp(w.id, due);
      showToast(`Back ${until(due)} if nobody answers`, [], undefined, async () => {
        await api.setFollowUp(w.id, w.remind);
        void load();
      });
    } catch (e) {
      showToast(String(e), []);
    }
    void load();
  };

  const point = (by: number) => {
    const i = Math.max(0, Math.min(flat().length - 1, flat().indexOf(current()) + by));
    const w = flat()[i];
    if (!w) return;
    setAt(waitingKey(w));
    queueMicrotask(() => document.querySelector(".wait-row.active")?.scrollIntoView({ block: "nearest" }));
  };
  const onKey = (e: KeyboardEvent) => {
    if (reminding() || compose() !== null || typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    const w = current();
    const onButton = e.target instanceof HTMLButtonElement && !!e.target.closest(".wait-nudge");
    if (e.key === "Escape") close();
    else if (e.key === "ArrowDown" || e.key === "j") point(1);
    else if (e.key === "ArrowUp" || e.key === "k") point(-1);
    else if (!w) return;
    else if (e.key === "Enter" && !onButton) openMail(w);
    else if (e.key === "r") void respondTo(w.id, nudge(w));
    else if (e.key === "h") setReminding(w);
    else if (e.key === "e") drop(w);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  onMount(() => {
    void load();
    window.addEventListener("keydown", onKey, true);
  });
  onCleanup(() => window.removeEventListener("keydown", onKey, true));
  // A nudge written in compose, or mail that came in meanwhile.
  createEffect(on(mailTick, () => void load(), { defer: true }));

  const said = (w: Waiting) => (w.ask ? `You asked: ${w.ask}` : `You wrote: ${w.snippet}`);
  const when = (w: Waiting) => (w.remind != null && w.remind > seconds() ? `Back ${until(w.remind)}` : waitedFor(w.date));
  return (
    <section class="tool-screen waiting-screen" aria-label="Waiting for a reply">
      <ScreenHead title="Waiting for a reply" count={mails() ? list().length : undefined} onClose={close} />
      <div class="screen-list">
        <Show when={mails()} fallback={<p class="quiet empty">{failed() || "Reading your mail…"}</p>}>
          <For each={groups()} fallback={<p class="quiet empty">Nobody owes you an answer.</p>}>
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
                              <strong>{names(w)}</strong>
                              <span class="subject">{bareSubject(w.subject)}</span>
                            </span>
                            <span class="ask">{said(w)}</span>
                          </span>
                          <span class="since">{when(w)}</span>
                        </button>
                        <Show when={active()}>
                          <div class="wait-nudge">
                            <p class="quiet">A short nudge, sent as a reply in the same conversation</p>
                            <p class="words">{nudge(w)}</p>
                            <div class="acts">
                              <button type="button" class="primary" onClick={() => void send(w)}>
                                Send nudge
                              </button>
                              <button type="button" class="word" onClick={() => void respondTo(w.id, nudge(w))} title="Opens it in compose (R)">
                                Write it myself
                              </button>
                              <button type="button" class="word" onClick={() => setLine(line() + 1)}>
                                Another line
                              </button>
                              <span class="spacer" />
                              <button type="button" class="word" onClick={() => openMail(w)} title="Open the conversation (Enter)">
                                Open
                              </button>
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
      <Show when={reminding()}>
        {(w) => (
          <SnoozePicker
            count={1}
            title="Remind me if nobody answers"
            verb="Remind me"
            says={(due) => `It comes back ${due} if nobody has answered`}
            fromMail={async () => mailTimes(await api.thread(w().id))}
            onPick={(due) => void remind(w(), due)}
            onClose={() => setReminding(null)}
          />
        )}
      </Show>
    </section>
  );
}
