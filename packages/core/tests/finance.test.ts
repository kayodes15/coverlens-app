import { describe, it, expect } from "vitest";
import { annualise, annualCommitment, totalCost, compareCosts, firstBreakEven, applyRate, projectIndexation, indexationYears, type CostScenario } from "../src/finance";
const scenario = (monthlyPence: number, upfrontPence = 0, exitPence = 0): CostScenario => ({ monthlyPence, upfrontPence, exitPence, changes: [] });
describe("deterministic finance", () => {
  it("annualises integer pence", () => expect(annualise(2350)).toBe(28200));
  it("rejects fractional and overflowing amounts", () => { expect(() => annualise(1.5)).toThrow(); expect(() => annualise(Number.MAX_SAFE_INTEGER)).toThrow(); });
  it("totals a scenario's own upfront and exit charges", () => expect(totalCost(scenario(2700, 3500, 9000), 24)).toBe(77300));
  it("applies monthly changes on the stated boundary", () => expect(totalCost({ ...scenario(3000), changes: [{ fromMonth: 13, monthlyPence: 3300 }] }, 24)).toBe(75600));
  it("rejects duplicate change months", () => expect(() => totalCost({ ...scenario(3000), changes: [{ fromMonth: 2, monthlyPence: 3100 }, { fromMonth: 2, monthlyPence: 3200 }] }, 12)).toThrow());
  it("rejects invalid horizon or unspecified fees", () => { expect(() => totalCost(scenario(3000), -1)).toThrow(); expect(() => totalCost({ ...scenario(3000), exitPence: undefined as unknown as number }, 12)).toThrow(); });
  it("reports signed cost difference", () => { expect(compareCosts(scenario(3000), scenario(2500, 1000), 12).savingsPence).toBe(5000); expect(compareCosts(scenario(3000), scenario(3500), 12).savingsPence).toBe(-6000); });
  it("finds break-even month or null", () => { expect(firstBreakEven(scenario(3000), scenario(2500, 1250), 12)).toBe(3); expect(firstBreakEven(scenario(3000), scenario(3500, 1000), 12)).toBeNull(); });
  it("includes zero-month comparison", () => expect(firstBreakEven(scenario(3000), scenario(2500), 12)).toBe(0));
  it("rounds half a penny up", () => expect(applyRate(1, 5000)).toBe(2));
  it("supports negative rates without negative money", () => { expect(applyRate(10000, -500)).toBe(9500); expect(() => applyRate(100, -10001)).toThrow(); });
  it("M5: annual commitment for each frequency", () => { expect(annualCommitment(1000, "weekly")).toBe(52000); expect(annualCommitment(1000, "quarterly")).toBe(4000); expect(annualCommitment(1000, "one-off")).toBe(0); expect(() => annualCommitment(1000, "fortnightly" as never)).toThrow(); });
});
describe("review regressions: switching and indexation", () => {
  it("H4: the current exit fee is a cost of switching, not of staying", () => {
    const stay = scenario(3000, 0, 9000), move = scenario(2900);
    expect(firstBreakEven(stay, move, 24)).toBeNull();
    expect(compareCosts(stay, move, 24)).toMatchObject({ currentPence: 72000, proposedPence: 78600, savingsPence: -6600 });
    expect(firstBreakEven(stay, move, 120)).toBe(90);
  });
  it("H4: the current setup fee is sunk", () => expect(compareCosts(scenario(3000, 5000), scenario(3000), 12).savingsPence).toBe(0));
  it("break-even agrees with compareCosts and holds to the horizon", () => {
    const a: CostScenario = { monthlyPence: 3000, upfrontPence: 0, exitPence: 4500, changes: [{ fromMonth: 13, monthlyPence: 3600 }] };
    const b: CostScenario = { monthlyPence: 3300, upfrontPence: 2000, exitPence: 0, changes: [{ fromMonth: 7, monthlyPence: 2800 }] };
    const m = firstBreakEven(a, b, 60)!;
    for (let k = m; k <= 60; k++) expect(compareCosts(a, b, k).savingsPence).toBeGreaterThanOrEqual(0);
    expect(compareCosts(a, b, m - 1).savingsPence).toBeLessThan(0);
  });
  it("a dearer offer with no fees never breaks even", () => expect(firstBreakEven(scenario(1650), scenario(1900), 120)).toBeNull());
  it("a saving undone by a later price rise is not a break-even", () => expect(firstBreakEven(scenario(3000), { ...scenario(2900), changes: [{ fromMonth: 4, monthlyPence: 3500 }] }, 24)).toBeNull());
  it("M6: premium indexation compounds inflation and adjustment", () => expect(projectIndexation({ premiumPence: 10000, coverPence: 30000000, inflationBps: 300, premiumAdjustmentBps: 200 })).toEqual({ premiumPence: 10506, coverPence: 30900000, premiumRateBps: 506, coverRateBps: 300 }));
  it("M6: accept versus decline over several years", () => {
    const rows = indexationYears({ premiumPence: 4200, coverPence: 30000000, inflationBps: 300, premiumAdjustmentBps: 0, years: 3 });
    expect(rows.map(r => r.acceptPremiumPence)).toEqual([4326, 4456, 4590]);
    expect(rows[2]).toMatchObject({ declinePremiumPence: 4200, declineCoverPence: 30000000, acceptCoverPence: 32781810, declineTotalPaidPence: 151200, acceptTotalPaidPence: (4326 + 4456 + 4590) * 12 });
  });
});
