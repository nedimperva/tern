// Settings → Calendars: the Google accounts whose calendars Tern reads, a switch per calendar, and what that brings.
// Read only: nothing here, or anywhere in Tern, changes a calendar.

import { createSignal, For, onMount, Show } from "solid-js";
import { api, type CalendarAccount } from "../../api";
import { calendarAccounts, loadCalendars, setCalendarAccounts } from "../../app/calendars";
import { accounts } from "../../app/state";
import { ago, clock } from "../../times";
import { Icon } from "../Icon";
import { Chip, Group, Preview, Row, Switch } from "./shared";

const HOW = "https://github.com/nedimperva/tern/blob/main/docs/gmail.md#1-create-the-client";

export function CalendarSettings() {
  /** This build has a Google client to sign in with; null until known. */
  const [google, setGoogle] = createSignal<boolean | null>(null);
  const [busy, setBusy] = createSignal("");
  const [error, setError] = createSignal("");
  onMount(() => {
    void api.googleAvailable().then(setGoogle, () => setGoogle(false));
    void loadCalendars().catch((e) => setError(String(e)));
  });
  /** Runs one thing at a time and says what went wrong. */
  const run = async (what: string, act: () => Promise<unknown>) => {
    if (busy()) return;
    setBusy(what);
    setError("");
    try {
      await act();
      await loadCalendars();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  };
  // The Google account that already has its mail here is most likely the one with the calendar.
  const hint = () => accounts().find((a) => a.auth === "google" && !calendarAccounts().some((c) => c.email.toLowerCase() === a.email.toLowerCase()))?.email;
  const connect = (email?: string) => run("connect", () => api.calendarConnect(email));
  const show = (a: CalendarAccount, id: string, shown: boolean) => {
    // The switch answers at once; reading a calendar just ticked takes a moment.
    setCalendarAccounts(calendarAccounts().map((x) => (x.email === a.email ? { ...x, calendars: x.calendars.map((c) => (c.id === id ? { ...c, shown } : c)) } : x)));
    setError("");
    void api
      .calendarShow(a.email, id, shown)
      .catch((e) => setError(String(e)))
      .finally(() => void loadCalendars());
  };
  /** The picture's colours are the ticked calendars', once there are any. */
  const ticked = (n: number, name: string, colour: string) => calendarAccounts().flatMap((a) => a.calendars).filter((c) => c.shown)[n] ?? { name, colour };
  return (
    <>
      <Preview label="A day in Coming up" note="They also show in the morning, beside an invitation for the same day, and as you pick a day to snooze to. Where a mail and a calendar mean the same thing, it is one line.">
        <div class="preview-sheet calendar-preview" aria-hidden="true">
          <For
            each={[
              { time: "", what: "Ski trip", from: ticked(1, "Family", "#0b8043").name, colour: ticked(1, "Family", "#0b8043").colour },
              { time: 9.5, what: "Standup", from: ticked(0, "Work", "#3f51b5").name, colour: ticked(0, "Work", "#3f51b5").colour },
              { time: 14, what: "Design review", from: "Grace Hopper, from a mail", colour: "" },
            ]}
          >
            {(r) => (
              <div>
                <span class="time">{typeof r.time === "number" ? clock(new Date(2026, 0, 1, Math.floor(r.time), (r.time % 1) * 60).getTime() / 1000) : r.time}</span>
                <Show when={r.colour} fallback={<Icon name="calendar" size={15} />}>
                  <span class="calendar-dot" style={{ "--label": r.colour }} />
                </Show>
                <strong>{r.what}</strong>
                <span class="small">{r.from}</span>
              </div>
            )}
          </For>
        </div>
      </Preview>
      <Show when={google() === false}>
        <Group title="Google Calendar">
          <Row
            title="This build has no Google sign-in"
            help={
              <>
                It needs a Google client of its own, the same one that signs in to Gmail.{" "}
                <button type="button" class="link" onClick={() => void api.openUrl(HOW)}>
                  How to add one
                </button>
              </>
            }
          />
        </Group>
      </Show>
      <For each={calendarAccounts()}>
        {(a) => (
          <Group
            title={a.email}
            note={a.readAt ? `read ${ago(a.readAt)}` : undefined}
            end={
              <button type="button" class="link" disabled={!!busy()} onClick={() => void run("read", () => api.calendarRead(true))}>
                {busy() === "read" ? "Reading…" : "Read again"}
              </button>
            }
          >
            <Show when={a.problem}>
              {(why) => (
                <Row title="Not being read" help={why()}>
                  <span class="value-action">
                    <Chip tone="warn">Stopped</Chip>
                    <Show
                      when={a.signInAgain}
                      fallback={
                        <button type="button" onClick={() => void api.openUrl(HOW)}>
                          How to turn it on
                        </button>
                      }
                    >
                      <button type="button" class="primary" disabled={!!busy()} onClick={() => void connect(a.email)}>
                        {busy() === "connect" ? "Waiting for the browser…" : "Sign in again"}
                      </button>
                    </Show>
                  </span>
                </Row>
              )}
            </Show>
            <Show when={!a.problem && !a.calendars.length}>
              <Row title="No calendars yet" help={a.readAt ? "This Google account has none." : "Tern has not reached Google Calendar yet. It tries again every ten minutes."} />
            </Show>
            <For each={a.calendars}>
              {(c) => (
                <div class="setting calendar">
                  <span class="title">
                    <span class="calendar-dot" style={{ "--label": c.colour }} />
                    {c.name}
                  </span>
                  <Switch label={`Show ${c.name}`} on={c.shown} onChange={(on) => show(a, c.id, on)} />
                </div>
              )}
            </For>
            <Row title="Stop reading this account" help="Tern forgets its events and the sign-in. Nothing changes in Google Calendar.">
              <button type="button" class="danger-text" disabled={!!busy()} onClick={() => void run("forget", () => api.calendarForget(a.email))}>
                Disconnect
              </button>
            </Row>
          </Group>
        )}
      </For>
      <Show when={google()}>
        <Group title={calendarAccounts().length ? "Another account" : "Google Calendar"}>
          <Row
            title={calendarAccounts().length ? "Add a Google account" : "Connect your calendar"}
            help="Google opens in your browser and asks for two things: to see which calendars you have, and to see what is on them. Leave both ticked."
          >
            <button type="button" classList={{ primary: !calendarAccounts().length }} disabled={!!busy()} onClick={() => void connect(calendarAccounts().length ? undefined : hint())}>
              {busy() === "connect" ? "Waiting for the browser…" : "Connect"}
            </button>
          </Row>
        </Group>
      </Show>
      <Show when={error()}>
        <p class="setting-error">{error()}</p>
      </Show>
    </>
  );
}
