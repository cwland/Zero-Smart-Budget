import { describe, expect, it } from "vitest";
import { msUntilNextHour } from "../src/lib/notifications.js";

// The hourly notification check runs just after the top of each hour, so "6am" emails go at ~6:00
describe("msUntilNextHour", () => {
  it("from 5:40 it waits until 6:00:30", () => {
    expect(msUntilNextHour(new Date(2026, 11, 12, 5, 40, 0))).toBe((20 * 60 + 30) * 1000);
  });
  it("right on the hour, it waits for the next one", () => {
    expect(msUntilNextHour(new Date(2026, 11, 12, 6, 0, 0))).toBe((60 * 60 + 30) * 1000);
  });
  it("in the 30 seconds after the hour, it still waits for the next hour", () => {
    expect(msUntilNextHour(new Date(2026, 11, 12, 6, 0, 10))).toBe((60 * 60 + 20) * 1000);
  });
});
