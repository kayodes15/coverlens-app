import { AgreementVersion, CivilDate, Id, type AgreementVersion as Version } from "./models.js";
import { addDays } from "./dates.js";

type Status = Version["status"];
const transitions: Record<Status, readonly Status[]> = {
  proposed: ["accepted", "cancelled"], accepted: ["superseded", "cancelled", "expired"],
  superseded: [], cancelled: [], expired: [], unknown: ["proposed", "accepted", "cancelled", "expired"],
};

// Status is the record's state; whether a version applied on a day is decided by its
// effective period (H2), so history survives renewal, expiry and cancellation.
export function transitionVersion(input: Version, target: Status, effectiveDate?: string): Version {
  const v = AgreementVersion.parse(input);
  if (!transitions[v.status].includes(target)) throw new Error("Invalid lifecycle transition");
  if (v.status === "accepted" && target === "superseded") throw new Error("Use supersede to preserve the amendment boundary");
  if (v.status === "accepted" && target === "expired" && !v.endDate) throw new Error("Expiry requires an end date");
  if (v.status === "accepted" && target === "cancelled") {
    if (!effectiveDate) throw new Error("Cancellation effective date required");
    const day = CivilDate.parse(effectiveDate);
    if (v.endDate && day > addDays(v.endDate, 1)) throw new Error("Cancellation after the period ended");
    if (day <= v.startDate!) {
      // Cancelled from the start (for example within a cooling off period): never in force.
      const { startDate: _s, endDate: _e, ...rest } = v;
      return AgreementVersion.parse({ ...rest, status: "cancelled", cancelledOn: day });
    }
    return AgreementVersion.parse({ ...v, status: "cancelled", endDate: addDays(day, -1), cancelledOn: day });
  }
  if (target === "cancelled") {
    // A declined proposal (or an unknown record) was never in force.
    const { startDate: _s, endDate: _e, ...rest } = v;
    return AgreementVersion.parse({ ...rest, status: "cancelled" });
  }
  return AgreementVersion.parse({ ...v, status: target });
}

export function inEffect(v: Version, date: string): boolean {
  const historical = v.status === "superseded" || v.status === "expired" || (v.status === "cancelled" && !!v.cancelledOn);
  return (v.status === "accepted" || (historical && !!v.endDate)) && !!v.startDate && v.startDate <= date && (!v.endDate || date <= v.endDate);
}

export function versionsOnDate(versions: readonly Version[], agreementId: string, date: string): Version[] {
  const id = Id.parse(agreementId), day = CivilDate.parse(date);
  return versions.map(v => AgreementVersion.parse(v)).filter(v => v.agreementId === id && inEffect(v, day));
}

// No date or commencement clause alone establishes acceptance. Overlapping
// effective versions stay ambiguous rather than one being chosen arbitrarily.
export function resolveCurrentVersion(versions: readonly Version[], agreementId: string, date: string) {
  const matches = versionsOnDate(versions, agreementId, date);
  if (matches.length === 1 && matches[0]) return { state: "current" as const, version: matches[0] };
  return { state: matches.length > 1 ? "ambiguous" as const : "unknown" as const };
}

// H3: reject overlapping effective periods for one agreement when they are written.
export function validateVersionTimeline(input: readonly Version[]): Version[] {
  const versions = input.map(v => AgreementVersion.parse(v)), seen = new Set<string>(), groups = new Map<string, Version[]>();
  for (const v of versions) {
    if (seen.has(v.id)) throw new Error("Duplicate version ID");
    seen.add(v.id);
    if (v.startDate && inEffect(v, v.startDate)) {
      const group = groups.get(v.agreementId) ?? [];
      group.push(v); groups.set(v.agreementId, group);
    }
  }
  for (const group of groups.values()) {
    group.sort((a, b) => a.startDate!.localeCompare(b.startDate!));
    for (let i = 1; i < group.length; i++) {
      const previous = group[i - 1]!, next = group[i]!;
      if (!previous.endDate || previous.endDate >= next.startDate!) throw new Error("Overlapping effective versions");
    }
  }
  return versions;
}

// Renewal or mid term amendment: the old version ends the day before the new one starts.
export function supersede(old: Version, next: Version, effectiveDate: string): [Version, Version] {
  const a = AgreementVersion.parse(old), b = AgreementVersion.parse(next), day = CivilDate.parse(effectiveDate);
  if (a.status !== "accepted" || !["proposed", "accepted"].includes(b.status) || a.agreementId !== b.agreementId || a.id === b.id || !a.startDate || day <= a.startDate || (a.endDate && day > addDays(a.endDate, 1)))
    throw new Error("Invalid supersession");
  const previous = AgreementVersion.parse({ ...a, status: "superseded", endDate: addDays(day, -1) });
  const replacement = AgreementVersion.parse({ ...b, status: "accepted", startDate: day, supersedesVersionId: a.id });
  validateVersionTimeline([previous, replacement]);
  return [previous, replacement];
}
