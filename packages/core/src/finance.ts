import { Pence, Frequency } from "./models.js";

function integer(n: number, min: number, max: number, label: string): number {
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new RangeError(label);
  return n;
}
function money(n: bigint): number {
  if (n < 0n || n > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("Money overflow");
  return Number(n);
}
const p = (n: number) => BigInt(Pence.parse(n));
const months = (n: number) => integer(n, 0, 1200, "Months out of range");

export function annualise(monthlyPence: number): number {
  return money(p(monthlyPence) * 12n);
}
// M5: annual commitment for any payment frequency. One-off payments are not recurring.
export function annualCommitment(amountPence: number, frequency: PaymentFrequency): number {
  const multiplier = ({ weekly: 52n, monthly: 12n, quarterly: 4n, annual: 1n, "one-off": 0n } as const)[Frequency.parse(frequency)];
  return money(p(amountPence) * multiplier);
}
export type PaymentFrequency = "weekly" | "monthly" | "quarterly" | "annual" | "one-off";

// Explicitly supplied changes apply from the stated month (one-based).
export type PriceChange = { fromMonth: number; monthlyPence: number };
// upfrontPence: charged when this scenario starts. exitPence: the fee to leave this
// agreement early. For the current agreement it is a cost of switching, not of staying (H4).
export type CostScenario = { monthlyPence: number; upfrontPence: number; exitPence: number; changes: readonly PriceChange[] };

function rates(s: CostScenario): Map<number, bigint> {
  const changes = new Map<number, bigint>();
  for (const c of s.changes) {
    const m = integer(c.fromMonth, 1, 1200, "Invalid change month");
    if (changes.has(m)) throw new Error("Duplicate price change month");
    changes.set(m, p(c.monthlyPence));
  }
  return changes;
}
function monthly(s: CostScenario, horizon: number): bigint {
  const changes = rates(s);
  let rate = p(s.monthlyPence), sum = 0n;
  for (let m = 1; m <= horizon; m++) { rate = changes.get(m) ?? rate; sum += rate; }
  return sum;
}
// Total paid over the horizon including this scenario's own upfront and exit charges.
export function totalCost(s: CostScenario, horizonMonths: number): number {
  const horizon = months(horizonMonths);
  return money(p(s.upfrontPence) + p(s.exitPence) + monthly(s, horizon));
}
// Staying costs the current monthly payments only (its setup is sunk). Switching costs the
// current exit fee, the proposal's upfront fee and the proposal's monthly payments.
// A positive saving means switching costs less over the horizon.
export function compareCosts(current: CostScenario, proposed: CostScenario, horizonMonths: number) {
  const horizon = months(horizonMonths);
  p(current.upfrontPence); p(proposed.exitPence);
  const currentPence = money(monthly(current, horizon));
  const proposedPence = money(p(current.exitPence) + p(proposed.upfrontPence) + monthly(proposed, horizon));
  return { horizonMonths: horizon, currentPence, proposedPence, savingsPence: currentPence - proposedPence };
}
// First month from which switching stays no more expensive than staying for the rest of the
// horizon (so a dearer offer with no fees never "breaks even" at month 0, and a later price
// rise that undoes the saving is respected). null if that never happens. Linear in the horizon.
export function firstBreakEven(current: CostScenario, proposed: CostScenario, maxMonths: number): number | null {
  const horizon = months(maxMonths);
  compareCosts(current, proposed, horizon);
  const a = rates(current), b = rates(proposed), differences: bigint[] = [];
  let ar = p(current.monthlyPence), br = p(proposed.monthlyPence), difference = -p(current.exitPence) - p(proposed.upfrontPence);
  for (let m = 0; m <= horizon; m++) {
    if (m) { ar = a.get(m) ?? ar; br = b.get(m) ?? br; difference += ar - br; }
    differences.push(difference);
  }
  let answer: number | null = null;
  for (let m = horizon; m >= 0 && differences[m]! >= 0n; m--) answer = m;
  return answer;
}
// Rates are signed integer basis points; 100 bps = one percentage point.
// Round each projection once, half up, to the nearest penny.
export function applyRate(amountPence: number, rateBps: number): number {
  const amount = p(amountPence), rate = integer(rateBps, -10000, 1000000, "Rate out of range");
  return money((amount * BigInt(10000 + rate) + 5000n) / 10000n);
}
const bps = (n: number, label: string) => BigInt(integer(n, -10000, 1000000, label));
// M6: premium grows by inflation and the insurer's adjustment compounded, (1+i)(1+a),
// rounded once. Supply adjustmentBps 0 when the insurer quotes one combined rate.
export function projectIndexation(input: { premiumPence: number; coverPence: number; inflationBps: number; premiumAdjustmentBps: number }) {
  const i = bps(input.inflationBps, "Inflation out of range"), a = bps(input.premiumAdjustmentBps, "Adjustment out of range");
  const premium = money((p(input.premiumPence) * (10000n + i) * (10000n + a) + 50000000n) / 100000000n);
  return { premiumPence: premium, coverPence: applyRate(input.coverPence, Number(i)), premiumRateBps: Number((10000n + i) * (10000n + a) - 100000000n) / 10000, coverRateBps: Number(i) };
}
// premiumPence is the monthly premium. Year by year view of accepting each indexation offer versus declining (premium and
// cover held). Uses the same rates each year: an illustration, not a forecast. Declining
// may change future offers; that depends on the policy wording.
export function indexationYears(input: { premiumPence: number; coverPence: number; inflationBps: number; premiumAdjustmentBps: number; years: number }) {
  const years = integer(input.years, 1, 50, "Years out of range");
  const rows: { year: number; acceptPremiumPence: number; acceptCoverPence: number; declinePremiumPence: number; declineCoverPence: number; acceptTotalPaidPence: number; declineTotalPaidPence: number }[] = [];
  let premium = Pence.parse(input.premiumPence), cover = Pence.parse(input.coverPence), paidA = 0n, paidD = 0n;
  for (let year = 1; year <= years; year++) {
    const next = projectIndexation({ premiumPence: premium, coverPence: cover, inflationBps: input.inflationBps, premiumAdjustmentBps: input.premiumAdjustmentBps });
    premium = next.premiumPence; cover = next.coverPence;
    paidA += BigInt(premium) * 12n; paidD += p(input.premiumPence) * 12n;
    rows.push({ year, acceptPremiumPence: premium, acceptCoverPence: cover, declinePremiumPence: input.premiumPence, declineCoverPence: input.coverPence, acceptTotalPaidPence: money(paidA), declineTotalPaidPence: money(paidD) });
  }
  return rows;
}
