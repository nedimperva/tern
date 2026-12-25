import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { api, type AiFact, type AiSummary as Summary, type ThreadMessage } from "../api";
import { summons } from "../ai";
import type { Facts } from "../facts";
import { settings } from "../settings";
import { pledgesOf, startTask, taskOf, taskRows, todoistOn } from "../app/tasks";
import { showComing } from "../app/ahead";
import type { Coming } from "../coming";
import { atOnceSaid, snoozeFor, wantedSaid, whenSaid } from "./Details";
import { Icon } from "./Icon";

type Action = { name: string; run: () => void; primary?: boolean };
/** `tag` is read out and shown on hover; `said` puts it in the line too, where the words alone don't say it. */
type Row = { tag: string; said?: boolean; tone: "ask" | "day" | "plain" | "done" | "clash"; text: string; actions: Action[] };
// The same icons the companion gives these facts, so the two say it one way (idea 76).
const TONE_ICON = { ask: "message", day: "calendar", plain: "map-pin", done: "check", clash: "clock" } as const;

/** The brief under a conversation's subject (docs/design/ui.md §4.2, canvas "Tern summary directions", A + C): what
 * came since you last read it, then what Tern found on this computer (what you were asked, the day, the place), each
 * with what to do about it. With AI on, Explain it (`Shift+S`) adds a sentence on top and the AI's own facts, on
 * request only; a summary kept from before shows at once. Nothing shows when there is nothing to say. */
export function Brief(props: {
  messages: ThreadMessage[];
  mine: (addr: string) => boolean;
  /** What the newest message holds (`facts.ts`), or null. */
  facts: Facts | null;
  /** What else runs at the time it names. */
  atOnce: Coming | null;
  /** Coming back to the conversation: how many are new and how many ask you something. */
  back: { count: number; questions: number; first: number } | null;
  ai: boolean;
  onJump: (id: number) => void;
  onReply: (m: ThreadMessage) => void;
  onSnooze: (due: number) => void;
}) {
  const last = () => props.messages[props.messages.length - 1];
  const theirs = () => [...props.messages].reverse().find((m) => !props.mine(m.fromAddr)) ?? last();
  const ai = summary(() => last()?.id, () => props.ai);
  // A row already made into a task says so instead of offering another.
  const task = (title: string, due = "", source?: string): Action[] => {
    if (!todoistOn()) return [];
    if (source && taskRows().some((t) => t.source === source)) return [{ name: "In Todoist", run: () => {} }];
    return [{ name: "Add task", run: () => startTask(last().id, title.replace(/\s*[?.!]+$/, ""), due, source) }];
  };

  const rows = createMemo((): Row[] => {
    const out: Row[] = [];
    const s = ai.summary();
    if (s) {
      for (const f of s.facts) out.push(aiRow(f));
    } else {
      // Asked of you by someone else, not ticked off in the companion: the newest two.
      const asked = pledgesOf(props.messages, props.mine).filter((p) => p.yours && p.who !== "You" && !settings.promisesDone.includes(p.key));
      for (const p of asked.slice(-2)) {
        const m = props.messages.find((x) => x.id === p.message);
        out.push({
          tag: "Asked of you",
          tone: "ask",
          // Who asked goes without saying when the newest message, open right below, is theirs.
          text: m === last() ? p.text : `${p.who}: ${p.text}`,
          actions: [
            ...(m ? [{ name: "Answer", run: () => props.onReply(m), primary: true }] : []),
            ...task(taskOf(p, props.messages).title, taskOf(p, props.messages).due, p.key),
            ...(m === last() ? [] : [{ name: "Show", run: () => props.onJump(p.message) }]),
          ],
        });
      }
    }
    return out;
  });

  // The day and the place this computer found share one line: snooze till then, open the map (idea 88).
  const found = createMemo((): Row[] => {
    const w = props.facts?.when;
    const day = w && snoozeFor(w) > Date.now() / 1000 ? w : null;
    const where = props.facts?.where;
    if (!day && !where) return [];
    return [
      {
        tag: day ? "The day" : "The place",
        tone: day ? "day" : "plain",
        text: [day && (day.by ? wantedSaid(day) : whenSaid(day)), where].filter(Boolean).join(", "),
        actions: [
          ...(day ? [{ name: day.by && day.allDay ? "Snooze to the morning" : "Snooze till then", run: () => props.onSnooze(snoozeFor(day)) }] : []),
          ...(where ? [{ name: "Map", run: () => api.openUrl(`https://www.openstreetmap.org/search?query=${encodeURIComponent(where)}`) }] : []),
        ],
      },
      ...(day && props.atOnce ? [{ tag: "At the same time", tone: "clash" as const, text: atOnceSaid(props.atOnce), actions: [{ name: "Show", run: () => showComing(props.atOnce!.key) }] }] : []),
    ];
  });

  const aiRow = (f: AiFact): Row =>
    f.kind === "asked"
      ? { tag: "Asked of you", tone: "ask", text: f.text, actions: [{ name: "Answer", run: () => props.onReply(theirs()), primary: true }, ...task(f.text)] }
      : f.kind === "due"
        ? { tag: "Due", said: true, tone: "day", text: f.text, actions: task(last()?.subject ?? "", f.text) }
        : { tag: "Decided", said: true, tone: "done", text: f.text, actions: [] };

  // "Jump to it" while the first new mail is out of sight; at the foot of the brief it already was, mostly.
  const [away, setAway] = createSignal(false);
  const look = () => {
    const pane = document.querySelector(".conversation-pane")?.getBoundingClientRect();
    const mail = props.back && document.querySelector(`.conversation-pane [data-message="${props.back.first}"]`)?.getBoundingClientRect();
    setAway(!!pane && !!mail && (mail.top > pane.bottom - 140 || mail.bottom < pane.top + 60));
  };
  createEffect(
    on(
      () => props.back?.first,
      (first) => {
        if (first == null) return;
        const pane = document.querySelector(".conversation-pane");
        const frame = requestAnimationFrame(look);
        pane?.addEventListener("scroll", look, { passive: true });
        window.addEventListener("resize", look);
        onCleanup(() => (cancelAnimationFrame(frame), pane?.removeEventListener("scroll", look), window.removeEventListener("resize", look)));
      },
    ),
  );

  const shown = () => !!props.back || rows().length > 0 || found().length > 0 || props.ai;
  return (
    <Show when={shown()}>
      <section class="brief" classList={{ bare: !props.back && !rows().length && !found().length && ai.state() === "idle" }} aria-label="In brief">
        <Show when={props.back || props.ai}>
        <div class="brief-head">
          <Show when={props.back}>
            {(b) => (
              <span class="since">
                <strong>{b().count === 1 ? "1 new" : `${b().count} new`} since you read it</strong>
                {b().questions ? ` · ${b().questions === 1 ? "a question" : `${b().questions} questions`} for you` : ""}
                <Show when={away()}>
                  <button type="button" class="link" onClick={() => props.onJump(b().first)}>
                    Jump to it
                  </button>
                </Show>
              </span>
            )}
          </Show>
          <span class="spacer" />
          <Show when={props.ai}>
            <Show
              when={ai.state() === "done" || ai.state() === "busy"}
              fallback={
                <button type="button" class="ai-ask" onClick={() => void ai.run(false)} title="Explain it with AI (Shift+S). Sends this conversation to your AI provider.">
                  <span class="ai-mark" aria-hidden="true"><Icon name="sparkles" size={14} /></span>
                  Explain it
                  <kbd>Shift S</kbd>
                </button>
              }
            >
              <span class="ai-by">
                <span class="ai-mark" aria-hidden="true"><Icon name="sparkles" size={14} /></span>
                <Show when={ai.state() === "done"} fallback="Reading the conversation…">
                  <Show when={ai.summary()?.points.length}>
                    <button type="button" class="link" aria-expanded={ai.open()} onClick={() => ai.setOpen(!ai.open())} title="The points (Shift+S)">
                      {ai.open() ? "Less" : "More"}
                    </button>
                  </Show>
                  <button type="button" class="link" onClick={() => void ai.run(true)}>
                    Redo
                  </button>
                  <button type="button" class="link" onClick={ai.dismiss}>
                    Hide
                  </button>
                </Show>
              </span>
            </Show>
          </Show>
        </div>
        </Show>
        <Show when={ai.state() === "busy" ? ai.lede() : ai.summary()?.line}>
          {(line) => (
            <p class="brief-line" aria-live="polite">
              {line()}
            </p>
          )}
        </Show>
        <Show when={ai.state() === "error"}>
          <p class="brief-line error">
            {ai.error()}{" "}
            <button type="button" class="link" onClick={() => void ai.run(false)}>
              Try again
            </button>
          </p>
        </Show>
        <Lines rows={rows()} local={!ai.summary()} />
        <Lines rows={found()} local />
        <Show when={ai.open() && ai.summary()}>
          {(s) => (
            <>
              <ul class="ai-points">
                <For each={s().points}>{(p) => <li>{p}</li>}</For>
              </ul>
              <p class="ai-note">Written by AI from this conversation. Check what matters.</p>
            </>
          )}
        </Show>
      </section>
    </Show>
  );
}

/** A plain line each: an icon in the margin, the words, and what to do about it. `local`: found on this computer,
 * which the companion lists too, so it steps aside there. */
function Lines(props: { rows: Row[]; local: boolean }) {
  return (
    <Show when={props.rows.length}>
      <div class="brief-rows" classList={{ local: props.local }}>
        <For each={props.rows}>
          {(r) => (
            <div class="brief-row">
              <span class={`tag ${r.tone}`} title={r.tag}>
                <Icon name={TONE_ICON[r.tone]} size={15} />
                <span class="visually-hidden">{r.tag}: </span>
              </span>
              <span class="text" title={r.text}>
                <Show when={r.said}>
                  <span class="said" aria-hidden="true">{r.tag}</span>
                </Show>
                {r.text}
              </span>
              <span class="do">
                <For each={r.actions}>
                  {(a) => (
                    <button type="button" classList={{ main: !!a.primary }} onClick={a.run}>
                      {a.name}
                    </button>
                  )}
                </For>
              </span>
            </div>
          )}
        </For>
      </div>
    </Show>
  );
}

/** The AI summary of the conversation whose newest message is `id`: nothing is sent until `run`; one kept from before
 * shows at once. New mail (a new `id`) starts over. */
function summary(id: () => number | undefined, on_: () => boolean) {
  const [state, setState] = createSignal<"idle" | "busy" | "done" | "error">("idle");
  const [kept, setKept] = createSignal<Summary | null>(null);
  const [streamed, setStreamed] = createSignal("");
  const [error, setError] = createSignal("");
  const [open, setOpen] = createSignal(false);
  // A conversation changed while an answer was coming: that answer is dropped.
  let asking = 0;
  createEffect(
    on(id, (now) => {
      asking++;
      setState("idle");
      setKept(null);
      setOpen(false);
      if (now && on_())
        void api.aiCachedSummary(now).then(
          (k) => k && now === id() && state() === "idle" && (setKept(k), setState("done")),
          () => {},
        );
    }),
  );
  const run = async (fresh: boolean) => {
    const at = id();
    if (!at || !on_()) return;
    const mine = ++asking;
    setState("busy");
    setStreamed("");
    setError("");
    try {
      const got = await api.aiSummarize(at, fresh, (t) => mine === asking && setStreamed((s) => s + t));
      if (mine !== asking) return;
      setKept(got);
      setState("done");
    } catch (e) {
      if (mine !== asking) return;
      setError(String(e));
      setState("error");
    }
  };
  // Shift+S: ask, or show and hide the points.
  createEffect(
    on(
      summons,
      () => {
        if (state() === "idle" || state() === "error") void run(false);
        else if (state() === "done") setOpen(!open());
      },
      { defer: true },
    ),
  );
  // While it streams: the lede so far, before the facts and points start.
  const lede = () => {
    const out: string[] = [];
    for (const l of streamed().split("\n")) {
      const t = l.trim();
      if (!t) {
        if (out.length) break;
        continue;
      }
      if (/^(Due|Asked|Decided):|^[-•*] /.test(t)) break;
      out.push(t);
    }
    return out.join(" ") || "…";
  };
  const dismiss = () => (setState("idle"), setKept(null), setOpen(false));
  return { state, summary: () => (state() === "done" ? kept() : null), lede, error, open, setOpen, run, dismiss };
}
