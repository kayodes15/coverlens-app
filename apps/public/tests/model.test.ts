import { describe, it, expect } from "vitest";
import { Snapshot, emptySnapshot, parsePounds, totals, upcoming, coverageChecks, setCoverage, checkOffer, agreementStatus, findSameAgreement, groupDocuments } from "../src/model";
import { sampleSnapshot } from "../src/sample";
const today = "2027-03-10";
let n = 0; const id = () => "id" + n++;
describe("public model", () => {
  it("parses pounds to pence exactly", () => { expect(parsePounds("19.99")).toBe(1999); expect(parsePounds("£1,250")).toBe(125000); expect(parsePounds("0.5")).toBe(50); expect(() => parsePounds("1.999")).toThrow(); expect(() => parsePounds("-1")).toThrow(); });
  it("sample household is valid and sums commitments exactly", () => {
    const s = Snapshot.parse(sampleSnapshot(today));
    const t = totals(s, today);
    expect(t.active).toBe(7);
    expect(t.annualPence).toBe((3150 + 1650 + 1500 + 899 + 2400 + 1900 + 2900) * 12);
  });
  it("renewal and notice dates come from agreements", () => {
    const s = sampleSnapshot(today), u = upcoming(s, today);
    const home = u.filter(e => e.agreementId === "home").map(e => e.kind);
    expect(home).toEqual(["cancellation", "renewal"]);
    expect(s.agreements.some(a => a.name.startsWith("Music"))).toBe(false);
  });
  it("coverage checks: duplicates per person, no gap from unknowns", () => {
    const c = coverageChecks(sampleSnapshot(today), today);
    expect(c.overlaps.map(o => o.event).sort()).toEqual(["boiler_breakdown", "phone_theft"]);
    expect(c.overlaps.some(o => o.event === "death")).toBe(false);
    expect(c.unverified.map(u => u.event)).toContain("accidental_damage");
  });
  it("offer check finds existing boiler cover and what is new", () => {
    const s = sampleSnapshot(today);
    const r = checkOffer(s, { name: "Boiler cover", category: "boiler", subject: "household", pricePence: 1900, frequency: "monthly", termMonths: 12, setupPence: 0, exitPence: 4500, covers: ["boiler_breakdown", "boiler_service", "pet_vet_fees"] }, today);
    expect(r.yearlyPence).toBe(22800); expect(r.minimumPence).toBe(22800);
    expect(r.alreadyHave.map(x => x.event)).toEqual(["boiler_breakdown"]);
    expect(r.adds).toEqual(["boiler_service", "pet_vet_fees"]);
    expect(r.unclear).toEqual([]);
    const marked = checkOffer({ ...s, facts: [...s.facts, ...setCoverage(s, "home-v", "pet_vet_fees", "unknown", today, id).facts.filter(f => f.field === "pet_vet_fees")] }, { name: "x", category: "pet", subject: "household", pricePence: 1000, frequency: "monthly", termMonths: 12, setupPence: 0, exitPence: 0, covers: ["pet_vet_fees"] }, today);
    expect(marked.unclear).toEqual(["pet_vet_fees"]);
    expect(r.questions.some(q => q.includes("£45.00"))).toBe(true);
  });
  it("manual coverage edits replace the previous mark", () => {
    let s = sampleSnapshot(today);
    s = setCoverage(s, "home-v", "accidental_damage", "covered", today, id);
    expect(s.facts.filter(f => f.versionId === "home-v" && f.field === "accidental_damage").map(f => f.value)).toEqual(["covered"]);
    s = setCoverage(s, "home-v", "accidental_damage", "clear", today, id);
    expect(s.facts.some(f => f.versionId === "home-v" && f.field === "accidental_damage")).toBe(false);
  });
  it("rejects AI facts, orphans and duplicates on import", () => {
    const s = sampleSnapshot(today);
    expect(Snapshot.safeParse({ ...s, facts: [...s.facts, { ...s.facts[0]!, id: "x", origin: "ai", verification: "unconfirmed", evidence: [{ documentId: "d", page: 1, quote: "q" }] }] }).success).toBe(false);
    expect(Snapshot.safeParse({ ...s, events: [...s.events, { ...s.events[0]!, id: "y", agreementId: "missing" }] }).success).toBe(false);
    expect(Snapshot.safeParse({ ...s, agreements: [...s.agreements, s.agreements[0]!] }).success).toBe(false);
  });
  it("empty state is valid and status of unknown agreement is unclear", () => { expect(Snapshot.parse(emptySnapshot()).agreements).toEqual([]); expect(agreementStatus(emptySnapshot(), "x", today).status).toBe("unclear"); });
});

describe("recognising an agreement already recorded", () => {
  const s = emptySnapshot();
  s.agreements.push({ id: "a", name: "Home insurance", provider: "Acme Insurance", category: "home", reference: "HP-123 456" }, { id: "b", name: "Phone", provider: "Vodafone", category: "mobile" },
    { id: "c", name: "Kettle protection", provider: "Kestrel Gadget Cover", category: "gadget" });
  it("matches on the reference, ignoring spaces and case", () => expect(findSameAgreement(s, { name: "x", provider: "Other", category: "pet", reference: "hp123456" })).toMatchObject({ agreement: { id: "a" }, why: "reference" }));
  it("matches the same provider and name", () => expect(findSameAgreement(s, { name: "home  INSURANCE", provider: "ACME insurance", category: "home" })).toMatchObject({ agreement: { id: "a" }, why: "provider" }));
  it("the same provider and type alone is not a match (one plan per product)", () => expect(findSameAgreement(s, { name: "Camera protection", provider: "Kestrel Gadget Cover", category: "gadget" })).toBeNull());
  it("a different reference means a different policy", () => expect(findSameAgreement(s, { name: "Home insurance", provider: "Acme Insurance", category: "home", reference: "HP-999" })).toBeNull());
  it("a different provider is not a match", () => expect(findSameAgreement(s, { name: "Phone", provider: "EE", category: "mobile" })).toBeNull());
});

describe("sorting documents into agreements", () => {
  it("joins only on the same reference, or the same provider, type and covered item", () => {
    expect(groupDocuments([
      { fileId: "h1", provider: "Acme", category: "home", reference: "HP-1", item: "12 High Street" },
      { fileId: "l1", provider: "Acme", category: "life", reference: "LF 9" },
      { fileId: "h2", provider: "ACME", category: "home", item: "12 high street" },
      { fileId: "l2", provider: "Other", reference: "lf9" },
      { fileId: "x" },
      { fileId: "h3", provider: "Acme", category: "home", reference: "HP-2" },
      { fileId: "k", provider: "Kestrel Gadget Cover", category: "gadget", item: "Kettle" },
      { fileId: "c", provider: "Kestrel Gadget Cover", category: "gadget", item: "Camera hub" },
    ]).groups).toEqual([["h1", "h2"], ["l1", "l2"], ["x"], ["h3"], ["k"], ["c"]]);
  });
  it("general documents join the one policy from the same provider; quotes do not attract them", () => {
    const r = groupDocuments([
      { fileId: "welcome", provider: "Harbour Home Insurance Ltd", category: "home", reference: "000X1111", kind: "policy" },
      { fileId: "accept", provider: "Harbour Home Insurance Ltd", category: "home", reference: "000X1111", kind: "application" },
      { fileId: "oldquote", provider: "Harbour Home Insurance Ltd", category: "home", reference: "C0000001", kind: "quote" },
      { fileId: "wording", provider: "Harbour Home Insurance Ltd", category: "home" },
      { fileId: "order", provider: "Dreams", reference: "134A042987", kind: "policy" },
      { fileId: "bedcover", provider: "Dreams Limited", category: "warranty" },
      { fileId: "keyfacts", provider: "Dreams" },
      { fileId: "cert", provider: "Staingard Furniture Care", category: "warranty", item: "Galloway U Shape" },
      { fileId: "ipid", provider: "Staingard Furniture Care", category: "other" },
      { fileId: "s1", provider: "Sofa Shield", category: "warranty" },          // no numbered plan at all:
      { fileId: "s2", provider: "Sofa Shield Ltd", category: "warranty" },      // the general documents go together
      { fileId: "p1", provider: "Kestrel Gadget Cover Ltd", category: "gadget", reference: "AMZ1" },
      { fileId: "p2", provider: "Kestrel Gadget Cover Ltd", category: "gadget", reference: "AMZ2" },
      { fileId: "terms", provider: "Kestrel Gadget Cover Ltd", category: "gadget" },   // two plans: ambiguous, stays apart
    ]);
    expect(r.groups).toEqual([["welcome", "accept", "wording"], ["oldquote"], ["order", "bedcover", "keyfacts"], ["cert", "ipid"], ["s1", "s2"], ["p1"], ["p2"], ["terms"]]);
    expect(r.joined.sort()).toEqual(["bedcover", "ipid", "keyfacts", "s2", "wording"]);
  });
});

describe("sample data", () => {
  it("is recognised and removed without touching the person's own items", async () => {
    const { sampleSnapshot, hasSample, removeSample } = await import("../src/sample");
    const s = sampleSnapshot(today);
    s.agreements.push({ id: "7f9c0d2e-1111-4a4a-9b9b-000000000001", name: "My car insurance", provider: "Me Motor", category: "vehicle" });
    s.versions.push({ id: "7f9c0d2e-1111-4a4a-9b9b-000000000002", agreementId: "7f9c0d2e-1111-4a4a-9b9b-000000000001", status: "accepted", startDate: "2027-01-01" });
    expect(hasSample(s)).toBe(true);
    const r = removeSample(s);
    expect(hasSample(r)).toBe(false);
    expect(r.agreements.map(a => a.name)).toEqual(["My car insurance"]);
    expect(r.versions).toHaveLength(1); expect(r.facts).toEqual([]); expect(r.records).toEqual([]);
    expect(r.subjects.some(x => x.label.endsWith("(sample)"))).toBe(false);
    expect(Snapshot.parse(r)).toBeTruthy();
    expect(hasSample(Snapshot.parse({ ...r, agreements: [...r.agreements, { id: "home", name: "Home", provider: "X", category: "home" }] }))).toBe(false);
  });
});

describe("ids on plain http pages", () => {
  it("makes valid version 4 ids when randomUUID is missing", async () => {
    const real = crypto.randomUUID;
    Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
    try {
      const { uid } = await import("../src/App");
      const ids = Array.from({ length: 50 }, () => uid());
      for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(new Set(ids).size).toBe(50);
    } finally { Object.defineProperty(crypto, "randomUUID", { value: real, configurable: true }); }
  });
});

describe("updating an agreement from a new document", () => {
  it("fills empty fields by default, waits for a tick on changes, and turns a quote into cover in force", async () => {
    const { proposeUpdates, applyUpdates } = await import("../src/model");
    const s = emptySnapshot();
    s.agreements.push({ id: "life", name: "Life insurance", provider: "Bramble Life", category: "life", reference: "900000001" });
    s.versions.push({ id: "v1", agreementId: "life", status: "proposed", amountPence: 4744, frequency: "monthly" });
    const src = (value: string | number, quote: string) => ({ value, fileId: "f", page: 1, quote });
    const ups = proposeUpdates(s, "life", { startDate: src("2025-11-01", "Your plan starts on 1 November 2025"), amountPence: src(4910, "Monthly premium £49.10"),
      reference: src("900000001", "Plan number 900000001"), kind: src("policy", "Your plan schedule") });
    expect(ups.map(u => [u.key, u.from, u.to, u.tick])).toEqual([
      ["startDate", "empty", "1 Nov 2025", true], ["amountPence", "£47.44", "£49.10", false], ["status", "Quote or offer", "In force", true]]);
    const r = applyUpdates(s, "life", ups.filter(u => u.tick));
    expect(r.versions[0]).toMatchObject({ status: "accepted", startDate: "2025-11-01", amountPence: 4744 });
    expect(Snapshot.parse(r)).toBeTruthy();
    expect(applyUpdates(s, "life", ups).versions[0]!.amountPence).toBe(4910);
  });
});

describe("one off payments total", () => {
  it("totals one off prices apart from the monthly figure", () => {
    const s = emptySnapshot();
    s.agreements.push({ id: "a1", name: "Phone", provider: "X", category: "mobile" } as any, { id: "a2", name: "Bed cover", provider: "Y", category: "home" } as any);
    s.versions.push({ id: "v1", agreementId: "a1", status: "accepted", startDate: "2026-01-01", amountPence: 2899, frequency: "monthly" } as any,
      { id: "v2", agreementId: "a2", status: "accepted", startDate: "2026-01-01", endDate: "2029-01-01", amountPence: 3999, frequency: "one-off" } as any);
    const t = totals(s, "2026-12-04");
    expect(t.monthlyPence).toBe(2899); expect(t.oneOffPence).toBe(3999); expect(t.oneOffCount).toBe(1); expect(t.unknownCount).toBe(0);
  });
});

describe("sorting documents without a number of their own", () => {
  it("joins a contract summary to its order by the number in the file names, even under the legal company name", () => {
    const r = groupDocuments([
      { fileId: "a", name: "Mobile phone contract", provider: "Hutchison 3G UK Limited", category: "mobile", fileName: "400123456_70000001.pdf", amountPence: 2899 },
      { fileId: "b", name: "Mobile phone contract", provider: "Three", reference: "400123456", category: "mobile", item: "200GB Lite Airtime 24M", fileName: "400123456_70000002.pdf", amountPence: 2899 },
      { fileId: "c", name: "Furniture Care", provider: "Domestic & General", reference: "6U00000001", category: "other", item: "dressing table", fileName: "b1b26c5b.pdf", amountPence: 399 },
    ]);
    expect(r.groups).toEqual([["b", "a"], ["c"]]);
  });
  it("joins by the same type and price when file names say nothing", () => {
    const r = groupDocuments([
      { fileId: "a", provider: "Hutchison 3G UK Limited", category: "mobile", amountPence: 2899 },
      { fileId: "b", provider: "Three", reference: "400123456", category: "mobile", amountPence: 2899 },
    ]);
    expect(r.groups).toEqual([["b", "a"]]);
  });
  it("keeps a different price apart", () => {
    const r = groupDocuments([
      { fileId: "a", provider: "Vodafone", category: "mobile", amountPence: 1500 },
      { fileId: "b", provider: "Three", reference: "400123456", category: "mobile", amountPence: 2899 },
    ]);
    expect(r.groups.length).toBe(2);
  });
});

describe("overview counts", () => {
  it("counts every agreement by where it sits", () => {
    const s = emptySnapshot();
    s.agreements.push({ id: "a1", name: "Phone", provider: "X", category: "mobile" } as any, { id: "a2", name: "Device", provider: "X", category: "mobile" } as any, { id: "a3", name: "Bed", provider: "Y", category: "home" } as any);
    s.versions.push({ id: "v1", agreementId: "a1", status: "accepted", startDate: "2026-01-01", amountPence: 2899, frequency: "monthly" } as any,
      { id: "v2", agreementId: "a2", status: "unknown", amountPence: 6325, frequency: "monthly" } as any,
      { id: "v3", agreementId: "a3", status: "accepted", startDate: "2026-01-01", amountPence: 900, frequency: "one-off" } as any);
    const t = totals(s, "2026-12-04");
    expect(t.total).toBe(3); expect(t.byStatus).toEqual({ in_force: 2, unclear: 1 }); expect(t.regularCount).toBe(1); expect(t.oneOffCount).toBe(1);
  });
});
