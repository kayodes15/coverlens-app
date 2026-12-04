import { describe, expect, it } from "vitest";
import { AgreementVersion, CivilDate, Pence, IncomingAiFact, parseAiFacts, Fact, Coverage, FieldRegistry, CoverageEvents, reviseFact } from "../src/models";
describe("domain validation", () => {
  it("accepts integer pence including zero", () => { expect(Pence.parse(0)).toBe(0); expect(Pence.parse(2350)).toBe(2350); });
  it.each([-1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1, "42"])("rejects invalid pence %s", (v: unknown) => expect(Pence.safeParse(v).success).toBe(false));
  it.each(["2028-02-29", "2000-02-29", "2027-12-31", "0001-01-01"])("accepts civil date %s", (v: string) => expect(CivilDate.safeParse(v).success).toBe(true));
  it.each(["2027-02-29", "1900-02-29", "2027-04-31", "2027-00-01", "0000-01-01", "2027-1-01", "2027-01-00"])("rejects invalid date %s", (v: string) => expect(CivilDate.safeParse(v).success).toBe(false));
  const version = { id: "v1", agreementId: "a1", status: "proposed", monthlyPence: 2100 };
  it("keeps a quote explicitly proposed", () => expect(AgreementVersion.parse(version).status).toBe("proposed"));
  it("rejects reversed dates", () => expect(AgreementVersion.safeParse({ ...version, startDate: "2028-01-01", endDate: "2027-01-01" }).success).toBe(false));
  it("preserves unknown coverage", () => expect(Coverage.parse("unknown")).toBe("unknown"));
  const ai = { id: "f1", versionId: "v1", field: "phone_theft", value: "excluded", origin: "ai", verification: "unconfirmed", evidence: [{ documentId: "d1", page: 1, quote: "Theft is excluded." }] };
  it("accepts unconfirmed AI evidence", () => expect(parseAiFacts(JSON.stringify([ai]), "v1")).toHaveLength(1));
  it("rejects AI confirmation and unknown properties", () => { expect(IncomingAiFact.safeParse({ ...ai, verification: "confirmed", reviewedBy: "a", reviewedOn: "2027-01-01" }).success).toBe(false); expect(IncomingAiFact.safeParse({ ...ai, extra: true }).success).toBe(false); });
  it("rejects missing evidence and page zero", () => { expect(IncomingAiFact.safeParse({ ...ai, evidence: [] }).success).toBe(false); expect(IncomingAiFact.safeParse({ ...ai, evidence: [{ documentId: "d1", page: 0, quote: "x" }] }).success).toBe(false); });
  it("rejects commentary around JSON", () => expect(() => parseAiFacts(JSON.stringify([ai]) + " explanation", "v1")).toThrow());
  it("requires review metadata for confirmed facts", () => expect(Fact.safeParse({ ...ai, verification: "confirmed" }).success).toBe(false));
});
describe("review regressions: models", () => {
  const ai = { id: "f1", versionId: "v1", field: "phone_theft", value: "excluded", origin: "ai", verification: "unconfirmed", evidence: [{ documentId: "d1", page: 1, quote: "Theft is excluded." }] };
  it("M4: duplicate fact ids in one extraction are rejected", () => expect(() => parseAiFacts(JSON.stringify([ai, { ...ai, value: "covered" }]), "v1")).toThrow("Duplicate"));
  it("M4: facts for another version are rejected", () => expect(() => parseAiFacts(JSON.stringify([ai]), "v2")).toThrow("outside"));
  it("M5: inconsistent monthly and annual amounts are rejected", () => expect(AgreementVersion.safeParse({ id: "v", agreementId: "a", status: "proposed", monthlyPence: 1000, annualPence: 5000 }).success).toBe(false));
  it("M5: amount needs a frequency", () => expect(AgreementVersion.safeParse({ id: "v", agreementId: "a", status: "proposed", amountPence: 1000 }).success).toBe(false));
  it("M1: a known field rejects a value of the wrong type", () => {
    expect(Fact.safeParse({ ...ai, value: "Covered", origin: "manual", verification: "confirmed", reviewedBy: "me", reviewedOn: "2027-01-01", evidence: [] }).success).toBe(false);
    expect(Fact.safeParse({ ...ai, field: "excess_pence", value: "250" }).success).toBe(false);
  });
  it("M1: coverage events have readable labels", () => { expect(CoverageEvents).toContain("boiler_breakdown"); expect(FieldRegistry.boiler_breakdown?.label).toBe("Boiler breaks down"); });
  it("M3: a correction is a new revision linked to the original", () => {
    const reviewed = Fact.parse({ ...ai, origin: "manual", evidence: [], verification: "rejected", reviewedBy: "me", reviewedOn: "2027-01-01" });
    expect(reviseFact(reviewed, "f2", "covered")).toMatchObject({ id: "f2", supersedesFactId: "f1", revision: 2, verification: "unconfirmed" });
    expect(() => reviseFact(reviewed, "f1", "covered")).toThrow();
  });
});
