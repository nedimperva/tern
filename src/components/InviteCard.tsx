// An invitation, above the mail it came in (docs/design/ui.md §4.2e, canvas "Tern next ideas", 10): when, where and
// who, answered here. The answer is an ordinary mail in the outbox, with the usual undo; no calendar account.

import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { api, type ThreadMessage } from "../api";
import { accountOf, isMine, remindAt } from "../app/actions";
import { aheadSources, answersGiven, comingFrom } from "../app/ahead";
import { sendShort } from "../app/composing";
import { accounts } from "../app/state";
import { showToast } from "../app/toast";
import type { Coming } from "../coming";
import { type Answer, ANSWER_SUBJECT, ANSWER_WORDS, answerFile, type Guest, hours, type Invite, readInvite } from "../invite";
import { Avatar } from "./ConversationView";
import { Icon } from "./Icon";

const day = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });
const dayYear = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const SAID: Record<Answer, string> = { yes: "Coming", maybe: "Maybe", no: "Not coming" };
const YOU: Record<Answer, string> = { yes: "You said yes.", maybe: "You said maybe.", no: "You said no." };
const CHOICES: [Answer, string][] = [["yes", "Yes"], ["maybe", "Maybe"], ["no", "No"]];
const GUESTS = 5;

const isFile = (a: { name: string; mime: string }) => a.mime === "text/calendar" || /\.ics$/i.test(a.name);
/** The mail carries an invitation, or a calendar file from before Tern kept them. */
export const hasInvite = (m: ThreadMessage) => !!m.invite || m.attachments.some(isFile);

export function InviteCard(props: { m: ThreadMessage }) {
  // Mail synced before Tern kept the calendar part: it comes down when asked for, like a file.
  const [fetched, setFetched] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const invite = createMemo(() => readInvite(props.m.invite ?? fetched()));
  const show = async () => {
    setBusy(true);
    try {
      const text = await api.readInvite(props.m.id);
      if (readInvite(text)) setFetched(text);
      else setError("There is no event in this file.");
    } catch (e) {
      setError(String(e));
    }
    setBusy(false);
  };
  return (
    <Show
      when={invite()}
      fallback={
        <Show when={!props.m.invite}>
          <p class="invite-ask">
            <Icon name="calendar" size={15} />
            <Show
              when={!error()}
              fallback={error()}
            >
              <button type="button" class="link" disabled={busy()} onClick={() => void show()}>
                {busy() ? "Getting the invitation…" : "Show the invitation"}
              </button>
            </Show>
          </p>
        </Show>
      }
    >
      {(i) => <Card m={props.m} i={i()} />}
    </Show>
  );
}

function Card(props: { m: ThreadMessage; i: Invite }) {
  const now = () => Date.now() / 1000;
  const over = () => (props.i.end ?? props.i.at + (props.i.allDay ? 86_400 : 3600)) < now();
  const date = () => {
    const d = new Date(props.i.at * 1000);
    return (d.getFullYear() === new Date().getFullYear() || d.getTime() - Date.now() < 90 * 86_400_000 ? day : dayYear).format(d);
  };
  const short = (g: Guest | null) => (g?.name || g?.email || "them").split(/[\s@]/)[0];
  const host = () => props.i.organizer;
  const hosting = () => !!host() && isMine(host()!.email);
  const me = () => {
    const mine = props.i.guests.find((g) => isMine(g.email));
    const account = accounts().find((a) => a.id === props.m.accountId);
    return { email: mine?.email ?? account?.email ?? accountOf(props.m.accountId), name: account?.displayName ?? "" };
  };
  const guests = () => {
    const rest = props.i.guests.filter((g) => g.email.toLowerCase() !== host()?.email.toLowerCase());
    return [...(host() ? [host()!] : []), ...rest];
  };
  const [all, setAll] = createSignal(false);

  const [answer, setAnswer] = createSignal<Answer | null>(null);
  const stateOf = (g: Guest) => (isMine(g.email) ? answer() : null) ?? g.state;
  const [line, setLine] = createSignal("");
  const [sameDay, setSameDay] = createSignal<Coming[]>([]);
  const answerable = () => props.i.method === "request" && !!host() && !hosting() && !isMine(props.m.fromAddr) && !over();
  createEffect(
    on(() => [props.m.id, props.i.uid] as const, async ([id, uid]) => {
      setAnswer(null);
      setSameDay([]);
      if (props.i.method === "reply" || over()) return;
      try {
        const given = await answersGiven();
        if (id !== props.m.id) return;
        // The file names an answer given elsewhere (a phone, a calendar) when an update comes.
        setAnswer(given.get(`${props.m.accountId}:${uid}`) ?? props.i.guests.find((g) => isMine(g.email))?.state ?? null);
        const at = new Date(props.i.at * 1000).toDateString();
        const others = comingFrom(await aheadSources(), given).filter((c) => new Date(c.at * 1000).toDateString() === at && c.row.threadId !== props.m.threadId);
        if (id === props.m.id) setSameDay(others);
      } catch {
        // The card still answers without what else is that day.
      }
    }),
  );

  const say = async (choice: Answer) => {
    const before = answer();
    const { m, i } = props;
    const note = line().trim();
    const to = host()!;
    const keep = (a: Answer | null) => (setAnswer(a), api.setInviteAnswer(m.accountId, i.uid, a));
    setLine("");
    await keep(choice);
    const back = () => {
      setLine(note);
      return keep(before);
    };
    const sent = await sendShort(m.id, "reply", note || ANSWER_WORDS[choice], `${short(to)} gets your ${choice}`, () => void back(), [], {
      to: [to.name ? `${to.name.replace(/[",<>]/g, "")} <${to.email}>` : to.email],
      cc: [],
      subject: `${ANSWER_SUBJECT[choice]}: ${i.what}`,
      calendar: answerFile(i, me(), choice, Math.floor(now())),
    });
    if (!sent) await back();
  };

  const dayBefore = () => {
    const d = new Date(props.i.at * 1000);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, 9).getTime() / 1000;
  };
  const timeline = createMemo(() =>
    [
      ...sameDay().map((c) => ({ at: c.allDay ? 0 : c.at, when: c.allDay ? "" : time.format(new Date(c.at * 1000)), what: c.what, note: c.from, here: false })),
      { at: props.i.allDay ? 0 : props.i.at, when: hours(props.i), what: props.i.what, note: "", here: true },
    ].sort((a, b) => a.at - b.at),
  );

  return (
    <Show
      when={props.i.method !== "reply"}
      fallback={
        <p class="invite-ask">
          <Icon name="calendar" size={15} />
          <span>
            {short(props.i.guests[0] ?? null)} said {props.i.guests[0]?.state ?? "something"} to {props.i.what}, {date()}
          </span>
        </p>
      }
    >
      <section class="invite" aria-label="Invitation" classList={{ off: props.i.method === "cancel" }}>
        <div class="top">
          <div class="when">
            <strong>{date()}</strong>
            <span class="hours">{hours(props.i)}</span>
            <Show when={props.i.where}>
              <span class="fact">
                <Icon name="map-pin" size={15} />
                <Show when={/^https:\/\/\S+$/.test(props.i.where)} fallback={<span>{props.i.where}</span>}>
                  <button type="button" class="link" onClick={() => void api.openUrl(props.i.where)} title={props.i.where}>
                    {new URL(props.i.where).hostname}
                  </button>
                </Show>
              </span>
            </Show>
            <span class="fact">
              <Icon name="repeat" size={15} />
              {props.i.repeats ?? "Once"}
            </span>
          </div>
          <Show when={guests().length}>
            <ul>
              <For each={guests().slice(0, all() ? undefined : GUESTS)}>
                {(g, n) => (
                  <li title={g.email}>
                    <Avatar addr={g.email} name={g.name} />
                    <span>{isMine(g.email) ? "You" : g.name || g.email}</span>
                    <small classList={{ yes: stateOf(g) === "yes" }}>{n() === 0 && host() ? "Organiser" : stateOf(g) ? SAID[stateOf(g)!] : "No answer"}</small>
                  </li>
                )}
              </For>
              <Show when={guests().length > GUESTS && !all()}>
                <li>
                  <button type="button" class="link" onClick={() => setAll(true)}>
                    {guests().length - GUESTS} more
                  </button>
                </li>
              </Show>
            </ul>
          </Show>
        </div>
        <Show when={props.i.method === "cancel"}>
          <p class="note">Called off by {short(host())}.</p>
        </Show>
        <Show when={props.i.method === "request" && over()}>
          <p class="note">This is over.{answer() ? ` ${YOU[answer()!]}` : ""}</p>
        </Show>
        <Show when={answerable()}>
          <fieldset class="answers" aria-label="Your answer">
            <For each={CHOICES}>
              {([id, name]) => (
                <button type="button" aria-pressed={answer() === id} classList={{ primary: answer() === id }} disabled={answer() === id && !line().trim()} onClick={() => void say(id)}>
                  <Show when={answer() === id}>
                    <Icon name="check" size={14} />
                  </Show>
                  {name}
                </button>
              )}
            </For>
            <input
              type="text"
              aria-label={`A line to ${short(host())}`}
              placeholder={`Add a line to ${short(host())}`}
              value={line()}
              onInput={(e) => setLine(e.currentTarget.value)}
              onKeyDown={(e) => {
                // Enter gives the answer already given again, with the line; before one, it is not clear which.
                if (e.key === "Enter" && answer()) void say(answer()!);
                else if (e.key === "Escape") e.currentTarget.blur();
                else return;
                e.preventDefault();
                e.stopPropagation();
              }}
            />
          </fieldset>
        </Show>
      </section>
      <Show when={props.i.method !== "cancel" && !over()}>
        <div class="invite-day">
          <Show when={sameDay().length}>
            <h3>The same day, from your mail</h3>
            <For each={timeline()}>
              {(s) => (
                <div class="slot" classList={{ here: s.here }}>
                  <time>{s.when}</time>
                  <span>
                    {s.what}
                    <Show when={s.note}>
                      <small>{s.note}</small>
                    </Show>
                  </span>
                </div>
              )}
            </For>
          </Show>
          <div class="acts">
            <button type="button" class="word" onClick={() => void api.openInvite(props.m.id).catch((e) => showToast(String(e), []))}>
              Open in my calendar app
            </button>
            <Show when={dayBefore() > now()}>
              <button type="button" class="word" onClick={() => void remindAt(props.m, dayBefore())} title="This mail comes back to the inbox then">
                Remind me the day before
              </button>
            </Show>
          </div>
        </div>
      </Show>
    </Show>
  );
}
