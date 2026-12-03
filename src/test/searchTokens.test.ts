import { describe, expect, it } from "vitest";
import { dropSearchChip, isFilterToken, setSearchWords, splitSearch, toggleSearchFilter } from "../searchTokens";

describe("searchTokens", () => {
  it("recognises only known complete filters", () => {
    expect(isFilterToken("from:ada")).toBe(true);
    expect(isFilterToken("-in:archive")).toBe(true);
    expect(isFilterToken('subject:"weekly sync"')).toBe(true);
    expect(isFilterToken('subject:"weekly')).toBe(false);
    expect(isFilterToken("subject:\"\"")).toBe(false);
    expect(isFilterToken("http://example.com")).toBe(false);
    expect(isFilterToken("re:budget")).toBe(false);
  });

  it("keeps quoted filter values with spaces together as one chip", () => {
    expect(splitSearch('subject:"weekly sync"')).toEqual({ chips: [], words: 'subject:"weekly sync"' });
    expect(splitSearch('subject:"weekly ')).toEqual({ chips: [], words: 'subject:"weekly ' });
    expect(splitSearch('subject:"weekly sync" ')).toEqual({ chips: ['subject:"weekly sync"'], words: "" });
    expect(splitSearch('subject:"weekly sync" budget')).toEqual({
      chips: ['subject:"weekly sync"'],
      words: "budget",
    });
  });

  it("preserves chips when backspacing the last typed word", () => {
    const withChip = toggleSearchFilter("", "is:unread");
    expect(withChip).toBe("is:unread ");
    const typed = setSearchWords(withChip, "inv");
    expect(typed).toBe("is:unread inv");
    const cleared = setSearchWords(typed, "");
    expect(cleared).toBe("is:unread ");
    expect(splitSearch(cleared)).toEqual({ chips: ["is:unread"], words: "" });
    expect(dropSearchChip(cleared, "is:unread")).toBe("");
  });

  it("preserves mid-string spaces in typed words", () => {
    expect(splitSearch("hello   world")).toEqual({ chips: [], words: "hello   world" });
    expect(splitSearch("is:unread hello   world")).toEqual({ chips: ["is:unread"], words: "hello   world" });
  });

  it("extracts a filter completed after free-text words", () => {
    expect(splitSearch("invoice from:ada ")).toEqual({ chips: ["from:ada"], words: "invoice " });
  });
});
