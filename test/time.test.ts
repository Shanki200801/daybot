import { describe, expect, it } from "vitest";
import { addDays, daysBetween, localDayRange, localParts } from "../src/core/time";

describe("time", () => {
  it("23:50 IST stays on the 5th", () => {
    const p = localParts(new Date("2026-12-05T18:20:00Z"), "Asia/Kolkata");
    expect(p).toMatchObject({ date: "2026-12-05", time: "23:50" });
  });
  it("00:10 IST is the 6th", () => {
    expect(localParts(new Date("2026-12-05T18:40:00Z"), "Asia/Kolkata").date).toBe("2026-12-06");
  });
  it("weekday is 0=Sunday", () => {
    expect(localParts(new Date("2026-12-06T00:15:00Z"), "Asia/Kolkata").weekday).toBe(0);
  });
  it("IST day range", () => {
    const r = localDayRange("2026-12-05", "Asia/Kolkata");
    expect(r.start.toISOString()).toBe("2026-12-04T18:30:00.000Z");
    expect(r.end.toISOString()).toBe("2026-12-05T18:30:00.000Z");
  });
  it("DST day in New York is 23 hours", () => {
    const r = localDayRange("2026-03-08", "America/New_York");
    expect(r.end.getTime() - r.start.getTime()).toBe(23 * 3600e3);
    expect(r.start.toISOString()).toBe("2026-03-08T05:00:00.000Z");
  });
  it("date arithmetic", () => {
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(daysBetween("2026-12-02", "2026-12-06")).toBe(4);
  });
});
