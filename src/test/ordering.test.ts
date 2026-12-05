import { describe, expect, it } from "vitest";
import { compareOptionNames, sortAccountsWithDefault, sortWithOtherLast } from "@/lib/utils";

describe("option ordering", () => {
  it("sorts categories alphabetically with Other last", () => {
    const out = sortWithOtherLast([
      { id: "o", name: "Other" },
      { id: "t", name: "Transport" },
      { id: "f", name: "Food" },
    ]);
    expect(out.map((c) => c.name)).toEqual(["Food", "Transport", "Other"]);
  });

  it("keeps Other last regardless of case", () => {
    const out = sortWithOtherLast([{ name: "other" }, { name: "Aaa" }]);
    expect(out.map((c) => c.name)).toEqual(["Aaa", "other"]);
  });

  it("does not mutate the input list", () => {
    const input = [{ name: "Other" }, { name: "B" }];
    sortWithOtherLast(input);
    expect(input.map((c) => c.name)).toEqual(["Other", "B"]);
  });

  it("puts the default account first and the rest alphabetically", () => {
    const out = sortAccountsWithDefault(
      [
        { id: "a", name: "Bank" },
        { id: "b", name: "Cash" },
        { id: "c", name: "Amazon Pay" },
      ],
      "b",
      (a) => a.id,
    );
    expect(out.map((a) => a.name)).toEqual(["Cash", "Amazon Pay", "Bank"]);
  });

  it("falls back to alphabetical without a default", () => {
    const out = sortAccountsWithDefault(
      [
        { id: "a", name: "Zeta" },
        { id: "b", name: "Alpha" },
      ],
      null,
      (a) => a.id,
    );
    expect(out.map((a) => a.name)).toEqual(["Alpha", "Zeta"]);
  });

  it("compares names case-insensitively", () => {
    expect(compareOptionNames("apple", "Banana")).toBeLessThan(0);
  });
});
