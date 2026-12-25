import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Icon } from "./Icon";
import { api, type AiOvernight, type ThreadRow } from "../api";
import { coming, needs, waitingNow } from "../app/ahead";
import { asRow } from "../app/rows";
import { waitNames } from "../app/settled";
import { bareSubject, nextDays } from "../coming";
import { callName } from "../names";
import { restSaid } from "../needs";
import { closeScreen, letOlderGo, olderLater, olderOffered, olderSpan, start, todaysWords } from "../day";
import { waitedFor } from "../listDays";
import { typing } from "../keys";
import { setSetting, settings } from "../settings";
import { weekReport, weekStart } from "../tide";

const PROVIDER_NAMES: Record<string, string> = { anthropic: "Claude", openai: "OpenAI", gemini: "Gemini" };

/** The tide's Summarise (package 17 F): with AI on, a few lines on what came in since the person was last here,
 * each with the conversations it rests on. Only when pressed; a receipt says what was sent; nothing is kept. */
function Overnight(props: { since: number; onOpen: (row: ThreadRow) => void }) {
  const on = () => settings.ai.enabled && settings.ai.summaries && settings.ai.accounts.length > 0;
  const [state, setState] = createSignal<"idle" | "busy" | "done" | "error">("idle");
  const [got, setGot] = createSignal<AiOvernight | null>(null);
  const [streamed, setStreamed] = createSignal("");
  const [error, setError] = createSignal("");
  const run = async () => {
    setState("busy");
    setStreamed("");
    try {
      setGot(await api.aiOvernight(props.since, (t) => setStreamed((s) => s + t)));
      setState("done");
    } catch (e) {
      setError(String(e));
      setState("error");
    }
  };
  const open = async (id: number) => {
    const thread = await api.thread(id);
    const m = thread.find((x) => x.id === id) ?? thread[thread.length - 1];
    if (m) props.onOpen(asRow(m));
  };
  return (
    <Show when={on()}>
      <section class="tide-ai" aria-live="polite">
        <Show when={state() !== "idle"} fallback={
          <button type="button" class="ai-ask" onClick={() => void run()} title="Sends what came in to your AI provider">
            <span class="ai-mark" aria-hidden="true"><Icon name="sparkles" size={14} /></span>
            Summarise what came in
          </button>
        }>
          <Show when={state() === "done" && got()} fallback={
            <p class="tide-ai-line" classList={{ error: state() === "error" }}>
              <span class="ai-mark" aria-hidden="true"><Icon name="sparkles" size={14} /></span> {state() === "error" ? error() : streamed().split("\n")[0]?.replace(/^- /, "") || "Reading what came in…"}
            </p>
          }>
            {(o) => (
              <>
                <ul class="tide-points">
                  <For each={o().points}>
                    {(p) => (
                      <li>
                        {p.text}
                        <For each={p.messages}>
                          {(id, i) => (
                            <button type="button" class="cite" onClick={() => void open(id)} title="Open this conversation">
                              {p.messages.length > 1 ? i() + 1 : "Open"}
                            </button>
                          )}
                        </For>
                      </li>
                    )}
                  </For>
                </ul>
                <p class="tide-receipt">
                  {PROVIDER_NAMES[o().route.provider] ?? o().route.provider} · {o().conversations}{" "}
                  {o().conversations === 1 ? "conversation" : "conversations"}, {o().sentChars.toLocaleString()} characters sent ·
                  nothing kept
                </p>
              </>
            )}
          </Show>
        </Show>
      </section>
    </Show>
  );
}

const sender = (t: ThreadRow) => t.fromName || t.fromAddr;

/** Friday's look back at the week (idea 134): what came, what was cleared, the quietest day and asks gone quiet.
 * All from this computer: arrival times and the Inbox Zero log. */
function WeekCard(props: { onOpen: (row: ThreadRow) => void }) {
  const [arrived, setArrived] = createSignal<number[] | null>(null);
  void api.arrivals(weekStart(new Date())).then(setArrived, () => setArrived([]));
  const stale = () => waitingNow().filter((w) => Date.now() / 1000 - w.date > 7 * 86_400);
  return (
    <Show when={arrived()}>
      {(a) => {
        const r = weekReport(a(), settings.zeroLog, new Date());
        const most = Math.max(1, ...r.days.map((d) => d.came));
        return (
          <section class="tide-week" aria-labelledby="tide-week">
            <div class="tide-week-words">
              <h2 id="tide-week">Your week</h2>
              <p>
                {r.came.toLocaleString()} came in{r.cleared ? `, you cleared ${r.cleared.toLocaleString()}` : ""}
                {r.zeroDays ? `, and reached Inbox Zero on ${r.zeroDays === 1 ? "one day" : `${r.zeroDays} days`}` : ""}.{" "}
                {r.quietest.name} was the quietest.
              </p>
              <Show when={stale().length}>
                <p>
                  {stale().length === 1 ? "One ask has" : `${stale().length} asks have`} waited more than a week:{" "}
                  <For each={stale().slice(0, 3)}>
                    {(t, i) => (
                      <>
                        {i() ? ", " : ""}
                        <button type="button" class="link" onClick={() => props.onOpen(t)}>
                          {waitNames(t)}
                        </button>
                      </>
                    )}
                  </For>
                  .
                </p>
              </Show>
            </div>
            <div class="tide-week-bars" aria-hidden="true">
              <For each={r.days}>
                {(d) => (
                  <span class="bar" classList={{ today: d.today, zero: d.zero }} title={`${d.name}: ${d.came}`}>
                    <i style={{ height: `${Math.max(4, (d.came / most) * 100)}%` }} />
                    <b>{d.name.slice(0, 1)}</b>
                  </span>
                )}
              </For>
            </div>
            <button type="button" class="link quiet" onClick={() => setSetting("weekCard", false)}>
              Not on Fridays
            </button>
          </section>
        );
      }}
    </Show>
  );
}

/** What waits from before the last two weeks, as one block with one decision. Nothing is deleted or moved. */
function Older(props: { onLook: () => void }) {
  // What the person just let go, kept on screen with its undo until the screen closes.
  const [gone, setGone] = createSignal<{ count: number; undo: () => void } | null>(null);
  const older = () => start()!.older;
  // The engine stops counting at 2,000.
  const many = (n: number) => (n >= 2000 ? "More than 2,000" : n.toLocaleString());
  return (
    <Show
      when={!gone()}
      fallback={
        <p class="tide-older-gone" role="status">
          {many(gone()!.count)} older {gone()!.count === 1 ? "one no longer waits" : "ones no longer wait"} here.{" "}
          <button type="button" class="link" onClick={() => (gone()!.undo(), setGone(null))}>
            Undo
          </button>
        </p>
      }
    >
      <Show when={olderOffered()}>
        <div class="tide-older">
          <h3>
            {many(older().count)} older {older().count === 1 ? "conversation" : "conversations"}
          </h3>
          <p>
            {olderSpan(older().from, older().to)}.{" "}
            {older().count === 1
              ? "It may have settled itself by now. It stays in the inbox and in search either way."
              : "Many have settled themselves by now. They stay in the inbox and in search either way."}
          </p>
          <div class="tide-older-actions">
            <button type="button" class="link" onClick={props.onLook}>
              Look through {older().count === 1 ? "it" : "them"}
            </button>
            <button
              type="button"
              class="word"
              onClick={() => {
                const count = older().count;
                setGone({ count, undo: letOlderGo() });
              }}
              title="They stop waiting here. Nothing is moved or deleted"
            >
              Let {older().count === 1 ? "it" : "them"} go
            </button>
            <button type="button" class="word" onClick={olderLater} title="Ask again in a week">
              Not now
            </button>
          </div>
        </div>
      </Show>
    </Show>
  );
}

/** The tide (docs/design/ui.md §4.7a): the first open of a day when something waits on the person. A sky that
 * follows the hour, then what needs them, the next days, who owes them an answer, what came back and what there is to
 * read, all from the store on this computer. Enter starts with the first, Esc goes to the inbox. */
export function DayScreen(props: {
  name: string;
  /** Start the run through what needs the person (Enter). */
  onStart: () => void;
  /** Every question nobody answered, on its own screen. */
  onWaiting: () => void;
  /** Coming up, at this one. */
  onComing: (key: string) => void;
  /** Go through the older conversations one at a time. */
  onOlder: () => void;
  /** Done all the updates that came in (Shift+E). */
  onDoneUpdates: () => void;
  /** Open one conversation from the screen. */
  onOpen: (row: ThreadRow) => void;
  /** Something else (compose, a picker) has the keys. */
  paused: () => boolean;
}) {
  const s = () => start()!;
  const need = () => needs()?.list ?? [];
  const waits = waitingNow;
  const ahead = createMemo(() => nextDays(coming() ?? []));
  const first = () => need()[0]?.row ?? s().back[0] ?? s().waiting[0];
  const hour = new Date().getHours();
  const night = hour >= 19 || hour < 6;
  const greeting = () => {
    const when = hour < 12 && hour >= 5 ? "Good morning" : hour < 18 && hour >= 12 ? "Good afternoon" : "Good evening";
    return `${when}${props.name ? `, ${props.name}` : ""}. ${needs() ? todaysWords(need().length) : ""}`;
  };
  const kicker = () =>
    new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  const startLabel = () => {
    const f = first();
    if (!f) return "Go to the inbox";
    // A reminder that rang is about the person's own mail: it names who it went to.
    if (!s().waiting.includes(f)) return `Start with ${callName(f.fromName, f.fromAddr)}`;
    const asked = waits().find((w) => w.id === f.id)?.to[0];
    return asked ? `Start with ${callName(asked.name, asked.email)}` : "Start";
  };
  const begin = () => (first() ? props.onStart() : closeScreen());
  const overnight = () => {
    const parts = [`${s().newSince} came in since you were here`];
    if (s().rest) parts.push(`${s().rest} went to Other`);
    return parts.join(", ");
  };
  const readingTime = () => s().toRead.reduce((sum, r) => sum + (r.minutes ?? 0), 0);

  const onKey = (e: KeyboardEvent) => {
    if (props.paused() || typing(e)) return;
    if (e.key === "Escape") closeScreen();
    else if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) begin();
    else if (e.key === "E" && e.shiftKey && s().rest) props.onDoneUpdates();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  onMount(() => window.addEventListener("keydown", onKey, true));
  onCleanup(() => window.removeEventListener("keydown", onKey, true));

  // One line each: who and since when, then the subject with the first words after it.
  const Line = (c: { row: ThreadRow; who?: string; when?: string; what?: string; words?: string }) => (
    <button type="button" class="tide-line" onClick={() => props.onOpen(c.row)}>
      <span class="who">
        <strong>{c.who ?? sender(c.row)}</strong>
        <span class="when">{c.when}</span>
      </span>
      <span class="what">
        <span class="subject">{c.what ?? bareSubject(c.row.subject)}</span>
        <Show when={c.words}>
          {" "}
          <span class="words">{c.words}</span>
        </Show>
      </span>
    </button>
  );

  return (
    <div class="tide zero" role="dialog" aria-label="Your day">
      <div class="tide-sky" classList={{ "after-dark": night }}>
        <svg viewBox="0 0 1280 220" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
          <circle class="orb" cx="1060" cy={night ? 110 : 120} r={night ? 32 : 40} />
          <path class="sea" d="M0 170 C 260 160 520 182 780 170 S 1140 158 1280 168 L1280 220 L0 220 Z" />
          <path class="tern" d="M860 94 l64 -24 l-28 32 l76 -9 l-86 28 z" />
          <path class="tern small" d="M950 142 l34 -12 l-14 16 l40 -4 l-46 14 z" />
        </svg>
        <header>
          <span class="spacer" />
          <button type="button" class="link" onClick={closeScreen} title="Go to the inbox (Esc)">
            Go to the inbox
          </button>
        </header>
        <div class="tide-words">
          <span class="kicker">{kicker()}</span>
          <h1>{greeting()}</h1>
        </div>
      </div>

      <Overnight since={s().since} onOpen={props.onOpen} />

      <Show when={settings.weekCard && new Date().getDay() === 5}>
        <WeekCard onOpen={props.onOpen} />
      </Show>

      <div class="tide-columns">
        <section aria-labelledby="tide-need">
          <h2 id="tide-need">
            Needs you <span class="count">{need().length || ""}</span>
          </h2>
          <For each={need().slice(0, 5)} fallback={<p class="tide-empty">{needs() ? "Nothing new waits on you." : "Reading your mail…"}</p>}>
            {(n) => <Line row={n.row} when={waitedFor(n.row.date)} words={n.why} />}
          </For>
          <Show when={need().length > 5}>
            <button type="button" class="link tide-more" onClick={props.onStart}>
              and {need().length - 5} more
            </button>
          </Show>
          <Show when={needs()?.rest}>
            <p class="tide-rest">{restSaid(needs()!)}</p>
          </Show>
          <Older onLook={props.onOlder} />
        </section>

        <section aria-labelledby={ahead().length ? "tide-coming" : "tide-waiting"}>
          <Show when={ahead().length}>
            <h2 id="tide-coming">Coming up</h2>
            <For each={ahead()}>
              {(d) => (
                <button type="button" class="tide-line" onClick={() => props.onComing(d.key)} title="Open Coming up">
                  <span class="who">
                    <strong>{d.what}</strong>
                    <span class="when">{d.when}</span>
                  </span>
                  <span class="what">{d.under}</span>
                </button>
              )}
            </For>
          </Show>
          <h2 id="tide-waiting" classList={{ "tide-sub": !!ahead().length }}>
            Waiting on others <span class="count">{waits().length || ""}</span>
          </h2>
          <For each={waits().slice(0, 4)} fallback={<p class="tide-empty">Nobody owes you an answer.</p>}>
            {(w) => <Line row={w} who={waitNames(w)} when={waitedFor(w.date)} what={w.ask ? `You asked: ${w.ask}` : `You wrote: ${bareSubject(w.subject)}`} />}
          </For>
          <Show when={waits().length}>
            <button type="button" class="link tide-more" onClick={props.onWaiting}>
              {waits().length > 4 ? `and ${waits().length - 4} more` : "Everything you asked"}
            </button>
          </Show>
          <Show when={s().back.length}>
            <h2 class="tide-sub">
              Came back today <span class="count">{s().back.length}</span>
            </h2>
            <For each={s().back.slice(0, 3)}>{(t) => <Line row={t} />}</For>
          </Show>
        </section>

        <section aria-labelledby="tide-read">
          <h2 id="tide-read">
            To read <span class="count">{readingTime() ? `${readingTime()} min` : ""}</span>
          </h2>
          <For each={s().toRead} fallback={<p class="tide-empty">Nothing on the shelf.</p>}>
            {(r) => (
              <button type="button" class="tide-line read" onClick={() => props.onOpen(r)}>
                <span class="who">
                  <strong>{r.subject || "(no subject)"}</strong>
                  <span class="when">{r.minutes ? `${r.minutes} min` : ""}</span>
                </span>
                <span class="what">{sender(r)}</span>
              </button>
            )}
          </For>
        </section>
      </div>

      <footer class="tide-foot">
        <span title="Made on this computer from your mail">{overnight()}</span>
        <span class="spacer" />
        <Show when={s().rest}>
          <button type="button" class="word" onClick={props.onDoneUpdates} title="Take them out of the inbox (Shift+E)">
            Done all {s().rest} updates
          </button>
        </Show>
        <button type="button" class="primary" onClick={begin} title={`${startLabel()} (Enter)`}>
          {startLabel()}
        </button>
      </footer>
    </div>
  );
}
