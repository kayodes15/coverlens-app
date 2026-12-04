// .ics export: all day events (contractual dates are calendar days, so no time zone shifts),
// each with alarms at 09:00 a set number of days before. Calendars then do the reminding.
import { CivilDate, addDays } from "@coverlens/core";

export function escapeIcs(s: string) { return s.replace(/\\/g, "\\\\").replace(/\r\n|\r|\n/g, "\\n").replace(/;/g, "\\;").replace(/,/g, "\\,"); }
function fold(line: string) {
  const enc = new TextEncoder(); let out = "", current = "";
  for (const ch of line) { if (enc.encode(current + ch).length > 75) { out += current + "\r\n"; current = " "; } current += ch; }
  return out + current;
}
export function calendarFile(events: readonly { id: string; date: string; label: string; detail?: string }[], stamp: Date, leadDays: readonly number[] = []): string {
  const dtstamp = stamp.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//CoverLens//Public//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"];
  const leads = [...new Set(leadDays)].filter(n => Number.isSafeInteger(n) && n >= 0 && n <= 365).sort((a, b) => b - a);
  for (const e of events) {
    const day = CivilDate.parse(e.date);
    lines.push("BEGIN:VEVENT", "UID:" + escapeIcs(e.id) + "@coverlens.local", "DTSTAMP:" + dtstamp,
      "DTSTART;VALUE=DATE:" + day.replace(/-/g, ""), "DTEND;VALUE=DATE:" + addDays(day, 1).replace(/-/g, ""),
      "SUMMARY:" + escapeIcs(e.label), ...(e.detail ? ["DESCRIPTION:" + escapeIcs(e.detail)] : []), "TRANSP:TRANSPARENT");
    for (const n of leads) lines.push("BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:" + escapeIcs(e.label), `TRIGGER;RELATED=START:${n === 0 ? "PT9H" : `-P${n - 1}DT15H`}`, "END:VALARM");
    lines.push("END:VEVENT");
  }
  return [...lines, "END:VCALENDAR"].map(fold).join("\r\n") + "\r\n";
}
