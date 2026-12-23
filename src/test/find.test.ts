import { describe, expect, it } from "vitest";
import { findIn, findSays, matchesOf, plainLetters } from "../find";

describe("findIn", () => {
  it("finds a word anywhere, any case, inside other words too", () => {
    expect(findIn("The deck. Two DECKS, one deckchair.", "deck")).toEqual([[4, 8], [14, 18], [25, 29]]);
  });
  it("finds letters with and without their accents", () => {
    expect(findIn("Čekam račun, čekaj me. Đorđe", "cekam")).toEqual([[0, 5]]);
    expect(findIn("Čekam račun", "račun")).toEqual([[6, 11]]);
    expect(findIn("Đorđe", "djordje")).toEqual([]);
    expect(findIn("Đorđe", "dorde")).toEqual([[0, 5]]);
  });
  it("takes any run of spaces, line breaks too, for the one typed", () => {
    expect(findIn("page\n  four", "page four")).toEqual([[0, 11]]);
  });
  it("takes what is typed literally", () => {
    expect(findIn("c++ (new)", "(new)")).toEqual([[4, 9]]);
    expect(findIn("anything", "  ")).toEqual([]);
  });
});

describe("plainLetters", () => {
  it("keeps every letter in its place", () => {
    const s = "ŠĐČĆŽ İstanbul 🙂 ß ﬁ";
    expect(plainLetters(s)).toHaveLength(s.length);
  });
});

describe("findSays", () => {
  const m = matchesOf([1, 0, 1, 3]);
  it("says which of how many, and in how many messages", () => {
    expect(m[1]).toEqual({ message: 2, nth: 0 });
    expect(findSays(1, m, "deck")).toBe("2 of 5, in 3 messages");
    expect(findSays(0, matchesOf([2]), "deck")).toBe("1 of 2");
    expect(findSays(-1, [], "deck")).toBe("No matches");
    expect(findSays(-1, [], " ")).toBe("");
  });
});
