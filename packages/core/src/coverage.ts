import { AgreementVersion, Coverage, Fact, Id, CivilDate, type AgreementVersion as Version, type Fact as FactValue } from "./models.js";
import { inEffect } from "./lifecycle.js";
import { compareCosts, type CostScenario } from "./finance.js";

type State = typeof Coverage._output;
export type CoverageCell = { state: State; reason: "confirmed" | "missing" | "unconfirmed" | "conflict"; factIds: string[] };
// One status per event (H6). Missing information is "unverified", never a gap.
export type RowStatus = "possible_overlap" | "covered" | "confirmed_gap" | "unverified";
export const UNSPECIFIED_SUBJECT = "unspecified";

const key = (version: string, field: string) => version + "\u0000" + field;
type FactIndex = Map<string, FactValue[]>;
// H7: validate every fact once, then look up by version and field.
function indexFacts(facts: readonly FactValue[]): FactIndex {
  const index: FactIndex = new Map(), ids = new Set<string>();
  for (const input of facts) {
    const f = Fact.parse(input);
    if (ids.has(f.id)) throw new Error("Duplicate fact ID");
    ids.add(f.id);
    if (f.verification === "rejected") continue;
    const k = key(f.versionId, f.field), rows = index.get(k) ?? [];
    rows.push(f); index.set(k, rows);
  }
  return index;
}
function cell(relevant: readonly FactValue[]): CoverageCell {
  const confirmed = relevant.filter(f => f.verification === "confirmed"), ids = confirmed.map(f => f.id);
  if (!confirmed.length) return { state: "unknown", reason: relevant.length ? "unconfirmed" : "missing", factIds: relevant.map(f => f.id) };
  const parsed = confirmed.map(f => Coverage.safeParse(f.value)), values = new Set(parsed.flatMap(p => p.success ? [p.data] : []));
  if (parsed.some(p => !p.success) || values.size !== 1) return { state: "unknown", reason: "conflict", factIds: ids };
  return { state: [...values][0]!, reason: "confirmed", factIds: ids };
}
const protects = (s: State) => s === "covered" || s === "conditional";

export function coverageCell(versionId: string, field: string, facts: readonly FactValue[]): CoverageCell {
  return cell(indexFacts(facts).get(key(Id.parse(versionId), field)) ?? []);
}

function matrix(versions: readonly Version[], agreementIds: readonly string[], fields: readonly string[], index: FactIndex, date: string) {
  const day = CivilDate.parse(date), ids = agreementIds.map(x => Id.parse(x));
  if (new Set(ids).size !== ids.length || new Set(fields).size !== fields.length) throw new Error("Duplicate matrix inputs");
  const active = new Map<string, Version[]>();
  for (const raw of versions) {
    const v = AgreementVersion.parse(raw);
    if (inEffect(v, day)) { const rows = active.get(v.agreementId) ?? []; rows.push(v); active.set(v.agreementId, rows); }
  }
  return fields.map(field => {
    const cells = ids.map(agreementId => {
      const rows = active.get(agreementId) ?? [], v = rows.length === 1 ? rows[0] : undefined;
      return {
        agreementId, versionId: v?.id ?? null, subject: v ? v.subject ?? UNSPECIFIED_SUBJECT : null,
        cell: v ? cell(index.get(key(v.id, field)) ?? []) : { state: "unknown" as const, reason: rows.length > 1 ? "conflict" as const : "missing" as const, factIds: [] as string[] },
      };
    });
    // H5: overlap only within the same insured person or asset. Agreements with no subject
    // are grouped together and flagged so the reader checks who each one covers.
    const groups = new Map<string, number>();
    for (const c of cells) if (c.subject && protects(c.cell.state)) groups.set(c.subject, (groups.get(c.subject) ?? 0) + 1);
    const overlapSubjects = [...groups].filter(([, n]) => n > 1).map(([s]) => s);
    const hasCover = cells.some(c => protects(c.cell.state));
    const allExplicitlyExcluded = cells.length > 0 && cells.every(c => c.cell.state === "excluded");
    const status: RowStatus = overlapSubjects.length ? "possible_overlap" : hasCover ? "covered" : cells.length === 0 || allExplicitlyExcluded ? "confirmed_gap" : "unverified";
    return {
      field, cells, status, overlapSubjects, subjectUnclear: overlapSubjects.includes(UNSPECIFIED_SUBJECT),
      potentialOverlap: status === "possible_overlap", potentialGap: status === "confirmed_gap", allExplicitlyExcluded,
    };
  });
}
export function coverageMatrix(versions: readonly Version[], agreementIds: readonly string[], fields: readonly string[], facts: readonly FactValue[], date: string) {
  return matrix(versions, agreementIds, fields, indexFacts(facts), date);
}

export function compareOffer(current: Version, proposal: Version, fields: readonly string[], facts: readonly FactValue[], costs?: { current: CostScenario; proposed: CostScenario; horizonMonths: number }, date?: string) {
  const c = AgreementVersion.parse(current), p = AgreementVersion.parse(proposal), index = indexFacts(facts);
  if (c.status !== "accepted" || p.status !== "proposed" || c.id === p.id || (date !== undefined && !inEffect(c, CivilDate.parse(date))))
    throw new Error("Expected distinct in force and proposed versions");
  const coverage = fields.map(field => {
    const before = cell(index.get(key(c.id, field)) ?? []), after = cell(index.get(key(p.id, field)) ?? []);
    return { field, before, after, change: before.state === "unknown" || after.state === "unknown" ? "unknown" as const : before.state === after.state ? "same" as const : "changed" as const };
  });
  return { coverage, cost: costs ? compareCosts(costs.current, costs.proposed, costs.horizonMonths) : null };
}

// L3: which agreements in force already protect the same subject against each event the
// offer covers. Unknown subjects match each other and are flagged for checking.
export function offerOverlap(proposal: Version, versions: readonly Version[], fields: readonly string[], facts: readonly FactValue[], date: string) {
  const p = AgreementVersion.parse(proposal);
  if (p.status !== "proposed") throw new Error("Expected proposal");
  const index = indexFacts(facts), subject = p.subject ?? UNSPECIFIED_SUBJECT;
  const others = versions.filter(v => v.agreementId !== p.agreementId);
  const ids = [...new Set(others.map(v => v.agreementId))];
  return matrix(others, ids, fields, index, date).map(row => {
    const offered = cell(index.get(key(p.id, row.field)) ?? []);
    const same = (s: string | null) => s !== null && (s === subject || s === UNSPECIFIED_SUBJECT || subject === UNSPECIFIED_SUBJECT);
    const relevant = row.cells.filter(c => same(c.subject));
    const matches = protects(offered.state) ? relevant.filter(c => protects(c.cell.state)) : [];
    // Explicitly unknown, unconfirmed or conflicting marks block "adds"; agreements never marked
    // for this event are counted separately so the reader can see the answer is partial.
    const unverified = relevant.some(c => c.cell.state === "unknown" && c.cell.reason !== "missing");
    const unmarked = relevant.filter(c => c.cell.reason === "missing").length;
    // "adds": the offer protects against this and nothing marked in force does.
    return { field: row.field, offered, matches, adds: protects(offered.state) && matches.length === 0 && !unverified, unverified, unmarked, subjectUnclear: subject === UNSPECIFIED_SUBJECT || matches.some(c => c.subject === UNSPECIFIED_SUBJECT) };
  });
}
// Coverage labels alone cannot establish eligibility, equivalent limits, or whether a
// claim will succeed. No recommendation is produced.
