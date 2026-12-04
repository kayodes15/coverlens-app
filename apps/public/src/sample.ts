// Clearly labelled, made up household used to try the app. Dates are relative to today.
import { Fact } from "@coverlens/core";
import { addDays, addMonths } from "@coverlens/core";
import { emptySnapshot, OWNER, type Snapshot } from "./model";

export function sampleSnapshot(today: string): Snapshot {
  const s = emptySnapshot();
  s.subjects.push({ id: "sam", label: "Sam (sample)" }, { id: "partner", label: "Partner (sample)" }, { id: "phone", label: "Sam's phone (sample)" });
  const agreement = (id: string, name: string, provider: string, category: Snapshot["agreements"][number]["category"]) => s.agreements.push({ id, name, provider, category });
  const version = (id: string, agreementId: string, start: string, end: string | undefined, amountPence: number, frequency: "monthly" | "annual", subject: string) =>
    s.versions.push({ id, agreementId, status: "accepted", startDate: start, ...(end ? { endDate: end } : {}), amountPence, frequency, subject });
  const fact = (versionId: string, field: string, value: string) => s.facts.push(Fact.parse({ id: "sf-" + versionId + "-" + field, versionId, field, value, origin: "manual", verification: "confirmed", reviewedBy: OWNER, reviewedOn: today, evidence: [] }));
  const ended = (n: number) => addDays(addMonths(today, n), -1);

  agreement("home", "Home insurance (sample)", "Example Mutual", "home"); version("home-v", "home", addMonths(today, -11), ended(1), 3150, "monthly", "household");
  s.details.push({ versionId: "home-v", noticePeriod: { unit: "days", count: 14, clear: false } });
  for (const [f, v] of [["boiler_breakdown", "conditional"], ["water_damage", "covered"], ["accidental_damage", "unknown"], ["theft", "covered"], ["fire", "covered"], ["phone_theft", "unknown"]] as const) fact("home-v", f, v);
  agreement("boiler", "Boiler cover (sample)", "Example Heat", "boiler"); version("boiler-v", "boiler", addMonths(today, -9), ended(3), 1650, "monthly", "household");
  s.details.push({ versionId: "boiler-v", noticePeriod: { unit: "months", count: 1, clear: false } });
  for (const [f, v] of [["boiler_breakdown", "covered"], ["central_heating", "covered"], ["plumbing_drains", "covered"], ["boiler_service", "excluded"]] as const) fact("boiler-v", f, v);
  agreement("bank", "Bank account perks (sample)", "Example Bank", "banking"); version("bank-v", "bank", addMonths(today, -30), undefined, 1500, "monthly", "household");
  for (const [f, v] of [["phone_theft", "covered"], ["travel_medical", "covered"], ["breakdown", "covered"]] as const) fact("bank-v", f, v);
  agreement("gadget", "Gadget insurance (sample)", "Example Gadget", "gadget"); version("gadget-v", "gadget", addMonths(today, -5), ended(7), 899, "monthly", "household");
  fact("gadget-v", "phone_theft", "covered"); fact("gadget-v", "phone_damage", "covered");
  agreement("life-sam", "Life cover, Sam (sample)", "Example Life", "life"); version("life-sam-v", "life-sam", addMonths(today, -40), undefined, 2400, "monthly", "sam");
  fact("life-sam-v", "death", "covered"); fact("life-sam-v", "critical_illness", "conditional");
  agreement("life-partner", "Life cover, partner (sample)", "Example Life", "life"); version("life-partner-v", "life-partner", addMonths(today, -40), undefined, 1900, "monthly", "partner");
  fact("life-partner-v", "death", "covered"); fact("life-sam-v", "income_protection", "excluded");
  agreement("broadband", "Broadband (sample)", "Example Fibre", "broadband"); version("broadband-v", "broadband", addMonths(today, -22), ended(2), 2900, "monthly", "household");
  s.details.push({ versionId: "broadband-v", noticePeriod: { unit: "days", count: 30, clear: false }, minimumTermMonths: 24 });
  s.records.push({ id: "rec-1", agreementId: "boiler", kind: "decision", date: addMonths(today, -9), text: "Declined a phone offer of boiler cover at £19 a month: our boiler plan already covers breakdown. (sample)" });
  return s;
}

// Sample items are recognised by the sample's own ids and its "(sample)" labels, so anything a
// person added (always with random ids) is never mistaken for it.
const SAMPLE = sampleSnapshot("2027-01-01");
const ids = <T extends { id: string }>(rows: readonly T[]) => new Set(rows.map(r => r.id));
const SAMPLE_AGREEMENTS = ids(SAMPLE.agreements), SAMPLE_EVENTS = ids(SAMPLE.events), SAMPLE_RECORDS = ids(SAMPLE.records), SAMPLE_SUBJECTS = ids(SAMPLE.subjects);
const isSampleAgreement = (a: { id: string; name: string }) => SAMPLE_AGREEMENTS.has(a.id) && a.name.endsWith("(sample)");
export function hasSample(s: Snapshot) { return s.agreements.some(isSampleAgreement); }
/** Removes the sample household and everything attached to it; keeps everything else. */
export function removeSample(s: Snapshot): Snapshot {
  const gone = new Set(s.agreements.filter(isSampleAgreement).map(a => a.id));
  const versions = s.versions.filter(v => !gone.has(v.agreementId)), vids = new Set(s.versions.filter(v => gone.has(v.agreementId)).map(v => v.id));
  const usedSubjects = new Set(versions.map(v => v.subject).filter(Boolean));
  return { ...s,
    agreements: s.agreements.filter(a => !gone.has(a.id)), versions,
    details: s.details.filter(d => !vids.has(d.versionId)), facts: s.facts.filter(f => !vids.has(f.versionId)),
    events: s.events.filter(e => !(e.agreementId ? gone.has(e.agreementId) : SAMPLE_EVENTS.has(e.id) && e.label.endsWith("(sample)"))),
    records: s.records.filter(r => !(SAMPLE_RECORDS.has(r.id) || (r.agreementId && gone.has(r.agreementId)))),
    documents: s.documents.filter(d => !gone.has(d.agreementId)),
    subjects: s.subjects.filter(x => !(SAMPLE_SUBJECTS.has(x.id) && x.label.endsWith("(sample)") && !usedSubjects.has(x.id))),
  };
}
