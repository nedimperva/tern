// Times are written one way everywhere (idea 179): "8:35", in the system's own 12 or 24 hours. A weekday or a date
// beside a time is put in front of it by hand, as some locales pad the hour ("Fri 08:00") once a day is asked for too.

const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const dayMonth = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

/** "8:35" for a time in Unix seconds. */
export const clock = (seconds: number) => time.format(new Date(seconds * 1000));
/** "14:00–15:00", "2:00–3:00 PM". Put together by hand: a range from the formatter pads the hour ("08:35–09:05"). */
export const clockRange = (from: number, to: number) => {
  const [a, b] = [clock(from), clock(to)];
  const half = /\s?[AP]M$/i;
  return `${half.exec(a)?.[0] === half.exec(b)?.[0] ? a.replace(half, "") : a}–${b}`;
};
/** "Fri 8:35". */
export const weekdayClock = (seconds: number) => `${weekday.format(new Date(seconds * 1000))} ${clock(seconds)}`;
const wholeDay = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const wholeDate = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
/** The day and the time in full: "Mon, 21 Dec, 8:35" this year, else "21 Dec 2025, 8:35". */
export const fullClock = (seconds: number, now = Date.now()) => {
  const d = new Date(seconds * 1000);
  return `${(d.getFullYear() === new Date(now).getFullYear() ? wholeDay : wholeDate).format(d)}, ${clock(seconds)}`;
};
/** "21 Dec, 8:35". */
export const dateClock = (seconds: number) => `${dayMonth.format(new Date(seconds * 1000))}, ${clock(seconds)}`;

const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
/** Whole days from today to the day of `seconds`: 0 today, 1 tomorrow, -1 yesterday. */
export const daysTo = (seconds: number, now = Date.now()) => Math.round((startOfDay(seconds * 1000) - startOfDay(now)) / 86_400_000);

/** When something comes back: "18:00" today, "Fri 8:00" within the week, else "4 Jan, 9:00". */
export const until = (seconds: number, now = Date.now()) => {
  const days = daysTo(seconds, now);
  return days === 0 ? clock(seconds) : days > 0 && days < 7 ? weekdayClock(seconds) : dateClock(seconds);
};

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
/** How long ago, within the last month: "just now", "5 minutes ago", "yesterday"; an older time is its date. */
export const ago = (seconds: number, now = Date.now()): string => {
  const minutes = Math.round((now / 1000 - seconds) / 60);
  if (minutes < 1) return "just now";
  if (minutes < 60) return relative.format(-minutes, "minute");
  const days = -daysTo(seconds, now);
  if (days === 0) return relative.format(-Math.round(minutes / 60), "hour");
  return days < 30 ? relative.format(-days, "day") : dateClock(seconds);
};

const longDay = new Intl.DateTimeFormat(undefined, { weekday: "long" });
const dayMonthLong = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long" });
/** "today", "tomorrow", "Monday" within the week, else "4 January". */
export const dayName = (seconds: number, now = Date.now()) => {
  const days = daysTo(seconds, now);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  return (days > 1 && days < 7 ? longDay : dayMonthLong).format(new Date(seconds * 1000));
};
