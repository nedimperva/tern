// The calendars Tern reads beside the mail (Settings → Calendars): Google's, read only, and only the ticked ones. The
// engine reads them every ten minutes and keeps them on this computer; this holds what it has.

import { batch, createSignal, onCleanup } from "solid-js";
import { api, type CalendarAccount, type CalendarEvent } from "../api";

export const [calendarAccounts, setCalendarAccounts] = createSignal<CalendarAccount[]>([]);
/** What is on the ticked calendars, from today on. */
export const [calendarEvents, setCalendarEvents] = createSignal<CalendarEvent[]>([]);
/** When the calendars were last read, in seconds; the oldest account counts. */
export const calendarsReadAt = () => Math.min(...calendarAccounts().map((a) => a.readAt ?? 0));
export const hasCalendars = () => calendarAccounts().some((a) => a.calendars.some((c) => c.shown));

let loading: Promise<void> | null = null;
/** Reads what the engine has. */
export async function loadCalendars() {
  const today = new Date().setHours(0, 0, 0, 0) / 1000;
  const [accounts, events] = await Promise.all([api.calendarAccounts(), api.calendarEvents(today)]);
  batch(() => (setCalendarAccounts(accounts), setCalendarEvents(events)));
}
/** The same once, for whoever needs them first: a mail in a window of its own has nobody watching them. */
export const calendarsLoaded = () => (loading ??= loadCalendars().catch(() => {}));

/** Asks Google again if what is here is older than a minute, on opening a screen that shows it. */
export const lookAgain = () => {
  if (hasCalendars()) void api.calendarRead(false).catch(() => {});
};

/** Follows what the engine reads. App runs this once. */
export function watchCalendars() {
  void calendarsLoaded();
  api.onCalendars(() => void loadCalendars().catch(() => {}));
  // Yesterday's events are gone from the list when a day begins while Tern stays open.
  const hourly = window.setInterval(() => void loadCalendars().catch(() => {}), 3_600_000);
  onCleanup(() => clearInterval(hourly));
}
