import { expect, it } from "vitest";
import { por5WeeklyHours } from "../shared/por5";

it.each([
  ["0.5", 1], ["1.0", 2], ["1.5", 3], ["2.0", 4],
] as const)("uses %s credits instead of stale manual hours", (credits, expected) => {
  expect(por5WeeklyHours(credits, 1)).toBe(expected);
});

it("preserves manual hours for a non-credit activity", () => {
  for (const value of [null, undefined, "", "0.0", "invalid"]) {
    expect(por5WeeklyHours(value, 3)).toBe(3);
    expect(por5WeeklyHours(value)).toBeNull();
  }
});
