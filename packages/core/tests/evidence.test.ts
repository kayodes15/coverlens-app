import { describe, it, expect } from "vitest";
import { checkEvidence, reviewFact, valuePresent } from "../src/evidence";
import { Fact } from "../src/models";
const docs = [{ id: "d1", versionId: "v1", title: "Synthetic", pageCount: 2 }];
const pages = [{ documentId: "d1", page: 1, text: "Theft from an unattended\n vehicle is excluded. Accidental damage is not covered under this section. The excess is £250 for each claim. Phones are covered for theft worldwide." }];
const evidence = { documentId: "d1", page: 1, quote: "Theft from an unattended vehicle is excluded." };
const fact = Fact.parse({ id: "f1", versionId: "v1", field: "theft", value: "excluded", origin: "ai", verification: "unconfirmed", evidence: [evidence] });
const ai = (field: string, value: string | number, quote: string) => Fact.parse({ id: "x", versionId: "v1", field, value, origin: "ai", verification: "unconfirmed", evidence: [{ documentId: "d1", page: 1, quote }] });
describe("evidence", () => {
  it("finds whitespace normalised literal text", () => expect(checkEvidence(evidence, "v1", docs, pages)).toBe("quote_found"));
  it("rejects another version", () => expect(checkEvidence(evidence, "v2", docs, pages)).toBe("wrong_version"));
  it("rejects missing and out of range pages", () => { expect(checkEvidence({ ...evidence, page: 2 }, "v1", docs, pages)).toBe("page_unavailable"); expect(checkEvidence({ ...evidence, page: 3 }, "v1", docs, pages)).toBe("page_out_of_range"); });
  it("rejects invented quotes", () => expect(checkEvidence({ ...evidence, quote: "Theft from an unattended vehicle is covered." }, "v1", docs, pages)).toBe("quote_not_found"));
  it("rejects ambiguous documents and pages", () => { expect(checkEvidence(evidence, "v1", [...docs, ...docs], pages)).toBe("ambiguous_document"); expect(checkEvidence(evidence, "v1", docs, [...pages, ...pages])).toBe("ambiguous_page"); });
  it("requires evidence before AI confirmation", () => expect(() => reviewFact(fact, "confirmed", "reviewer", "2027-01-01", docs, [], true)).toThrow());
  it("records human review without mutating the original", () => {
    const result = reviewFact(fact, "confirmed", "reviewer", "2027-01-01", docs, pages, true);
    expect(result).toMatchObject({ verification: "confirmed", grounding: "quote_found", meaningConfirmed: true });
    expect(fact.verification).toBe("unconfirmed");
    expect(() => reviewFact(result, "confirmed", "reviewer", "2027-01-01", docs, pages, true)).toThrow();
  });
  it("permits rejection of unsupported claims with a reason", () => expect(reviewFact(fact, "rejected", "reviewer", "2027-01-01", [], [], false, "Wrong section")).toMatchObject({ verification: "rejected", rejectionReason: "Wrong section" }));
  it("folds PDF ligatures and line break hyphens", () => expect(checkEvidence({ documentId: "d1", page: 1, quote: "the policy excludes fire damage caused deliberately" }, "v1", docs, [{ documentId: "d1", page: 1, text: "Note: the policy ex-\ncludes \ufb01re damage caused deliberately." }])).toBe("quote_found"));
});
describe("review regressions: grounding (H1)", () => {
  it("a one word quote is too short", () => expect(checkEvidence({ documentId: "d1", page: 1, quote: "covered" }, "v1", docs, pages)).toBe("quote_too_short"));
  it("'covered' cannot be confirmed from a 'not covered' sentence", () => expect(() => reviewFact(ai("accidental_damage", "covered", "Accidental damage is not covered under this section."), "confirmed", "me", "2027-01-01", docs, pages, true)).toThrow("No quote states this value"));
  it("'excluded' can be confirmed from a 'not covered' sentence", () => expect(reviewFact(ai("accidental_damage", "excluded", "Accidental damage is not covered under this section."), "confirmed", "me", "2027-01-01", docs, pages, true).verification).toBe("confirmed"));
  it("an amount needs the amount in the quote", () => {
    expect(() => reviewFact(ai("excess_pence", 25000, "Accidental damage is not covered under this section."), "confirmed", "me", "2027-01-01", docs, pages, true)).toThrow();
    expect(reviewFact(ai("excess_pence", 25000, "The excess is £250 for each claim."), "confirmed", "me", "2027-01-01", docs, pages, true).verification).toBe("confirmed");
    expect(() => reviewFact(ai("excess_pence", 2500, "The excess is £250 for each claim."), "confirmed", "me", "2027-01-01", docs, pages, true)).toThrow();
  });
  it("words on the page are not enough without a person confirming the meaning", () => expect(() => reviewFact(ai("phone_theft", "covered", "Phones are covered for theft worldwide."), "confirmed", "me", "2027-01-01", docs, pages)).toThrow("meaning"));
  it("dates must appear in a recognised form", () => {
    const f = Fact.parse({ id: "d", versionId: "v1", field: "renewal_date", value: "2027-01-14", origin: "ai", verification: "unconfirmed", evidence: [evidence] });
    expect(valuePresent(f, "Your policy renews on 14 January 2027 unless you tell us")).toBe(true);
    expect(valuePresent(f, "Your policy renews on 15 January 2027 unless you tell us")).toBe(false);
  });
  it("M2: a confirmed AI fact cannot be created without review", () => expect(Fact.safeParse({ id: "x", versionId: "v1", field: "death", value: "covered", origin: "ai", verification: "confirmed", evidence: [], reviewedBy: "anyone", reviewedOn: "2027-01-01" }).success).toBe(false));
});

describe("dates written in different ways", () => {
  const f = (value: string) => ({ field: "start_date", value } as never);
  it.each([
    ["Your plan start date: 22/7/2025", true], ["Plan Start Date: 22/07/2025", true], ["starts 22.7.25", true], ["from 22-07-2025", true],
    ["on 22 July 2025", true], ["on 22nd July 2025", true], ["22 Jul 2025", true], ["2025-07-22", true],
    ["on 2/7/2025", false], ["on 22/7/2026", false], ["122/7/2025", false], ["22 June 2025", false],
  ])("%s", (quote, ok) => expect(valuePresent(f("2025-07-22"), quote)).toBe(ok));
  it("September short form", () => expect(valuePresent(f("2026-09-14"), "14 Sept 2026")).toBe(true));
});

describe("death cover in a life plan's own words", () => {
  it("accepts a life cover line as stating death cover, but not for another field", () => {
    expect(valuePresent({ field: "death", value: "covered" } as any, "Life Cover Age 90 £43.44 £350,000.00 Standard terms apply")).toBe(true);
    expect(valuePresent({ field: "accidental_damage", value: "covered" } as any, "Life Cover Age 90 £43.44 £350,000.00 Standard terms apply")).toBe(false);
    expect(valuePresent({ field: "death", value: "covered" } as any, "Life cover is not included in this plan")).toBe(false);
  });
});

describe("short table labels and plain exclusions", () => {
  it("accepts a labelled date or amount of three words, but not two bare words", () => {
    const pg = [{ documentId: "d1", page: 1, text: "Policy details Start Date: 18/01/2026 End Date: 18/01/2028 CLAIM EXCESS £0.00 Home Emergency: Included" }];
    const d = [{ id: "d1", versionId: "v1", title: "x", pageCount: 1 }];
    expect(checkEvidence({ documentId: "d1", page: 1, quote: "Start Date: 18/01/2026" }, "v1", d, pg)).toBe("quote_found");
    expect(checkEvidence({ documentId: "d1", page: 1, quote: "CLAIM EXCESS £0.00" }, "v1", d, pg)).toBe("quote_found");
    expect(checkEvidence({ documentId: "d1", page: 1, quote: "Home Emergency: Included" }, "v1", d, pg)).toBe("quote_found");
    expect(checkEvidence({ documentId: "d1", page: 1, quote: "Policy details" }, "v1", d, pg)).toBe("quote_too_short");
  });
  it("reads 'does not cover' as an exclusion and a tick or 'includes' as cover", () => {
    expect(valuePresent({ field: "theft", value: "excluded" } as any, "This policy does not cover loss or theft of your product.")).toBe(true);
    expect(valuePresent({ field: "theft", value: "covered" } as any, "This policy does not cover loss or theft of your product.")).toBe(false);
    expect(valuePresent({ field: "accidental_damage", value: "covered" } as any, "Cover for your product for: ✓ Accidental damage")).toBe(true);
    expect(valuePresent({ field: "boiler_service", value: "covered" } as any, "your plan includes an annual service for your boiler")).toBe(true);
  });
});
