import { describe, it, expect } from "vitest";
import { coverageCell, coverageMatrix, compareOffer, offerOverlap } from "../src/coverage";
import { AgreementVersion, Fact } from "../src/models";
const v = AgreementVersion.parse({ id: "v1", agreementId: "a1", status: "accepted", startDate: "2027-01-01" });
const v2 = AgreementVersion.parse({ ...v, id: "v2", agreementId: "a2" });
const offer = AgreementVersion.parse({ id: "v3", agreementId: "a3", status: "proposed" });
function fact(id: string, versionId: string, value: string, confirmed = true, field = "phone_theft") {
  return Fact.parse({ id, versionId, field, value, origin: "manual", verification: confirmed ? "confirmed" : "unconfirmed", evidence: [], ...(confirmed ? { reviewedBy: "owner", reviewedOn: "2027-01-01" } : {}) });
}
const row = (r: ReturnType<typeof coverageMatrix>[number] | undefined) => r!;
describe("coverage and offer comparison", () => {
  it("does not turn missing data into exclusion", () => expect(coverageCell("v1", "phone_theft", [])).toMatchObject({ state: "unknown", reason: "missing" }));
  it("does not display unconfirmed facts as coverage", () => expect(coverageCell("v1", "phone_theft", [fact("f1", "v1", "covered", false)])).toMatchObject({ state: "unknown", reason: "unconfirmed" }));
  it("preserves conditional coverage", () => expect(coverageCell("v1", "phone_theft", [fact("f1", "v1", "conditional")]).state).toBe("conditional"));
  it("does not resolve conflicting confirmed facts arbitrarily", () => expect(coverageCell("v1", "phone_theft", [fact("f1", "v1", "covered"), fact("f2", "v1", "excluded")])).toMatchObject({ state: "unknown", reason: "conflict" }));
  it("detects possible overlap across distinct agreements", () => expect(coverageMatrix([v, v2], ["a1", "a2"], ["phone_theft"], [fact("f1", "v1", "covered"), fact("f2", "v2", "conditional")], "2027-06-01")[0]).toMatchObject({ status: "possible_overlap", potentialOverlap: true, potentialGap: false, subjectUnclear: true }));
  it("distinguishes explicit exclusion from unknown", () => {
    expect(coverageMatrix([v], ["a1"], ["phone_theft"], [], "2027-06-01")[0]).toMatchObject({ status: "unverified", potentialGap: false, allExplicitlyExcluded: false });
    expect(coverageMatrix([v], ["a1"], ["phone_theft"], [fact("f1", "v1", "excluded")], "2027-06-01")[0]).toMatchObject({ status: "confirmed_gap", potentialGap: true, allExplicitlyExcluded: true });
  });
  it("does not count proposed coverage as active", () => expect(coverageMatrix([offer], ["a3"], ["phone_theft"], [fact("f1", "v3", "covered")], "2027-06-01")[0]).toMatchObject({ status: "unverified" }));
  it("rejects duplicate matrix inputs", () => expect(() => coverageMatrix([v], ["a1", "a1"], ["phone_theft"], [], "2027-06-01")).toThrow());
  it("compares coverage without inventing financial costs", () => expect(compareOffer(v, offer, ["phone_theft"], [fact("f1", "v1", "covered"), fact("f2", "v3", "excluded")])).toMatchObject({ coverage: [{ change: "changed" }], cost: null }));
  it("preserves uncertainty in comparisons", () => expect(compareOffer(v, offer, ["phone_theft"], [fact("f1", "v1", "covered")]).coverage[0]?.change).toBe("unknown"));
  it("rejects comparing an accepted agreement as a proposal", () => expect(() => compareOffer(v, v2, [], [])).toThrow());
  it("rejects comparing against a version not in force on the date", () => expect(() => compareOffer(v, offer, [], [], undefined, "2026-06-01")).toThrow());
  it("compares explicit financial scenarios", () => expect(compareOffer(v, offer, [], [], { current: { monthlyPence: 3000, upfrontPence: 0, exitPence: 0, changes: [] }, proposed: { monthlyPence: 2500, upfrontPence: 1000, exitPence: 0, changes: [] }, horizonMonths: 12 }).cost?.savingsPence).toBe(5000));
});
describe("review regressions: coverage", () => {
  const life = (id: string, agreementId: string, subject: string) => AgreementVersion.parse({ id, agreementId, status: "accepted", startDate: "2027-01-01", subject });
  it("H5: two people's life policies are not duplicates", () => {
    const r = row(coverageMatrix([life("l1", "a1", "sam"), life("l2", "a2", "partner")], ["a1", "a2"], ["death"], [fact("f1", "l1", "covered", true, "death"), fact("f2", "l2", "covered", true, "death")], "2027-06-01")[0]);
    expect(r.status).toBe("covered"); expect(r.potentialOverlap).toBe(false);
  });
  it("H5: same person covered twice is a possible overlap", () => {
    const r = row(coverageMatrix([life("l1", "a1", "sam"), life("l2", "a2", "sam")], ["a1", "a2"], ["death"], [fact("f1", "l1", "covered", true, "death"), fact("f2", "l2", "covered", true, "death")], "2027-06-01")[0]);
    expect(r).toMatchObject({ status: "possible_overlap", overlapSubjects: ["sam"], subjectUnclear: false });
  });
  it("H6: one excluded and one unknown is unverified, not a gap", () => expect(coverageMatrix([v, v2], ["a1", "a2"], ["phone_theft"], [fact("f1", "v1", "excluded")], "2027-06-01")[0]).toMatchObject({ status: "unverified", potentialGap: false }));
  it("H6: no agreements at all is a confirmed gap", () => expect(coverageMatrix([], [], ["job_loss"], [], "2027-06-01")[0]?.status).toBe("confirmed_gap"));
  it("H7: 30 x 30 matrix over 3,000 facts stays fast", () => {
    const vs = Array.from({ length: 30 }, (_, i) => AgreementVersion.parse({ id: "v" + i, agreementId: "a" + i, status: "accepted", startDate: "2027-01-01" }));
    const fields = ["boiler_breakdown", "boiler_service", "central_heating", "plumbing_drains", "home_emergency", "accidental_damage", "fire", "flood", "storm_damage", "water_damage", "theft", "personal_possessions", "phone_theft", "phone_damage", "travel_medical", "trip_cancellation", "lost_baggage", "breakdown", "legal_expenses", "liability", "death", "critical_illness", "income_protection", "job_loss", "death_in_service", "dental", "optical", "hospital_cash", "manufacturer_defect", "pet_vet_fees"];
    const fs = Array.from({ length: 3000 }, (_, i) => fact("f" + i, "v" + (i % 30), "covered", true, fields[Math.floor(i / 30) % 30]!));
    const t = Date.now(); coverageMatrix(vs, vs.map(x => x.agreementId), fields, fs, "2027-06-01");
    expect(Date.now() - t).toBeLessThan(500);
  });
  it("uses the version in force on the date, including history", () => {
    const old = AgreementVersion.parse({ id: "o1", agreementId: "a1", status: "superseded", startDate: "2026-01-01", endDate: "2026-12-31" });
    expect(coverageMatrix([old], ["a1"], ["phone_theft"], [fact("f1", "o1", "covered")], "2026-06-01")[0]?.status).toBe("covered");
  });
  it("L3: offer overlap lists in force agreements already protecting the same subject", () => {
    const home = AgreementVersion.parse({ id: "h1", agreementId: "home", status: "accepted", startDate: "2027-01-01", subject: "household" });
    const boiler = AgreementVersion.parse({ id: "b1", agreementId: "boiler", status: "proposed", subject: "household" });
    const facts = [fact("f1", "h1", "conditional", true, "boiler_breakdown"), fact("f2", "b1", "covered", true, "boiler_breakdown"), fact("f3", "b1", "covered", true, "boiler_service"), fact("f4", "h1", "excluded", true, "boiler_service")];
    const r = offerOverlap(boiler, [home], ["boiler_breakdown", "boiler_service"], facts, "2027-06-01");
    expect(r[0]).toMatchObject({ field: "boiler_breakdown", adds: false, matches: [{ agreementId: "home" }] });
    expect(r[1]).toMatchObject({ field: "boiler_service", adds: true, matches: [] });
  });
  it("L3: explicit unknowns block adds; unmarked agreements are counted", () => {
    const home = AgreementVersion.parse({ id: "h1", agreementId: "home", status: "accepted", startDate: "2027-01-01", subject: "household" });
    const boiler = AgreementVersion.parse({ id: "b1", agreementId: "boiler", status: "proposed", subject: "household" });
    expect(offerOverlap(boiler, [home], ["boiler_service"], [fact("f1", "b1", "covered", true, "boiler_service"), fact("f2", "h1", "unknown", true, "boiler_service")], "2027-06-01")[0]).toMatchObject({ adds: false, unverified: true });
    expect(offerOverlap(boiler, [home], ["boiler_service"], [fact("f1", "b1", "covered", true, "boiler_service")], "2027-06-01")[0]).toMatchObject({ adds: true, unverified: false, unmarked: 1 });
  });
  it("rejects duplicate fact ids", () => expect(() => coverageCell("v1", "phone_theft", [fact("f1", "v1", "covered"), fact("f1", "v1", "excluded")])).toThrow());
});
