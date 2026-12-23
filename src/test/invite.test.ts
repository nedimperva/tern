import { expect, test } from "vitest";
import { answerFile, hours, readInvite } from "../invite";

const file = (event: string[], method = "REQUEST", before: string[] = []) => ["BEGIN:VCALENDAR", "VERSION:2.0", `METHOD:${method}`, ...before, "BEGIN:VEVENT", ...event, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
const review = [
  "UID:abc@cal.example",
  "SEQUENCE:2",
  "DTSTART;TZID=Europe/Amsterdam:20270107T140000",
  "DTEND;TZID=Europe/Amsterdam:20270107T150000",
  "SUMMARY:Design review\\, part 2",
  "LOCATION:Studio 4\\nKeizersgracht 120",
  'ORGANIZER;CN="Hopper, Grace: chair":mailto:grace@example.com',
  "ATTENDEE;CN=Alan Turing;PARTSTAT=ACCEPTED;ROLE=REQ-PARTICIPA",
  " NT:mailto:alan@example.com",
  "ATTENDEE;PARTSTAT=NEEDS-ACTION;CN=me@example.com:MAILTO:me@example.com",
  "BEGIN:VALARM",
  "SUMMARY:Alarm",
  "END:VALARM",
];
const utc = (...a: [number, number, number, number, number]) => Date.UTC(...a) / 1000;

test("an invitation says when, where and who", () => {
  const i = readInvite(file(review))!;
  expect(i).toMatchObject({ method: "request", uid: "abc@cal.example", sequence: 2, what: "Design review, part 2", where: "Studio 4, Keizersgracht 120", repeats: null, allDay: false });
  expect([i.at, i.end]).toEqual([utc(2027, 0, 7, 13, 0), utc(2027, 0, 7, 14, 0)]);
  expect(i.organizer).toEqual({ email: "grace@example.com", name: "Hopper, Grace: chair", state: null });
  expect(i.guests).toEqual([
    { email: "alan@example.com", name: "Alan Turing", state: "yes" },
    { email: "me@example.com", name: "", state: null },
  ]);
});

test("Outlook's zone names are read from the file's own rules, summer and winter", () => {
  const zone = [
    "BEGIN:VTIMEZONE", "TZID:Our Office Time",
    "BEGIN:STANDARD", "DTSTART:16010101T030000", "TZOFFSETFROM:+0200", "TZOFFSETTO:+0100", "RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10", "END:STANDARD",
    "BEGIN:DAYLIGHT", "DTSTART:16010101T020000", "TZOFFSETFROM:+0100", "TZOFFSETTO:+0200", "RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3", "END:DAYLIGHT",
    "END:VTIMEZONE",
  ];
  const at = (day: string) => readInvite(file(["UID:1", `DTSTART;TZID=Our Office Time:${day}T140000`, "DURATION:PT1H30M"], "REQUEST", zone))!;
  expect(at("20270107").at).toBe(utc(2027, 0, 7, 13, 0));
  expect(at("20270707").at).toBe(utc(2027, 6, 7, 12, 0));
  expect(at("20270328").at).toBe(utc(2027, 2, 28, 12, 0));
  expect(at("20270327").at).toBe(utc(2027, 2, 27, 13, 0));
  expect(at("20270107").end).toBe(utc(2027, 0, 7, 14, 30));
});

test("all day, repeating, called off, and nothing to show", () => {
  const day = readInvite(file(["UID:1", "DTSTART;VALUE=DATE:20270107", "DTEND;VALUE=DATE:20270108", "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TH"], "PUBLISH"))!;
  expect(day).toMatchObject({ method: "publish", allDay: true, repeats: "Every 2 weeks", what: "(no title)" });
  expect(new Date(day.at * 1000).getHours()).toBe(0);
  expect(hours(day)).toBe("All day");
  expect(hours({ ...day, end: day.at + 3 * 86_400 })).toMatch(/^All day, until .*9/);
  expect(readInvite(file([...review, "STATUS:CANCELLED"]))!.method).toBe("cancel");
  expect(readInvite("BEGIN:VCALENDAR\r\nEND:VCALENDAR")).toBeNull();
  expect(readInvite(file(["UID:1", "DTSTART:soon"]))).toBeNull();
  expect(readInvite(null)).toBeNull();
});

test("the answer names the event as it came and only me", () => {
  const answer = answerFile(readInvite(file(review))!, { email: "me@example.com", name: 'Ana "A" Ćosić\r\nX:1' }, "maybe", utc(2026, 11, 23, 8, 0));
  expect(answer).toContain("METHOD:REPLY\r\n");
  expect(answer).toContain("UID:abc@cal.example\r\n");
  expect(answer).toContain("DTSTART;TZID=Europe/Amsterdam:20270107T140000\r\n");
  expect(answer).toContain("DTSTAMP:20261223T080000Z\r\n");
  expect(answer).not.toContain("alan@");
  expect(answer).not.toContain("\nX:1");
  expect(answer.split("\r\n").every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
  const back = readInvite(answer)!;
  expect(back.method).toBe("reply");
  expect(back.guests).toEqual([{ email: "me@example.com", name: "Ana A ĆosićX:1", state: "maybe" }]);
});
