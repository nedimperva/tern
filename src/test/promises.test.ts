// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { dueIn, promisesIn, taskWords } from "../promises";

const at = Math.floor(new Date(2026, 9, 26, 10).getTime() / 1000);
const m = (id: number, fromAddr: string, fromName: string, bodyText: string) => ({ id, fromAddr, fromName, bodyText, snippet: "", date: at });
const mine = (a: string) => a === "me@x.com";

describe("promises in a conversation", () => {
  const thread = [
    m(1, "ana@x.com", "Ana Rossi", "Hi,\n\nCan you confirm the EU totals by Thursday?\n\nI will send the board pack on Friday.\n\nAna"),
    m(2, "me@x.com", "Me", "Sure. I'll check the numbers tomorrow morning.\n\nOn Mon, Ana wrote:\n> Can you confirm the EU totals?"),
  ];
  const found = promisesIn(thread, mine);

  it("splits what you owe from what is owed to you, and lets an answered question go", () => {
    expect(promisesIn(thread.slice(0, 1), mine).filter((p) => p.yours).map((p) => [p.who, p.text])).toEqual([["Ana", "Can you confirm the EU totals by Thursday?"]]);
    expect(found.filter((p) => p.yours).map((p) => [p.who, p.text])).toEqual([["You", "I'll check the numbers tomorrow morning."]]);
    expect(found.filter((p) => !p.yours).map((p) => [p.who, p.text])).toEqual([["Ana", "I will send the board pack on Friday."]]);
  });

  it("reads the day it is due and leaves quotes alone", () => {
    // Sent on Monday 26 October: "by Thursday" is the 29th, "on Friday" the 30th, "tomorrow" the 27th.
    const asked = promisesIn(thread.slice(0, 1), mine);
    expect(new Date(asked[0].due! * 1000).getDate()).toBe(29);
    expect(new Date(asked[1].due! * 1000).getDate()).toBe(30);
    expect(new Date(found[1].due! * 1000).getDate()).toBe(27);
    expect(dueIn("Whenever suits you.", at)).toBeNull();
    expect(found).toHaveLength(2);
    expect(new Set([...found, ...asked].map((p) => p.key)).size).toBe(3);
  });

  it("reads Bosnian words whole", () => {
    const bs = promisesIn(
      [
        m(3, "me@x.com", "Me", "Ovo je za pištolj, za pumpu koju ćemo koristiti za farbanje mosta na Ostrošcu."),
        m(4, "jasna@x.com", "Jasna", "Možeš li poslati konačan broj u četvrtak?\n\nPoslat ću ponudu sutra."),
      ],
      mine,
    );
    expect(bs.map((p) => [p.who, p.yours, p.text])).toEqual([
      ["Jasna", true, "Možeš li poslati konačan broj u četvrtak?"],
      ["Jasna", false, "Poslat ću ponudu sutra."],
    ]);
    // Sent on Monday 26 October: "u četvrtak" is the 29th.
    expect(new Date(bs[0].due! * 1000).getDate()).toBe(29);
  });

  it("leaves out what goes with the mail itself, and reads the joined future", () => {
    const bs = promisesIn(
      [
        m(5, "me@x.com", "Me", "Sve što trenutno mogu pročitati na njemu je Graco MAX WPR 4050, a u prilogu šaljem i sliku.\n\nUplatu šaljem odmah."),
        m(6, "gama@x.com", "GamaTrade", "Ok, poslacu sutra brzom postom.\n\nPozdrav iz ulice Titove, za jedinicu u Konjicu."),
      ],
      mine,
    );
    expect(bs.map((p) => [p.who, p.yours, p.text])).toEqual([
      ["You", true, "Uplatu šaljem odmah."],
      ["GamaTrade", false, "Ok, poslacu sutra brzom postom."],
    ]);
    expect(new Date(bs[1].due! * 1000).getDate()).toBe(27);
  });

  it("keeps a question open while the answer is only a draft, and one mail knows about later ones", () => {
    const draft = { ...thread[1], draftId: 7 };
    expect(promisesIn([thread[0], draft], mine).filter((p) => p.yours).map((p) => p.who)).toEqual(["Ana"]);
    expect(promisesIn([thread[0]], mine, { mine: at + 60, theirs: at }).filter((p) => p.asked)).toEqual([]);
    const mineAsked = m(7, "me@x.com", "Me", "Can you send me the keys?");
    expect(promisesIn([mineAsked], mine)).toHaveLength(1);
    expect(promisesIn([mineAsked, m(8, "ana@x.com", "Ana", "They are on their way.")], mine)).toEqual([]);
  });

  it("gives a question the day the mail wants it by", () => {
    const [p] = promisesIn([m(9, "ana@x.com", "Ana Rossi", "They need our answer by Friday.\n\nAre you happy with the new notice period, or shall I push back?")], mine);
    expect(p).toMatchObject({ asked: true, who: "Ana" });
    expect(new Date(p.due! * 1000).getDate()).toBe(30);
  });

  it("words a task as something to do", () => {
    const task = (text: string, asked = true) => taskWords({ text, asked, who: "Priya" }, "Lease renewal");
    expect(task("Are you happy with the new notice period, or shall I push back?")).toBe("Answer Priya: the new notice period");
    expect(task("Can you confirm the EU totals by Thursday?")).toBe("Confirm the EU totals");
    expect(task("Could you please send the signed copy to Jonas?")).toBe("Send the signed copy to Jonas");
    expect(task("Možeš li poslati konačan broj u četvrtak?")).toBe("Poslati konačan broj");
    expect(task("Please send the numbers.")).toBe("Send the numbers");
    expect(task("Can you come?")).toBe("Answer Priya: Lease renewal");
    expect(task("Does Tuesday suit you?")).toBe("Answer Priya: Lease renewal");
    expect(task("I'll read it tonight.", false)).toBe("I'll read it tonight");
  });
});
