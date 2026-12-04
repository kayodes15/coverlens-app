import { CivilDate } from "./models.js";

const DAY = 86400000;
function utcDate(value: string): Date {
  const [y, m, d] = CivilDate.parse(value).split("-").map(Number) as [number, number, number];
  const t = new Date(0); t.setUTCFullYear(y, m - 1, d); t.setUTCHours(0, 0, 0, 0); return t;
}
function format(t: Date): string {
  if (!Number.isFinite(t.getTime()) || t.getUTCFullYear() < 1 || t.getUTCFullYear() > 9999) throw new RangeError("Date outside supported range");
  return CivilDate.parse(t.toISOString().slice(0, 10));
}
export function addDays(date: string, days: number): string {
  if (!Number.isSafeInteger(days) || Math.abs(days) > 3652058) throw new RangeError("Invalid day offset");
  return format(new Date(utcDate(date).getTime() + days * DAY));
}
export function daysBetween(from: string, to: string): number {
  return (utcDate(to).getTime() - utcDate(from).getTime()) / DAY;
}
// Calendar month addition clamps to the last day of the destination month.
export function addMonths(date: string, months: number): string {
  if (!Number.isSafeInteger(months) || Math.abs(months) > 120000) throw new RangeError("Invalid month offset");
  const t = utcDate(date), day = t.getUTCDate();
  t.setUTCDate(1); t.setUTCMonth(t.getUTCMonth() + months);
  const end = new Date(t.getTime()); end.setUTCMonth(end.getUTCMonth() + 1, 0);
  t.setUTCDate(Math.min(day, end.getUTCDate())); return format(t);
}
// L8: each occurrence is computed from the anchor, so the 31st stays the 31st where it exists.
export function recurringDates(anchor: string, everyMonths: number, count: number): string[] {
  if (!Number.isSafeInteger(everyMonths) || everyMonths < 1 || everyMonths > 120) throw new RangeError("Invalid interval");
  if (!Number.isSafeInteger(count) || count < 0 || count > 1200) throw new RangeError("Invalid count");
  return Array.from({ length: count }, (_, k) => addMonths(anchor, k * everyMonths));
}

const londonParts = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", calendar: "gregory", numberingSystem: "latn", hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", era: "short",
});
function london(epochMs: number) {
  const parts = londonParts.formatToParts(epochMs), get = (type: string) => parts.find(p => p.type === type)?.value ?? "";
  if (get("era") !== "AD") throw new RangeError("Unsupported era");
  return { date: get("year").padStart(4, "0") + "-" + get("month") + "-" + get("day"), time: get("hour") + ":" + get("minute") };
}
export function londonDateAt(epochMs: number): string {
  if (!Number.isSafeInteger(epochMs) || !Number.isFinite(new Date(epochMs).getTime())) throw new RangeError("Invalid instant");
  return CivilDate.parse(london(epochMs).date);
}
// M7: the UTC instant for a wall clock time in London. UK offsets are 0 or +1 hour.
// Spring gap (01:00 to 01:59 does not exist): moved forward by the length of the gap.
// Autumn overlap (01:00 to 01:59 happens twice): the first occurrence (BST) is used.
export function londonLocalToInstant(date: string, time: string): { epochMs: number; adjustment: "none" | "gap_shifted" | "overlap_first" } {
  const day = CivilDate.parse(date);
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!match) throw new RangeError("Time must be HH:MM");
  const naive = utcDate(day).getTime() + (Number(match[1]) * 60 + Number(match[2])) * 60000;
  const hits = [naive - 3600000, naive].filter(t => { const l = london(t); return l.date === day && l.time === time; });
  if (hits.length === 2) return { epochMs: hits[0]!, adjustment: "overlap_first" };
  if (hits.length === 1) return { epochMs: hits[0]!, adjustment: "none" };
  return { epochMs: naive, adjustment: "gap_shifted" }; // e.g. 01:30 on spring day = 02:30 BST = 01:30 UTC
}

export type ReminderKind = "renewal" | "cancellation" | "warranty" | "service" | "review" | "claim";
export function reminderDates(deadline: string, leadDays: readonly number[]): string[] {
  CivilDate.parse(deadline);
  for (const n of leadDays) if (!Number.isSafeInteger(n) || n < 0 || n > 3650) throw new RangeError("Invalid reminder lead");
  return [...new Set(leadDays)].map(n => addDays(deadline, -n)).sort();
}
// Calendar days, not working days. Kept for callers that already hold a day count.
export function noticeDeadline(endDate: string, noticeDays: number): string {
  if (!Number.isSafeInteger(noticeDays) || noticeDays < 0 || noticeDays > 3650) throw new RangeError("Invalid notice period");
  return addDays(endDate, -noticeDays);
}
// M9: last day to give notice so that it takes effect on `effectiveDate` (for example the
// renewal date). "clear" periods exclude the day notice is given, so one day earlier.
// The contract's own wording decides which applies; the caller must say.
export function lastNoticeDay(effectiveDate: string, period: { unit: "days" | "months"; count: number; clear: boolean }): string {
  if (!Number.isSafeInteger(period.count) || period.count < 0 || period.count > (period.unit === "days" ? 3650 : 120)) throw new RangeError("Invalid notice period");
  const base = period.unit === "days" ? addDays(effectiveDate, -period.count) : addMonths(effectiveDate, -period.count);
  return period.clear ? addDays(base, -1) : base;
}
// Cooling off runs from the later of the contract date and the day the terms arrived.
// Returns the last day on which the right can be used.
export function coolingOffEnd(contractDate: string, termsReceived: string | undefined, days: number): string {
  if (!Number.isSafeInteger(days) || days < 1 || days > 365) throw new RangeError("Invalid cooling off period");
  const a = CivilDate.parse(contractDate), b = termsReceived === undefined ? a : CivilDate.parse(termsReceived);
  return addDays(a > b ? a : b, days);
}
export function reminderState(due: string, today: string): "overdue" | "today" | "upcoming" {
  const n = daysBetween(today, due); return n < 0 ? "overdue" : n === 0 ? "today" : "upcoming";
}
