// The companion (docs/design/ui.md §4.2b, `Ctrl+.`, `i`): one column beside the open conversation. The person at the
// top with ways to write to them and to choose their split, then what the newest message holds (Details), what is
// owed each way, the files and recent conversations with them (each opens),
// all from this computer; Ask sits at the foot and talks about the conversation with AI, on request and behind the
// AI switch.

import { batch, createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, onMount, Show } from "solid-js";
import {
  api,
  type AiAnswer,
  type Contact,
  type ContactCard,
  type PersonFacts,
  type PersonFile,
  type Rule,
  type Sender,
  type SenderState,
  type ThreadMessage,
  type TodoistProject,
} from "../api";
import { filesOf } from "../files";
import { callName } from "../names";
import type { Pledge } from "../promises";
import { waitingFor } from "../app/ahead";
import { respondTo } from "../app/composing";
import { letGo, pledgeDone, setReminding, tickPledge, tickTask, waitSaid } from "../app/settled";
import { blockSender, folderName, splitSenders, unsubscribe } from "../app/actions";
import { go, move } from "../app/list";
import { folders, newPeople, role, rulesTick, setDetailsSlot, setRuleFor, setViewing } from "../app/state";
import { ruleBeside, rulesFor } from "../rules";
import {
  addTask,
  checkTasks,
  loadTasks,
  pledgesOf,
  setTaskBox,
  startTask,
  suggestTask,
  taskBox,
  taskOf,
  taskRows,
  todoistOn,
  type TaskDraft,
} from "../app/tasks";
import { showToast } from "../app/toast";
import { aiOn, setSetting, settings } from "../settings";
import { when } from "../listDays";
import { daysTo } from "../times";
import { nudges, type Waiting as Wait } from "../waiting";
import { Avatar } from "./ConversationView";
import { Dropdown } from "./Dropdown";
import { Icon } from "./Icon";
import type { PersonActions } from "./PersonCard";

type Turn = { question: string; answer: string; done: AiAnswer | null; error: string };
// Chats live as long as Tern runs, a list per conversation: the person can come back to one in the same session.
const chats = new Map<string, Turn[]>();

const PROVIDERS: Record<string, string> = { anthropic: "Claude", openai: "OpenAI", gemini: "Gemini" };

export function Companion(props: {
  messages: ThreadMessage[];
  mine: (addr: string) => boolean;
  /** Show this message in the conversation (opened, scrolled to). */
  onJump: (id: number) => void;
  onClose: () => void;
  /** Write to the person, find their mail, open one of your conversations with them. */
  person: PersonActions;
}) {
  const first = () => props.messages[0];
  const key = () => (first() ? `${first().accountId}:${first().threadId}` : "");
  const newest = () => props.messages[props.messages.length - 1];
  const sender = (m: ThreadMessage) => (props.mine(m.fromAddr) ? "You" : callName(m.fromName, m.fromAddr));
  /** The person the conversation is with: the newest message's sender who isn't you. */
  const who = createMemo(() => [...props.messages].reverse().find((m) => !props.mine(m.fromAddr)));
  /** The person's own last mail here, while nobody has answered it (idea 155). */
  const waits = () => waitingFor(first());
  /** Nobody else wrote yet: who it went to. */
  const recipient = createMemo(
    (): Contact | null => {
      if (who() || !newest()) return null;
      const to = waits()?.to[0];
      if (to) return to;
      const email = newest().toAddrs.split(",").map((a) => a.trim()).find((a) => a && !props.mine(a));
      return email ? { email, name: "" } : null;
    },
    null,
    { equals: (a, b) => a?.email === b?.email && a?.name === b?.name },
  );
  const address = () => who()?.fromAddr ?? recipient()?.email;
  // A signal, not a resource: a resource read inside the column's Suspense blanked the whole column until it came.
  const [card, setCard] = createSignal<ContactCard | null>(null);
  createEffect(
    on(
      address,
      (email) => {
        setCard(null);
        if (email) void api.contactCard(email).then((c) => address() === email && setCard(c), () => {});
      },
    ),
  );

  // Where their mail goes: read when the person changes, and again after a choice made here.
  const [theirs, setTheirs] = createSignal<Sender | null>(null);
  const readSender = (id: number | undefined) => {
    if (id) void api.senderOf(id).then((s) => who()?.id === id && setTheirs(s), () => {});
  };
  createEffect(on(() => who()?.id, (id) => (setTheirs(null), readSender(id))));
  const choose = async (to: SenderState) => {
    const m = who();
    const was = theirs();
    // While they wait, "Important" is a choice too: their state only says where they'd go.
    if (!m || !was || (to === was.state && !was.waiting)) return;
    setTheirs({ ...was, state: to, waiting: false });
    // Blocking also takes this conversation to Done; Important and Other are a choice for the address, which wins
    // over a block of the whole domain.
    if (to === "blocked") await blockSender(false, m);
    else await splitSenders([m.id], [m.fromName || m.fromAddr], to === "other", () => readSender(m.id));
    readSender(m.id);
  };
  const firstName = () => {
    if (who()) return sender(who()!);
    const to = recipient();
    return to ? callName(to.name || card()?.name || "", to.email) : "";
  };
  /** Other conversations with them, newest first: the open one is already on screen. */
  const recent = () => (card()?.recent ?? []).filter((r) => !(r.accountId === first()?.accountId && r.threadId === first()?.threadId)).slice(0, 4);
  // How much they write, who you know at their domain, your note: read when the person changes.
  const [facts, setFacts] = createSignal<PersonFacts | null>(null);
  createEffect(
    on(
      () => who() && `${who()!.accountId}:${who()!.fromAddr}`,
      () => {
        const m = who();
        setFacts(null);
        if (m) void api.person(m.accountId, m.fromAddr).then((f) => who()?.fromAddr === m.fromAddr && setFacts(f), () => {});
      },
    ),
  );
  /** A list writes to many: its card is about the list, not a person, and it takes no note. */
  const isList = () => facts()?.list ?? false;

  // "+ Note" waits at the foot; the field opens in its place under the person.
  const [noting, setNoting] = createSignal(false);
  createEffect(on(() => who()?.fromAddr, () => setNoting(false), { defer: true }));
  const canNote = () => !!who() && !!facts() && !isList() && !facts()!.note && !noting();
  const addTaskHere = () => {
    const m = newest();
    if (!m) return;
    const s = suggestTask(props.messages, props.mine);
    startTask(m.id, s.title, s.due, s.source);
  };

  const ask = askAbout(() => props.messages, key);
  let body!: HTMLDivElement;
  // A new question goes to the foot of the column, where its answer streams in.
  createEffect(on(() => ask.turns().length, (n, was) => n > (was ?? n) && requestAnimationFrame(() => body.scrollTo({ top: body.scrollHeight, behavior: "smooth" }))));

  const close = (
    <button type="button" class="icon-button" onClick={props.onClose} title="Close the companion (Ctrl+.)" aria-label="Close the companion">
      <Icon name="x" size={15} />
    </button>
  );

  return (
    <aside class="companion" aria-label="Companion">
      <div class="companion-body" ref={body}>
        <Show
          when={who()}
          fallback={
            <Show
              when={recipient()}
              fallback={
                <header class="nobody">
                  <strong>Only you wrote here</strong>
                  {close}
                </header>
              }
            >
              {(to) => <RecipientCard to={to()} name={to().name || card()?.name || ""} waits={waits()} close={close} onWrite={() => props.person.write(to().email)} />}
            </Show>
          }
        >
          {(m) => (
            <PersonCard
              m={m()}
              first={firstName()}
              card={card()}
              facts={facts()}
              sender={theirs()}
              answer={answerTime(props.messages, props.mine)}
              close={close}
              onChoose={(s) => void choose(s)}
              onWrite={() => props.person.write(m().fromAddr)}
            />
          )}
        </Show>
        <Show when={who() && facts() && !isList() && (facts()!.note || noting()) ? who() : null}>
          {(m) => <Note email={m().fromAddr} first={firstName()} note={facts()!.note} fresh={noting()} onEmpty={() => setNoting(false)} />}
        </Show>
        <Show when={isList() && facts() && (facts()!.unopened.length > 1 || props.messages.some((m) => m.listUnsubscribe)) ? facts() : null}>
          {(f) => <Tidy facts={f()} leave={props.messages.some((m) => m.listUnsubscribe)} />}
        </Show>
        <SenderRules m={who()} />
        <Promises messages={props.messages} mine={props.mine} first={firstName()} waits={waits()} acts={!!who()} onJump={props.onJump} />
        <DetailsSlot />
        <Show when={todoistOn() && newest()}>{(m) => <Tasks message={m()} messages={props.messages} mine={props.mine} />}</Show>
        <Files messages={props.messages} sender={sender} email={isList() ? null : (address() ?? null)} first={firstName()} />
        <Show when={card() && (recent().length || card()!.received > 0) ? card() : null}>
          {(c) => (
            <section>
              <Show when={recent().length}>
                <h2>{isList() ? "Earlier issues" : `Recent with ${firstName()}`}</h2>
              </Show>
              <div class="rows">
                <For each={recent()}>
                  {(r) => (
                    <button
                      type="button"
                      class="recent"
                      classList={{ unread: !r.seen }}
                      onClick={() => props.person.open(r)}
                      title={r.snippet ? `Open this conversation: ${r.snippet}` : "Open this conversation"}
                    >
                      <Show when={!r.seen}>
                        <span class="visually-hidden">Unread: </span>
                      </Show>
                      <span class="subject">{r.subject || "(no subject)"}</span>
                      <span class="quiet">{when(r.date)}</span>
                    </button>
                  )}
                </For>
                <button type="button" class="recent all" onClick={() => props.person.search(c().email)}>
                  All mail from {firstName()}
                  {c().received ? `, ${c().received.toLocaleString()}` : ""}
                </button>
              </div>
            </section>
          )}
        </Show>
        <Show when={ask.turns().length}>
          <Turns turns={ask.turns()} messages={props.messages} sender={sender} onJump={props.onJump} />
        </Show>
      </div>
      <Show when={canNote() || (todoistOn() && newest() && !taskBox())}>
        <div class="companion-foot">
          <Show when={canNote()}>
            <button type="button" onClick={() => setNoting(true)} title={`A note on ${firstName()}, kept only on this computer`}>
              <Icon name="plus" size={14} />
              Note
            </button>
          </Show>
          <Show when={todoistOn() && newest() && !taskBox()}>
            <button type="button" onClick={addTaskHere} title="Add a task from this mail (T)">
              <Icon name="plus" size={14} />
              Task
            </button>
          </Show>
        </div>
      </Show>
      {/* Without AI there is nothing to ask, so nothing is said about it: Settings → AI has the switch. */}
      <Show when={aiOn("summaries", newest()?.accountId)}>
        <AskDock ask={ask} />
      </Show>
    </aside>
  );
}

/** How long you take to answer them in this conversation ("~3 h"), the middle of your gaps; null before you have. */
function answerTime(messages: ThreadMessage[], mine: (addr: string) => boolean): string | null {
  const gaps: number[] = [];
  for (let i = 1; i < messages.length; i++) {
    const a = messages[i - 1];
    const b = messages[i];
    if (!mine(a.fromAddr) && mine(b.fromAddr)) gaps.push(b.date - a.date);
  }
  if (!gaps.length) return null;
  const mid = gaps.sort((x, y) => x - y)[Math.floor(gaps.length / 2)];
  return `~${mid < 3600 ? `${Math.max(1, Math.round(mid / 60))} min` : mid < 86_400 ? `${Math.round(mid / 3600)} h` : `${Math.round(mid / 86_400)} d`}`;
}

/** What happens to this sender's mail by itself, and the way to change it (idea 160). */
function SenderRules(props: { m: ThreadMessage | undefined }) {
  const [rules, setRules] = createSignal<Rule[]>([]);
  createEffect(
    on([() => props.m && `${props.m.accountId}:${props.m.fromAddr}`, rulesTick], ([key], before) => {
      if (before?.[0] !== key) setRules([]);
      const m = props.m;
      if (m) void api.rules().then((all) => props.m?.fromAddr === m.fromAddr && setRules(rulesFor(all, m)), () => {});
    }),
  );
  const placeOf = (r: Rule) => {
    const p = r.place;
    if (typeof p === "string") return "";
    const f = folders().find((x) => x.accountId === r.accountId && x.name === p.folder);
    return f ? folderName(f) : p.folder;
  };
  return (
    <For each={props.m ? rules() : []}>
      {(r) => (
        <p class="sender-rule">
          {ruleBeside(r, placeOf(r), props.m!)}{" "}
          <button type="button" class="link" onClick={() => setRuleFor({ mail: props.m!, rule: r })}>
            Change the rule
          </button>
        </p>
      )}
    </For>
  );
}

/** Who a mail nobody has answered went to, with what can be done about it (idea 155). */
function RecipientCard(props: { to: Contact; name: string; waits: Wait | undefined; close: JSX.Element; onWrite: () => void }) {
  return (
    <div class="person">
      <div class="person-top">
        <Avatar addr={props.to.email} name={props.name} />
        <div class="who">
          <strong title={props.to.email}>{props.name || props.to.email}</strong>
          <Show when={props.name}>
            <span>{props.to.email}</span>
          </Show>
        </div>
        <div class="person-icons">{props.close}</div>
      </div>
      <div class="person-do">
        <Show
          when={props.waits}
          fallback={
            <button type="button" class="write" onClick={props.onWrite} title={`Write to ${props.to.email}`}>
              Write
            </button>
          }
        >
          {(w) => <WaitActs w={w()} />}
        </Show>
      </div>
    </div>
  );
}

/** Nudge, remind and let go, as on the Waiting screen. */
function WaitActs(props: { w: Wait }) {
  return (
    <>
      <button type="button" class="write" onClick={() => void respondTo(props.w.id, nudges(props.w.to, props.w.text)[0])} title="Opens a short reply for you to send">
        Nudge
      </button>
      <button type="button" onClick={() => setReminding(props.w)} title="It comes back if nobody has answered by then">
        Remind me
      </button>
      <button type="button" onClick={() => letGo(props.w)} title="It stops waiting. The mail stays">
        Let it go
      </button>
    </>
  );
}

const STATES: { value: SenderState; label: string }[] = [
  { value: "important", label: "Important" },
  { value: "other", label: "Other" },
  { value: "blocked", label: "Blocked" },
];
const monthYear = new Intl.DateTimeFormat(undefined, { month: "short", year: "numeric" });

/** The person on top (ui.md §4.2b): who, ways to write to them and where their mail goes; the counts and months wait
 * behind the chevron (`Shift+I`, kept for every conversation). Someone waiting in New people gets what helps decide
 * instead, and a list how much of it is read. */
function PersonCard(props: {
  m: ThreadMessage;
  first: string;
  card: ContactCard | null;
  facts: PersonFacts | null;
  sender: Sender | null;
  answer: string | null;
  close: JSX.Element;
  onChoose: (s: SenderState) => void;
  onWrite: () => void;
}) {
  const [copied, setCopied] = createSignal(false);
  const copy = async () => {
    await navigator.clipboard.writeText(props.m.fromAddr).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };
  const name = () => props.m.fromName || props.m.fromAddr;
  const waiting = () => props.sender?.waiting ?? false;
  const list = () => props.facts?.list ?? false;
  const counts = () => settings.companionCounts && !waiting() && !list();
  return (
    <div class="person" classList={{ waiting: waiting() }}>
      <div class="person-top">
        <Avatar addr={props.m.fromAddr} name={props.m.fromName} />
        <div class="who">
          <strong title={props.m.fromAddr}>
            {name()}
            <Show when={waiting()}>
              <span class="tag new">New</span>
            </Show>
            <Show when={list() && !waiting()}>
              <span class="tag">List</span>
            </Show>
          </strong>
          <span>{props.m.fromAddr}</span>
        </div>
        <div class="person-icons">
          <Show when={!waiting() && !list()}>
            <button
              type="button"
              class="icon-button fold"
              onClick={() => setSetting("companionCounts", !settings.companionCounts)}
              title={counts() ? "Hide the counts (Shift+I)" : "Show how much you write to each other (Shift+I)"}
              aria-label={counts() ? "Hide the counts" : "Show the counts"}
              aria-expanded={counts()}
            >
              <Icon name={counts() ? "chevron-up" : "chevron-down"} size={15} />
            </button>
          </Show>
          {props.close}
        </div>
      </div>
      <Show when={!waiting()} fallback={<Waiting {...props} />}>
        <div class="person-do">
          <Show when={!list()}>
            <button type="button" class="write" onClick={props.onWrite} title={`Write to ${props.m.fromAddr}`}>
              Write
            </button>
            <button type="button" onClick={() => void copy()} title={props.m.fromAddr}>
              {copied() ? "Copied" : "Copy address"}
            </button>
          </Show>
          <Show when={props.sender}>
            {(s) => (
              <Dropdown
                class="bare"
                label={`Where ${props.first}'s mail goes`}
                title={s().domainChoice === "blocked" ? `Everyone at ${s().domain} is blocked` : `Where ${props.first}'s mail goes`}
                choices={STATES}
                value={s().state}
                onChange={(v) => props.onChoose(v as SenderState)}
              />
            )}
          </Show>
        </div>
        <Show when={counts() || list()}>
          <Known {...props} list={list()} />
        </Show>
      </Show>
    </div>
  );
}

/** The open card's middle for someone known: the counts, then their mail by month; for a list, how much of it is
 * read. */
function Known(props: { first: string; card: ContactCard | null; facts: PersonFacts | null; answer: string | null; list: boolean }) {
  const months = () => props.facts?.months ?? [];
  const max = () => Math.max(1, ...months());
  const now = () => months()[11] ?? 0;
  return (
    <Show
      when={!props.list}
      fallback={
        <Show when={props.facts?.latest ? props.facts : null}>
          {(f) => (
            <div class="opened">
              <div>
                <span>You open</span>
                <strong>
                  {f().opened} of the last {f().latest}
                </strong>
              </div>
              <meter min={0} max={f().latest} value={f().opened} aria-label="Issues opened" />
            </div>
          )}
        </Show>
      }
    >
      {/* What they and you have written, as a sentence (canvas "Tern polish, now and after", 8). */}
      <Show when={props.card}>
        {(c) => (
          <p class="person-sum">
            {c().received.toLocaleString()} from {props.first}, {c().sent.toLocaleString()} from you
            <Show when={props.answer} fallback={<Show when={props.facts?.since}>{(since) => <>, since {monthYear.format(since() * 1000)}</>}</Show>}>
              {(a) => <>; you answer in {a()}</>}
            </Show>
            .
          </p>
        )}
      </Show>
      {/* A year of bars says little with one month in it. */}
      <Show when={months().filter((n) => n > 0).length >= 3}>
        <div class="months">
          <div class="bars" aria-hidden="true">
            <For each={months()}>{(n, i) => <span classList={{ now: i() === 11 }} style={{ height: `${Math.max(8, (n / max()) * 100)}%` }} />}</For>
          </div>
          <div class="quiet">
            <span>The last 12 months</span>
            <span>{now() && now() === max() ? "Busiest this month" : `${now()} this month`}</span>
          </div>
          <span class="visually-hidden">
            {months().reduce((a, b) => a + b, 0)} messages from {props.first} in the last 12 months, {now()} this month.
          </span>
        </div>
      </Show>
    </Show>
  );
}

/** Someone waiting in New people: what Tern knows that helps decide, and the three ways to decide. Each applies to all
 * of their mail, like `y`, `Shift+O` and `Shift+X` in the list. */
function Waiting(props: { m: ThreadMessage; first: string; card: ContactCard | null; facts: PersonFacts | null; onChoose: (s: SenderState) => void }) {
  const since = () => (props.facts?.since ? new Date(props.facts.since * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "");
  const others = () => Math.max(0, newPeople() - 1);
  return (
    <>
      <Show when={props.facts}>
        {(f) => (
          <ul class="signs">
            <li class={props.card?.sent ? "good" : "warn"}>
              {f().conversations === 1 ? "1 conversation" : `${f().conversations} conversations`}
              {since() ? ` since ${since()}` : ""}
              {props.card?.sent ? `, ${props.card.sent} answered by you` : ", none answered"}
            </li>
            <Show when={f().knownAtDomain}>{(k) => <li class="good">Same domain as {k()}, who you write to</li>}</Show>
            <li class={f().list ? "warn" : "good"}>{f().list ? "Came through a mailing list" : "Sent to you, not through a list"}</li>
          </ul>
        )}
      </Show>
      <div class="decide">
        <button type="button" class="primary" onClick={() => props.onChoose("important")}>
          Let {props.first} in
        </button>
        <div>
          <button type="button" onClick={() => props.onChoose("other")}>
            To Other
          </button>
          <button type="button" class="danger" onClick={() => props.onChoose("blocked")}>
            Block
          </button>
        </div>
      </div>
      <Show when={others()}>
        <button type="button" class="more-waiting" onClick={() => (role() === "new_people" ? move(1) : go({ role: "new_people" }))}>
          <Icon name="user-plus" size={14} />
          <span>{others() === 1 ? "1 more person waiting" : `${others()} more people waiting`}</span>
          <span class="go">{role() === "new_people" ? "Next" : "Screen them"}</span>
        </button>
      </Show>
    </>
  );
}

/** Your note on someone, kept only on this computer and shown on every conversation with them. Saved as it is typed. */
function Note(props: { email: string; first: string; note: string; fresh: boolean; onEmpty: () => void }) {
  const [text, setText] = createSignal(props.note);
  createEffect(on(() => [props.email, props.note], () => setText(props.note), { defer: true }));
  let timer: number | undefined;
  const save = (value: string) => {
    const email = props.email;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void api.setPersonNote(email, value), 400);
  };
  let field!: HTMLTextAreaElement;
  onMount(() => props.fresh && field.focus());
  return (
    <section class="note">
      <label for="person-note" title="Kept only on this computer">
        Your note
      </label>
      <textarea
        id="person-note"
        ref={field}
        rows="1"
        value={text()}
        placeholder={`What to remember about ${props.first}`}
        onBlur={() => !text().trim() && props.onEmpty()}
        onInput={(e) => (setText(e.currentTarget.value), save(e.currentTarget.value))}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") e.currentTarget.blur();
        }}
      />
    </section>
  );
}

/** Tasks (ui.md §4.2b), once Todoist is connected: what this conversation already put in Todoist, and the task box
 * while one is being added (`t`, or "+ Task" at the foot). */
function Tasks(props: { message: ThreadMessage; messages: ThreadMessage[]; mine: (addr: string) => boolean }) {
  // Opening the conversation asks Todoist once where its tasks stand; new mail in it only reads them here again.
  createEffect(on(() => `${props.message.accountId}:${props.message.threadId}`, () => checkTasks(props.message.id)));
  createEffect(
    on(
      () => props.messages.map((m) => m.id).join(","),
      () => {
        loadTasks(props.message.id);
        // The box belongs to the conversation it was opened in.
        const d = taskBox();
        if (d && !props.messages.some((m) => m.id === d.message)) setTaskBox(null);
      },
      { defer: true },
    ),
  );
  return (
    <Show when={taskRows().length || taskBox()}>
    <section class="tasks">
      <h2 title="In Todoist">Tasks</h2>
      <div class="rows">
        <For each={taskRows()}>
          {(t) => (
            <div class="task" classList={{ done: t.done }}>
              <button
                type="button"
                class="ring"
                aria-pressed={t.done}
                aria-label={t.done ? `Open again: ${t.title}` : `Done: ${t.title}`}
                title={t.done ? "Open it again" : "Tick it off, here and in Todoist"}
                onClick={() => void tickTask(t, props.message, pledgesOf(props.messages, props.mine))}
              >
                <Show when={t.done}>
                  <Icon name="check" size={10} />
                </Show>
              </button>
              <span class="what">
                <span class="name">{t.title}</span>
                <span class="quiet">
                  {t.due ? `${t.due} · ` : ""}
                  {t.done ? "done" : t.url ? "in Todoist" : "going to Todoist…"}
                </span>
              </span>
              <Show when={t.url}>
                {(url) => (
                  <button type="button" class="link" onClick={() => api.openUrl(url())}>
                    Open
                  </button>
                )}
              </Show>
            </div>
          )}
        </For>
        <Show when={taskBox()}>{(d) => <TaskBox draft={d()} accountId={props.message.accountId} />}</Show>
      </div>
    </section>
    </Show>
  );
}

// The project's name, read once a session for the box's "To Work" line (the choice itself is in Settings).
let projectNames: Promise<TodoistProject[]> | null = null;

/** The task box: the title, the day as Todoist reads it ("fri", "tomorrow 9am") and a note, going to the project
 * chosen in Settings → Todoist. With AI on, Fill with AI proposes all three from the conversation. Enter adds, Esc
 * drops it. Under it, exactly what goes to Todoist. */
function TaskBox(props: { draft: TaskDraft; accountId: number }) {
  const [title, setTitle] = createSignal(props.draft.title);
  const [due, setDue] = createSignal(props.draft.due);
  const [note, setNote] = createSignal("");
  const [project, setProject] = createSignal("");
  const [problem, setProblem] = createSignal("");
  const [filling, setFilling] = createSignal(false);
  const [filled, setFilled] = createSignal("");
  const chosen = settings.todoist.project;
  if (chosen) {
    projectNames ??= api.todoistProjects();
    void projectNames.then((all) => setProject(all.find((p) => p.id === chosen)?.name ?? ""), () => (projectNames = null));
  }
  let field: HTMLInputElement | undefined;
  requestAnimationFrame(() => field?.select());
  const keys = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Escape") setTaskBox(null);
  };
  const fill = async () => {
    setFilling(true);
    setProblem("");
    try {
      const s = await api.aiTask(props.draft.message);
      setTitle(s.title);
      setDue(s.due);
      setNote(s.note);
      setFilled(`Filled in by ${PROVIDERS[s.route.provider] ?? s.route.provider} from this conversation (${s.sentChars.toLocaleString()} characters sent). Check it before adding.`);
    } catch (e) {
      setProblem(String(e));
    } finally {
      setFilling(false);
    }
  };
  const label = () => settings.todoist.label.trim().replace(/^@/, "");
  return (
    <form
      class="task-box"
      onSubmit={(e) => {
        e.preventDefault();
        if (title().trim()) void addTask(props.draft, title().trim(), due().trim(), note().trim());
      }}
    >
      <div class="task-top">
        <label class="visually-hidden" for="task-title">
          Task
        </label>
        <input id="task-title" ref={field} value={title()} onInput={(e) => setTitle(e.currentTarget.value)} onKeyDown={keys} placeholder="What to do" />
        <Show when={aiOn("summaries", props.accountId)}>
          <button type="button" class="ai-fill" onClick={() => void fill()} disabled={filling()} title="Propose the title, the day and a note from this conversation. Sends it to your AI provider.">
            <span class="ai-mark" aria-hidden="true"><Icon name="sparkles" size={14} /></span>
            {filling() ? "Filling…" : "Fill"}
          </button>
        </Show>
      </div>
      <div class="task-fields">
        <label class="visually-hidden" for="task-due">
          When
        </label>
        <input id="task-due" value={due()} onInput={(e) => setDue(e.currentTarget.value)} onKeyDown={keys} placeholder="Day: fri, tomorrow 9am" />
        <span class="task-project" title="Change it in Settings → Todoist">
          To {project() || "Inbox"}
        </span>
      </div>
      <label class="visually-hidden" for="task-note">
        Note
      </label>
      <textarea id="task-note" rows="1" value={note()} onInput={(e) => setNote(e.currentTarget.value)} onKeyDown={keys} placeholder="Note (optional)" />
      <Show when={problem()}>
        <p class="quiet error">{problem()}</p>
      </Show>
      <Show when={filled()}>
        <p class="quiet">{filled()}</p>
      </Show>
      <p class="quiet">
        To Todoist: the title, the day{note().trim() ? ", the note" : ""}{label() ? `, @${label()}` : ""} and who sent the mail
        with its subject. No other mail text.
      </p>
      <div class="task-do">
        <button type="button" onClick={() => setTaskBox(null)}>
          Cancel <kbd>Esc</kbd>
        </button>
        <button type="submit" class="primary" disabled={!title().trim()}>
          Add task <kbd>Enter</kbd>
        </button>
      </div>
    </form>
  );
}

/** A list's own section: the issues never opened done, or leave the list. */
function Tidy(props: { facts: PersonFacts; leave: boolean }) {
  const [gone, setGone] = createSignal(false);
  const archive = async () => {
    const ids = props.facts.unopened;
    setGone(true);
    try {
      const applied = await api.applyConversations(ids, "archive", { role: "inbox" });
      showToast(ids.length === 1 ? "Done: 1 unopened issue" : `Done: ${ids.length} unopened issues`, applied.token, () => setGone(false));
    } catch (e) {
      setGone(false);
      showToast(String(e), []);
    }
  };
  return (
    <section>
      <h2>Tidy it</h2>
      <div class="rows">
        <Show when={props.facts.unopened.length > 1 && !gone()}>
          <button type="button" class="tidy" onClick={() => void archive()}>
            <span class="name">Mark the {props.facts.unopened.length} unopened done</span>
            <span class="quiet">Out of the inbox; Z undoes it</span>
          </button>
        </Show>
        <Show when={props.leave}>
          <button type="button" class="tidy danger" onClick={() => void unsubscribe()}>
            <span class="name">Unsubscribe</span>
            <span class="quiet">Through the list's own link (Ctrl+U)</span>
          </button>
        </Show>
      </div>
    </section>
  );
}

/** The open conversation draws Details here (`Details.tsx`, portalled from ConversationView). */
function DetailsSlot() {
  onCleanup(() => setDetailsSlot(null));
  return <div ref={setDetailsSlot} />;
}

type Ask = ReturnType<typeof askAbout>;

/** The chat about one conversation: its turns are drawn in the column, the box at its foot. */
function askAbout(messages: () => ThreadMessage[], chatKey: () => string) {
  const [turns, setTurns] = createSignal<Turn[]>(chats.get(chatKey()) ?? []);
  createEffect(on(chatKey, (k) => setTurns(chats.get(k) ?? []), { defer: true }));
  const [busy, setBusy] = createSignal(false);
  const keepFor = (key: string, next: Turn[]) => {
    chats.set(key, next);
    if (chatKey() === key) setTurns(next);
  };
  const send = async (q: string) => {
    const newest = messages()[messages().length - 1];
    const key = chatKey();
    if (!q || busy() || !newest || !key) return;
    setBusy(true);
    const list = () => chats.get(key) ?? [];
    const earlier = list()
      .filter((t) => t.done)
      .map((t) => [t.question, t.answer] as [string, string]);
    const at = list().length;
    keepFor(key, [...list(), { question: q, answer: "", done: null, error: "" }]);
    const update = (patch: Partial<Turn>) => keepFor(key, list().map((t, i) => (i === at ? { ...t, ...patch } : t)));
    try {
      let streamed = "";
      const done = await api.aiAsk(newest.id, q, earlier, (w) => update({ answer: (streamed += w) }));
      update({ answer: done.text, done });
    } catch (e) {
      update({ error: String(e) });
    }
    setBusy(false);
  };
  return { turns, busy, send };
}

function Turns(props: { turns: Turn[]; messages: ThreadMessage[]; sender: (m: ThreadMessage) => string; onJump: (id: number) => void }) {
  /** The answer with each [n] as a chip naming the message, which shows it in the conversation. */
  const cited = (t: Turn) => {
    const ids = t.done?.messages ?? [];
    return t.answer.split(/(\[\d+\])/).map((part) => {
      const n = /^\[(\d+)\]$/.exec(part)?.[1];
      const id = n ? ids[Number(n) - 1] : undefined;
      const m = id ? props.messages.find((x) => x.id === id) : undefined;
      if (!m) return part;
      return (
        <button type="button" class="cite" onClick={() => props.onJump(m.id)} title="Show this message">
          {props.sender(m)} · {when(m.date)}
        </button>
      );
    });
  };
  return (
    <section class="turns" aria-live="polite">
      <h2>Asked about this conversation</h2>
      <For each={props.turns}>
        {(t) => (
          <div class="turn">
            <div class="question">{t.question}</div>
            <Show when={!t.error} fallback={<div class="error">{t.error}</div>}>
              <div class="answer">{t.answer ? cited(t) : "…"}</div>
              <Show when={t.done}>
                {(d) => (
                  <div class="receipt">
                    {PROVIDERS[d().route.provider] ?? d().route.provider} · sent {d().messages.length}{" "}
                    {d().messages.length === 1 ? "message" : "messages"}, {d().sentChars.toLocaleString()} characters · nothing kept
                  </div>
                )}
              </Show>
            </Show>
          </div>
        )}
      </For>
    </section>
  );
}

// Questions worth asking, shown one at a time in the empty box; Tab takes the one on show.
const HINTS = [
  "What was decided?",
  "What do they need from me?",
  "Is there a deadline?",
  "What's still open?",
  "Summarize this in two lines",
  "Who's waiting on whom?",
  "What did I promise?",
  "What changed since the last message?",
  "Which dates or times came up?",
  "What should my reply cover?",
  "Is anyone unhappy here?",
  "What are the next steps?",
  "Who else should know about this?",
  "What numbers were mentioned?",
  "Did they answer my question?",
  "What's the short version?",
];
const HINT_MS = 4000;

function AskDock(props: { ask: Ask }) {
  const [question, setQuestion] = createSignal("");
  // A different question each time the column opens, then the next every few seconds while the box is empty.
  const [hint, setHint] = createSignal(Math.floor(Math.random() * HINTS.length));
  createEffect(() => {
    if (question()) return;
    const timer = window.setInterval(() => setHint((h) => (h + 1) % HINTS.length), HINT_MS);
    onCleanup(() => window.clearInterval(timer));
  });
  const send = (text = question()) => {
    const q = text.trim();
    if (!q || props.ask.busy()) return;
    setQuestion("");
    void props.ask.send(q);
  };
  return (
    <form
      class="ask-dock"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <div class="ask-box">
        <Icon name="message" size={15} />
        <label for="companion-ask" class="visually-hidden">
          Ask about this conversation
        </label>
        <textarea
          id="companion-ask"
          rows="1"
          placeholder={HINTS[hint()]}
          title="Ask about this conversation. Tab takes the suggested question."
          value={question()}
          onInput={(e) => setQuestion(e.currentTarget.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Tab" && !e.shiftKey && !question()) {
              e.preventDefault();
              setQuestion(HINTS[hint()]);
            } else if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        <button type="submit" class="send" disabled={props.ask.busy() || !question().trim()} aria-label="Ask">
          <Icon name="send" size={14} />
        </button>
      </div>
    </form>
  );
}

/** The day something is due, said short: a day that has passed is in the past (idea 150). */
function dueDay(due: number): string {
  const days = daysTo(due);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  return new Date(due * 1000).toLocaleDateString(undefined, days > 1 && days < 7 ? { weekday: "short" } : { day: "numeric", month: "short" });
}

function Promises(props: {
  messages: ThreadMessage[];
  mine: (addr: string) => boolean;
  first: string;
  /** The person's last mail, while it waits for an answer. */
  waits: Wait | undefined;
  /** Its actions stand under it; for someone who never wrote here they are on top. */
  acts: boolean;
  onJump: (id: number) => void;
}) {
  const all = createMemo(() => pledgesOf(props.messages, props.mine));
  const tick = (p: Pledge) => {
    const m = props.messages.find((x) => x.id === p.message);
    if (m) void tickPledge(p, m, all());
  };
  const said = (p: Pledge) =>
    p.who === "You" ? (p.yours ? "You said you would" : "You asked") : p.asked ? `${p.who} asked` : `${p.who} said they would`;
  const dueFull = (due: number) => new Date(due * 1000).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  /** What the person asked in the mail that waits: under its own heading, with how long. */
  const waiting = (p: Pledge) => p.asked && !p.yours && p.message === props.waits?.id;
  const row = (p: Pledge) => (
    <div class="pledge" classList={{ done: pledgeDone(p.key) }}>
      <input type="checkbox" checked={pledgeDone(p.key)} onChange={() => tick(p)} aria-label={`Done: ${p.text}`} />
      <div>
        <button type="button" class="text" onClick={() => props.onJump(p.message)} title={`${said(p)}. Show it in the conversation`}>
          {p.text}
        </button>
        {/* Who it is with goes without saying, unless it is someone other than the person on top. */}
        <Show when={p.who !== "You" && p.who !== props.first}>
          <span class="quiet">{said(p)}</span>
        </Show>
      </div>
      <Show when={waiting(p) ? null : p.due}>
        {(d) => (
          <span class="due" title={`By ${dueFull(d())}`}>
            {dueDay(d())}
          </span>
        )}
      </Show>
      <Show when={waiting(p)}>
        <span class="due" title="Since you asked">
          {waitSaid(props.waits!)}
        </span>
      </Show>
      {/* A row already in Todoist shows its task, so nothing is listed twice. */}
      <Show when={todoistOn() && !waiting(p) && !pledgeDone(p.key)}>
        <Show
          when={taskRows().find((t) => t.source === p.key)}
          fallback={
            <button
              type="button"
              class="plus-task"
              title="Make a Todoist task of it"
              onClick={() => {
                const t = taskOf(p, props.messages);
                startTask(p.message, t.title, t.due, p.key);
              }}
            >
              Add task
            </button>
          }
        >
          {(t) => <span class="in-task">{t().done ? "Done in Todoist" : "In Todoist"}</span>}
        </Show>
      </Show>
    </div>
  );
  // Only what there is: an empty "Owed to you" says nothing worth the room.
  const group = (title: string, rows: () => Pledge[]) => (
    <Show when={rows().length}>
      <section>
        <h2>{title}</h2>
        <div class="rows">
          <For each={rows()}>{row}</For>
        </div>
      </section>
    </Show>
  );
  return (
    <>
      {group("You owe", () => all().filter((p) => p.yours))}
      <Show when={props.waits}>
        {(w) => (
          <section>
            <h2>Waiting for a reply</h2>
            <div class="rows">
              <For
                each={all().filter(waiting)}
                fallback={
                  <div class="pledge plain">
                    <div>{w().ask ?? "You wrote last here."}</div>
                    <span class="due">{waitSaid(w())}</span>
                  </div>
                }
              >
                {row}
              </For>
            </div>
            <Show when={props.acts}>
              <div class="person-do">
                <WaitActs w={w()} />
              </div>
            </Show>
          </section>
        )}
      </Show>
      {group("Owed to you", () => all().filter((p) => !p.yours && !waiting(p)))}
    </>
  );
}

/** A file's kind as a short tag and a tint, so a list of them reads at a glance. */
export function kindOf(name: string, mime: string): [string, string] {
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  if (ext === "pdf") return ["PDF", "pdf"];
  if (["xls", "xlsx", "csv", "ods", "numbers"].includes(ext)) return [ext === "csv" ? "CSV" : "XLS", "sheet"];
  if (["doc", "docx", "odt", "rtf", "pages"].includes(ext)) return ["DOC", "doc"];
  if (mime.startsWith("image/")) return [(ext || "img").slice(0, 4).toUpperCase(), "image"];
  return [(ext || "file").slice(0, 4).toUpperCase(), "other"];
}

export const KINDS: Record<string, string> = { pdf: "PDF", sheet: "Sheets", doc: "Docs", image: "Pictures", other: "Other" };
const kb = (n: number) => (n > 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} kB`);
const monthOf = (seconds: number) => {
  const d = new Date(seconds * 1000);
  return d.toLocaleDateString(undefined, d.getFullYear() === new Date().getFullYear() ? { month: "long" } : { month: "long", year: "numeric" });
};
// The person's files from every conversation: the first few, then all on request.
const FIRST_FILES = 8;

/** The files in this conversation, or every file exchanged with the person (by kind, under month headings). Either
 * opens in Tern's viewer; one from another conversation reads that message first. */
function Files(props: { messages: ThreadMessage[]; sender: (m: ThreadMessage) => string; email: string | null; first: string }) {
  const here = createMemo(() => props.messages.flatMap((m) => filesOf(m).map(({ file: a, index }) => ({ m, a, index }))).reverse());
  const [theirs, setTheirs] = createSignal<PersonFile[]>([]);
  // null: the default, this conversation's files. Without any, one line opens the older ones: unasked, they pushed
  // Recent out of sight (idea 181).
  const [wide, setWide] = createSignal<boolean | null>(null);
  const [kind, setKind] = createSignal("all");
  const [more, setMore] = createSignal(false);
  createEffect(
    on(
      () => props.email,
      (email) => {
        batch(() => (setTheirs([]), setWide(null), setKind("all"), setMore(false)));
        if (email) void api.personFiles(email).then((f) => props.email === email && setTheirs(f), () => {});
      },
    ),
  );
  const all = () => wide() ?? false;
  const kinds = createMemo(() => {
    const n = new Map<string, number>();
    for (const f of theirs()) n.set(kindOf(f.name, f.mime)[1], (n.get(kindOf(f.name, f.mime)[1]) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]);
  });
  const picked = createMemo(() => theirs().filter((f) => kind() === "all" || kindOf(f.name, f.mime)[1] === kind()));
  const shown = () => (more() ? picked() : picked().slice(0, FIRST_FILES));
  /** The shown files by month, newest first. */
  const months = createMemo(() => {
    const out: { month: string; files: PersonFile[] }[] = [];
    for (const f of shown()) {
      const month = monthOf(f.date);
      if (out.at(-1)?.month === month) out.at(-1)!.files.push(f);
      else out.push({ month, files: [f] });
    }
    return out;
  });
  const show = async (f: PersonFile) => {
    const m = props.messages.find((x) => x.id === f.messageId) ?? (await api.thread(f.messageId)).find((x) => x.id === f.messageId);
    if (m) setViewing({ message: m, index: f.index });
  };
  const row = (tagged: [string, string], name: string, quiet: string, more: string, open: () => void) => (
    // The same viewer as a file in the conversation; it has Open with the system for what it can't show.
    <button type="button" class="file" onClick={open} title={`Show ${name}: ${more}`}>
      <span class={`tile kind-tone ${tagged[1]}`}>{tagged[0].slice(0, 3)}</span>
      <span class="name">{name}</span>
      <span class="quiet">{quiet}</span>
    </button>
  );
  return (
    <Show when={here().length || theirs().length}>
      <section>
        <div class="files-head">
          <h2>Files</h2>
          <Show when={theirs().length > here().length}>
            <fieldset class="which" aria-label="Which files">
              <Show when={here().length}>
                <button type="button" aria-pressed={!all()} onClick={() => setWide(false)}>
                  Here {here().length}
                </button>
              </Show>
              <button type="button" aria-pressed={all()} onClick={() => setWide(here().length ? true : !all())}>
                With {props.first} {theirs().length}
              </button>
            </fieldset>
          </Show>
        </div>
        <Show
          when={all() && theirs().length > here().length}
          fallback={
            <Show when={here().length}>
              <div class="rows">
              <For each={here()}>
                {(f) => row(kindOf(f.a.name, f.a.mime), f.a.name, kb(f.a.size), `${props.sender(f.m)}, ${when(f.m.date)}`, () => setViewing({ message: f.m, index: f.index }))}
              </For>
              </div>
            </Show>
          }
        >
          <Show when={kinds().length > 1}>
            <fieldset class="kinds" aria-label="Kind of file">
              <button type="button" aria-pressed={kind() === "all"} onClick={() => setKind("all")}>
                All
              </button>
              <For each={kinds()}>
                {([k, n]) => (
                  <button type="button" aria-pressed={kind() === k} onClick={() => setKind(k)}>
                    {KINDS[k]} {n}
                  </button>
                )}
              </For>
            </fieldset>
          </Show>
          <For each={months()}>
            {(g) => (
              <>
                <h3 class="month">{g.month}</h3>
                <div class="rows">
                  <For each={g.files}>
                    {(f) => row(kindOf(f.name, f.mime), f.name, when(f.date), `${f.mine ? "You" : props.first}, ${f.subject || "(no subject)"}`, () => void show(f))}
                  </For>
                </div>
              </>
            )}
          </For>
          <Show when={!more() && picked().length > FIRST_FILES}>
            <button type="button" class="link more-files" onClick={() => setMore(true)}>
              Show all {picked().length}
            </button>
          </Show>
        </Show>
      </section>
    </Show>
  );
}
