// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { findDaySaid, findWhenSaid } from "../facts";
import type { ThreadMessage } from "../api";
import { mailTimes, timesFrom } from "../snoozeTimes";

const secs = (...d: [number, number, number, number?, number?]) => Math.floor(new Date(d[0], d[1], d[2], d[3] ?? 0, d[4] ?? 0).getTime() / 1000);
const sent = secs(2026, 11, 22, 9);

describe("findWhenSaid", () => {
  it("keeps the words that name the day, with the weekday and the times beside it", () => {
    expect(findWhenSaid("The offsite is set for Friday 1 January, 10:00 to 16:00, at Studio 4.", sent)).toMatchObject({
      said: "Friday 1 January, 10:00 to 16:00",
      when: { at: secs(2027, 0, 1, 10), end: secs(2027, 0, 1, 16) },
      index: 23,
    });
    expect(findDaySaid("Vidimo se 5. januar.", sent)?.said).toBe("5. januar.");
    expect(findWhenSaid("Rok je 5. januar.", sent)?.said).toBe("Rok je 5. januar.");
  });
});

describe("timesFrom", () => {
  it("offers the day before and that morning, saying why", () => {
    const { times, day } = timesFrom("See you Friday 1 January, 10:00.", sent, sent);
    expect(times).toEqual([
      { name: "The day before", due: secs(2026, 11, 31, 9), said: "It says “Friday 1 January, 10:00”" },
      { name: "That morning", due: secs(2027, 0, 1, 8) },
    ]);
    expect(day).toBe(secs(2027, 0, 1, 10));
  });
  it("leaves out what has passed", () => {
    const { times } = timesFrom("See you 23 December at 14:00.", sent, secs(2026, 11, 22, 12));
    expect(times.map((t) => t.name)).toEqual(["That morning", "An hour before"]);
    expect(timesFrom("See you 23 December at 14:00.", sent, secs(2026, 11, 24)).times).toEqual([]);
  });
  it("offers nothing for a mail without a day", () => {
    expect(timesFrom("Thanks, all good.", sent, sent)).toEqual({ times: [], day: null });
  });
});

describe("mailTimes", () => {
  const invitation = (method: string) =>
    ["BEGIN:VCALENDAR", `METHOD:${method}`, "BEGIN:VEVENT", "UID:a@example.com", "SUMMARY:Design review", "DTSTART:20270107T140000", "DTEND:20270107T150000", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  const mail = (invite: string) => [{ id: 1, bodyLoaded: true, bodyText: "Can you come?", date: sent, invite } as ThreadMessage];
  it("takes an invitation's own day, unless it was called off", () => {
    const got = mailTimes(mail(invitation("REQUEST")), sent);
    expect(got.day).toBe(secs(2027, 0, 7, 14));
    expect(got.times[0]).toEqual({ name: "The day before", due: secs(2027, 0, 6, 9), said: "For “Design review”" });
    expect(mailTimes(mail(invitation("CANCEL")), sent).times).toEqual([]);
  });
});
