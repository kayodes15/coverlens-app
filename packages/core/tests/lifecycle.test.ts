import { describe, it, expect } from "vitest";
import { transitionVersion, resolveCurrentVersion, supersede, validateVersionTimeline } from "../src/lifecycle";
import { AgreementVersion } from "../src/models";
const quote = AgreementVersion.parse({ id: "v1", agreementId: "a1", status: "proposed", startDate: "2027-01-01", endDate: "2027-12-31" });
const accepted = transitionVersion(quote, "accepted");
describe("lifecycle", () => {
  it("does not infer acceptance from dates", () => expect(resolveCurrentVersion([quote], "a1", "2027-06-01").state).toBe("unknown"));
  it("requires explicit transition", () => { expect(accepted.status).toBe("accepted"); expect(quote.status).toBe("proposed"); });
  it("rejects invalid transitions", () => expect(() => transitionVersion(quote, "expired")).toThrow());
  it("includes boundaries", () => { expect(resolveCurrentVersion([accepted], "a1", "2027-01-01").state).toBe("current"); expect(resolveCurrentVersion([accepted], "a1", "2027-12-31").state).toBe("current"); });
  it("excludes dates after the end", () => expect(resolveCurrentVersion([accepted], "a1", "2028-01-01").state).toBe("unknown"));
  it("does not select overlapping versions", () => expect(resolveCurrentVersion([accepted, { ...accepted, id: "v2" }], "a1", "2027-06-01").state).toBe("ambiguous"));
  it("a cancelled agreement is not current after cancellation", () => expect(resolveCurrentVersion([transitionVersion(accepted, "cancelled", "2027-03-01")], "a1", "2027-06-01").state).toBe("unknown"));
  it("cancellation needs an effective date", () => expect(() => transitionVersion(accepted, "cancelled")).toThrow());
  it("a declined quote is never in force", () => { const d = transitionVersion(quote, "cancelled"); expect(d.startDate).toBeUndefined(); expect(resolveCurrentVersion([d], "a1", "2027-06-01").state).toBe("unknown"); });
  it("accepted versions need a start date (L1)", () => expect(AgreementVersion.safeParse({ id: "v", agreementId: "a", status: "accepted" }).success).toBe(false));
  it("cancellation from the start leaves no period in force", () => { const c = transitionVersion(accepted, "cancelled", "2027-01-01"); expect(c).toMatchObject({ status: "cancelled", cancelledOn: "2027-01-01" }); expect(resolveCurrentVersion([c], "a1", "2027-01-01").state).toBe("unknown"); });
});
describe("review regressions: history and amendments", () => {
  const v1 = AgreementVersion.parse({ id: "v1", agreementId: "a1", status: "accepted", startDate: "2026-01-14", endDate: "2027-01-13" });
  it("H2: an expired version still answers for dates inside its period", () => expect(resolveCurrentVersion([transitionVersion(v1, "expired")], "a1", "2026-06-01").state).toBe("current"));
  it("H2: a cancelled version answers until the day before cancellation", () => {
    const c = transitionVersion(v1, "cancelled", "2026-07-01");
    expect(c.endDate).toBe("2026-06-30");
    expect(resolveCurrentVersion([c], "a1", "2026-06-30").state).toBe("current");
    expect(resolveCurrentVersion([c], "a1", "2026-07-01").state).toBe("unknown");
  });
  it("H2/H3: renewal keeps the old period and starts the new one", () => {
    const renewal = AgreementVersion.parse({ id: "v2", agreementId: "a1", status: "proposed", endDate: "2028-01-13" });
    const [old, next] = supersede(v1, renewal, "2027-01-14");
    expect(old).toMatchObject({ status: "superseded", endDate: "2027-01-13" });
    expect(next).toMatchObject({ status: "accepted", startDate: "2027-01-14", supersedesVersionId: "v1" });
    expect((resolveCurrentVersion([old, next], "a1", "2026-06-01") as { version: { id: string } }).version.id).toBe("v1");
    expect((resolveCurrentVersion([old, next], "a1", "2027-06-01") as { version: { id: string } }).version.id).toBe("v2");
  });
  it("H3: a mid term amendment applies from its date without ambiguity", () => {
    const amend = AgreementVersion.parse({ id: "v2", agreementId: "a1", status: "accepted", startDate: "2026-07-01", endDate: "2027-01-13" });
    const [old, next] = supersede(v1, amend, "2026-07-01");
    expect((resolveCurrentVersion([old, next], "a1", "2026-08-01") as { version: { id: string } }).version.id).toBe("v2");
    expect((resolveCurrentVersion([old, next], "a1", "2026-06-30") as { version: { id: string } }).version.id).toBe("v1");
  });
  it("H3: overlapping effective versions are rejected when written", () => expect(() => validateVersionTimeline([v1, { ...v1, id: "v2", startDate: "2026-07-01" }])).toThrow("Overlapping"));
  it("supersession must be inside the period and for the same agreement", () => {
    expect(() => supersede(v1, { ...v1, id: "x", agreementId: "other", status: "proposed" }, "2026-07-01")).toThrow();
    expect(() => supersede(v1, { ...v1, id: "x", status: "proposed" }, "2027-02-01")).toThrow();
  });
});
