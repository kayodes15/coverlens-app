import { describe, it, expect } from "vitest";
import { addDays, addMonths, daysBetween, londonDateAt, londonLocalToInstant, reminderDates, noticeDeadline, lastNoticeDay, coolingOffEnd, recurringDates, reminderState } from "../src/dates";
describe("civil dates and reminders", () => {
  it("handles leap days", () => { expect(addDays("2028-02-28", 1)).toBe("2028-02-29"); expect(addDays("2027-02-28", 1)).toBe("2027-03-01"); });
  it("handles years below 100 without Date constructor offset", () => expect(addDays("0099-12-31", 1)).toBe("0100-01-01"));
  it("handles year boundaries", () => expect(addDays("2027-01-01", -1)).toBe("2026-12-31"));
  it("rejects invalid dates, offsets and overflow", () => { expect(() => addDays("2027-02-29", 1)).toThrow(); expect(() => addDays("2027-01-01", 0.5)).toThrow(); expect(() => addDays("9999-12-31", 1)).toThrow(); });
  it("clamps calendar months", () => { expect(addMonths("2028-01-31", 1)).toBe("2028-02-29"); expect(addMonths("2027-03-31", -1)).toBe("2027-02-28"); expect(addMonths("2027-01-31", 2)).toBe("2027-03-31"); });
  it("counts civil days across UK DST changes", () => { expect(daysBetween("2027-03-27", "2027-03-29")).toBe(2); expect(daysBetween("2027-10-30", "2027-11-01")).toBe(2); });
  it("uses London date near midnight in summer", () => expect(londonDateAt(Date.parse("2027-07-01T23:30:00Z"))).toBe("2027-07-02"));
  it("uses London date near midnight in winter", () => expect(londonDateAt(Date.parse("2027-01-01T23:30:00Z"))).toBe("2027-01-01"));
  it("handles spring and autumn transition instants", () => { for (const t of ["2027-03-28T00:59:59Z", "2027-03-28T01:00:00Z", "2027-10-31T00:59:59Z", "2027-10-31T01:00:00Z"]) expect(londonDateAt(Date.parse(t))).toBe(t.slice(0, 10)); });
  it("sorts and deduplicates lead dates", () => expect(reminderDates("2028-01-01", [0, 30, 7, 30])).toEqual(["2027-12-02", "2027-12-25", "2028-01-01"]));
  it("computes explicit calendar-day notice", () => expect(noticeDeadline("2029-03-31", 30)).toBe("2029-03-01"));
  it("rejects negative or fractional notice", () => { expect(() => noticeDeadline("2027-01-01", -1)).toThrow(); expect(() => reminderDates("2027-01-01", [1.5])).toThrow(); });
  it("classifies due dates without reading the clock", () => { expect(reminderState("2027-01-01", "2027-01-02")).toBe("overdue"); expect(reminderState("2027-01-01", "2027-01-01")).toBe("today"); expect(reminderState("2027-01-02", "2027-01-01")).toBe("upcoming"); });
});
describe("review regressions: scheduled instants and notice (M7, M9, L8)", () => {
  const iso = (r: { epochMs: number }) => new Date(r.epochMs).toISOString();
  it("09:00 London is 09:00 UTC in winter and 08:00 UTC in summer", () => {
    expect(iso(londonLocalToInstant("2027-01-14", "09:00"))).toBe("2027-01-14T09:00:00.000Z");
    expect(iso(londonLocalToInstant("2027-07-14", "09:00"))).toBe("2027-07-14T08:00:00.000Z");
  });
  it("either side of the spring change", () => {
    expect(londonLocalToInstant("2027-03-28", "00:30")).toMatchObject({ adjustment: "none" });
    expect(iso(londonLocalToInstant("2027-03-28", "00:30"))).toBe("2027-03-28T00:30:00.000Z");
    expect(iso(londonLocalToInstant("2027-03-28", "09:00"))).toBe("2027-03-28T08:00:00.000Z");
  });
  it("a time in the spring gap moves forward an hour", () => {
    const r = londonLocalToInstant("2027-03-28", "01:30");
    expect(r.adjustment).toBe("gap_shifted"); expect(iso(r)).toBe("2027-03-28T01:30:00.000Z");
  });
  it("a time in the autumn overlap uses the first occurrence", () => {
    const r = londonLocalToInstant("2027-10-31", "01:30");
    expect(r.adjustment).toBe("overlap_first"); expect(iso(r)).toBe("2027-10-31T00:30:00.000Z");
    expect(iso(londonLocalToInstant("2027-10-31", "09:00"))).toBe("2027-10-31T09:00:00.000Z");
  });
  it("rejects malformed times", () => { expect(() => londonLocalToInstant("2027-01-01", "9:00")).toThrow(); expect(() => londonLocalToInstant("2027-01-01", "24:00")).toThrow(); });
  it("notice in months clamps at month ends; clear days add one", () => {
    expect(lastNoticeDay("2027-03-31", { unit: "months", count: 1, clear: false })).toBe("2027-02-28");
    expect(lastNoticeDay("2027-01-14", { unit: "days", count: 30, clear: false })).toBe("2026-12-15");
    expect(lastNoticeDay("2027-01-14", { unit: "days", count: 30, clear: true })).toBe("2026-12-14");
  });
  it("cooling off counts from the later of contract and terms", () => { expect(coolingOffEnd("2027-01-10", "2027-01-12", 14)).toBe("2027-01-26"); expect(coolingOffEnd("2027-01-10", undefined, 30)).toBe("2027-02-09"); });
  it("recurring dates stay anchored", () => expect(recurringDates("2027-01-31", 1, 4)).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]));
  it("29 February renews on 28 February, then 29 again in a leap year", () => expect(recurringDates("2028-02-29", 12, 5)).toEqual(["2028-02-29", "2029-02-28", "2030-02-28", "2031-02-28", "2032-02-29"]));
});
