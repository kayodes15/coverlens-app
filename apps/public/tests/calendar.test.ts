import { describe, it, expect } from "vitest";
import { calendarFile, escapeIcs } from "../src/calendar";
describe("calendar export", () => {
  const ics = calendarFile([{ id: "a", date: "2027-01-14", label: "Home insurance renews; check, compare", detail: "Line one\nLine two" }], new Date("2026-12-03T20:00:00Z"), [30, 7, 1, 0, 7]);
  it("writes all day events with exclusive end dates", () => { expect(ics).toContain("DTSTART;VALUE=DATE:20270114"); expect(ics).toContain("DTEND;VALUE=DATE:20270115"); });
  it("escapes text and uses CRLF", () => { expect(ics).toContain(String.raw`SUMMARY:Home insurance renews\; check\, compare`); expect(ics).toContain("DESCRIPTION:Line one\\nLine two"); expect(ics.split("\r\n").length).toBeGreaterThan(10); expect(/[^\r]\n/.test(ics)).toBe(false); });
  it("adds one alarm per distinct lead at 09:00", () => { expect(ics.match(/BEGIN:VALARM/g)?.length).toBe(4); expect(ics).toContain("TRIGGER;RELATED=START:-P29DT15H"); expect(ics).toContain("TRIGGER;RELATED=START:PT9H"); });
  it("folds long lines at 75 octets", () => { const long = calendarFile([{ id: "b", date: "2027-01-14", label: "x".repeat(200) }], new Date(0)); expect(long.split("\r\n").every(l => new TextEncoder().encode(l).length <= 75)).toBe(true); });
  it("rejects invalid dates", () => expect(() => calendarFile([{ id: "c", date: "2027-02-30", label: "x" }], new Date(0))).toThrow());
  it("escapes backslashes", () => expect(escapeIcs("a\\b")).toBe("a\\\\b"));
});
