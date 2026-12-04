// Pure, testable state and derived views for the public app. No storage, network or clock here.
import { z } from "zod";
import {
  Agreement, AgreementVersion, Fact, Id, CivilDate, Coverage, FieldRegistry, CoverageEvents,
  resolveCurrentVersion, annualCommitment, addDays, lastNoticeDay, reminderState,
  coverageMatrix, offerOverlap, type AgreementVersion as Version,
} from "@coverlens/core";

export const APP_ID = "coverlens-public";
export const FORMAT = 2;
export const MAX_FILE_BYTES = 10_000_000;
export const ALLOWED_MIME = ["application/pdf", "image/png", "image/jpeg", "text/plain"] as const;
export const OWNER = "you";

export const Subject = z.strictObject({ id: Id, label: z.string().trim().min(1).max(80) });
export const NoticePeriod = z.strictObject({ unit: z.enum(["days", "months"]), count: z.number().int().min(0).max(3650), clear: z.boolean() });
export const VersionDetails = z.strictObject({ versionId: Id, noticePeriod: NoticePeriod.optional(), minimumTermMonths: z.number().int().min(0).max(1200).optional(), exitFeePence: z.number().int().min(0).optional(), setupFeePence: z.number().int().min(0).optional() });
export const ReminderEvent = z.strictObject({ id: Id, agreementId: Id.optional(), kind: z.enum(["renewal", "cancellation", "warranty", "service", "review", "claim", "other"]), date: CivilDate, label: z.string().trim().min(1).max(200) });
export const HistoryRecord = z.strictObject({ id: Id, agreementId: Id.optional(), kind: z.enum(["decision", "claim", "benefit", "note"]), date: CivilDate, text: z.string().trim().min(1).max(10000) });
export const DocumentMeta = z.strictObject({ id: Id, agreementId: Id, name: z.string().trim().min(1).max(250), mime: z.enum(ALLOWED_MIME), size: z.number().int().positive().max(MAX_FILE_BYTES), addedOn: CivilDate });
export const Settings = z.strictObject({ leadDays: z.array(z.number().int().min(0).max(365)).max(8), lastBackupOn: CivilDate.optional() });

function snapshotSchema(allowAi: boolean) { return z.strictObject({
  app: z.literal(APP_ID), format: z.literal(FORMAT),
  subjects: z.array(Subject).max(50), agreements: z.array(Agreement).max(2000), versions: z.array(AgreementVersion).max(10000),
  details: z.array(VersionDetails).max(10000), facts: z.array(Fact).max(50000), events: z.array(ReminderEvent).max(5000),
  records: z.array(HistoryRecord).max(5000), documents: z.array(DocumentMeta).max(2000), settings: Settings,
}).superRefine((s, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: "custom", message });
  for (const [name, rows] of Object.entries({ subjects: s.subjects, agreements: s.agreements, versions: s.versions, facts: s.facts, events: s.events, records: s.records, documents: s.documents }))
    if (new Set(rows.map(r => r.id)).size !== rows.length) issue("Duplicate IDs in " + name);
  const agreements = new Set(s.agreements.map(a => a.id)), versions = new Set(s.versions.map(v => v.id)), subjects = new Set(s.subjects.map(x => x.id));
  if (s.versions.some(v => !agreements.has(v.agreementId))) issue("A version refers to a missing agreement");
  if (s.versions.some(v => v.subject && !subjects.has(v.subject))) issue("A version refers to a missing person");
  if (s.details.some(d => !versions.has(d.versionId)) || s.facts.some(f => !versions.has(f.versionId))) issue("A record refers to a missing version");
  if ([...s.events, ...s.records].some(r => r.agreementId && !agreements.has(r.agreementId)) || s.documents.some(d => !agreements.has(d.agreementId))) issue("A record refers to a missing agreement");
  // ManualSnapshot: manual only, no AI facts or imported evidence claims. The others accept AI facts,
  // which the core schema only allows once a person has confirmed them.
  if (!allowAi && s.facts.some(f => f.origin !== "manual" || f.evidence.length)) issue("AI or evidence facts are not supported in this edition");
  if (allowAi) { const docs = new Set(s.documents.map(d => d.id)); if (s.facts.some(f => f.evidence.some(e => !docs.has(e.documentId)))) issue("Evidence refers to a missing document"); }
}); }
// Stage 4: the public edition may hold AI findings too, once the person switches on AI with their
// own key and confirms them; the core schema only allows an AI fact after that review.
export const Snapshot = snapshotSchema(true);
export const ManualSnapshot = snapshotSchema(false);
export const PersonalSnapshot = snapshotSchema(true);
export type Snapshot = z.infer<typeof Snapshot>;
export const emptySnapshot = (): Snapshot => ({
  app: APP_ID, format: FORMAT, subjects: [{ id: "household", label: "Whole household" }], agreements: [], versions: [], details: [],
  facts: [], events: [], records: [], documents: [], settings: { leadDays: [30, 7, 1] },
});

// ---------- money ----------
export function parsePounds(input: string): number {
  const s = input.trim().replace(/^£/, "").replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new Error("Enter an amount in pounds, for example 19 or 19.99");
  const [a, b = ""] = s.split(".");
  const n = Number(a) * 100 + Number(b.padEnd(2, "0"));
  if (!Number.isSafeInteger(n)) throw new Error("That amount is too large");
  return n;
}
export const gbp = (pence: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(pence / 100);
export const roundDiv = (a: number, b: number) => Math.floor((a + Math.floor(b / 2)) / b);

// ---------- dates ----------
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const prettyDate = (d: string) => { const [y, m, day] = d.split("-"); return `${Number(day)} ${MONTHS[Number(m) - 1]} ${y}`; };
export const daysUntil = (from: string, to: string) => (Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8)) - Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8))) / 86400000;

// ---------- derived views ----------
export type Status = "in_force" | "quote" | "ended" | "cancelled" | "not_started" | "unclear";
export function agreementStatus(s: Snapshot, agreementId: string, today: string): { status: Status; version?: Version } {
  const current = resolveCurrentVersion(s.versions, agreementId, today);
  if (current.state === "current") return { status: "in_force", version: current.version };
  if (current.state === "ambiguous") return { status: "unclear" };
  const mine = s.versions.filter(v => v.agreementId === agreementId);
  const latest = [...mine].sort((a, b) => (b.startDate ?? "").localeCompare(a.startDate ?? ""))[0];
  if (!latest) return { status: "unclear" };
  if (mine.some(v => v.status === "proposed")) return { status: "quote", version: mine.find(v => v.status === "proposed")! };
  if (latest.status === "accepted" && latest.startDate && latest.startDate > today) return { status: "not_started", version: latest };
  if (latest.status === "cancelled") return { status: "cancelled", version: latest };
  if (latest.endDate && latest.endDate < today) return { status: "ended", version: latest };
  return { status: "unclear", version: latest };
}
export function annualPence(v: Version | undefined): number | undefined {
  if (!v) return undefined;
  if (v.amountPence !== undefined && v.frequency) return annualCommitment(v.amountPence, v.frequency);
  if (v.annualPence !== undefined) return v.annualPence;
  if (v.monthlyPence !== undefined) return v.monthlyPence * 12;
  return undefined;
}
export function totals(s: Snapshot, today: string) {
  let annual = 0, known = 0, unknown = 0, active = 0, oneOff = 0, oneOffCount = 0;
  const byStatus: Record<string, number> = {};
  for (const a of s.agreements) {
    const st = agreementStatus(s, a.id, today);
    byStatus[st.status] = (byStatus[st.status] ?? 0) + 1;
    if (st.status !== "in_force") continue;
    active++;
    const v = st.version;
    // One-off payments are paid once, so they are totalled apart and never spread into the monthly figure.
    if (v?.frequency === "one-off" && v.amountPence !== undefined) { oneOff += v.amountPence; oneOffCount++; known++; continue; }
    const yearly = annualPence(v);
    if (yearly === undefined) unknown++; else { annual += yearly; known++; }
  }
  return { active, annualPence: annual, monthlyPence: roundDiv(annual, 12), knownCount: known, unknownCount: unknown, oneOffPence: oneOff, oneOffCount, regularCount: known - oneOffCount, total: s.agreements.length, byStatus };
}

export type Upcoming = { id: string; date: string; label: string; detail: string; agreementId?: string; kind: string; state: "overdue" | "today" | "upcoming"; derived: boolean };
export function upcoming(s: Snapshot, today: string, horizonDays = 400): Upcoming[] {
  const out: Upcoming[] = [];
  const name = (id?: string) => s.agreements.find(a => a.id === id)?.name ?? "";
  for (const a of s.agreements) {
    const st = agreementStatus(s, a.id, today);
    const v = st.version;
    if (st.status !== "in_force" || !v?.endDate) continue;
    const renewal = addDays(v.endDate, 1);
    out.push({ id: "end-" + v.id, date: renewal, label: `${a.name} renews or ends`, detail: `Current period ends ${prettyDate(v.endDate)}`, agreementId: a.id, kind: "renewal", state: reminderState(renewal, today), derived: true });
    const d = s.details.find(x => x.versionId === v.id);
    if (d?.noticePeriod && d.noticePeriod.count > 0) {
      const last = lastNoticeDay(renewal, d.noticePeriod);
      out.push({ id: "notice-" + v.id, date: last, label: `Last day to give notice: ${a.name}`, detail: `${d.noticePeriod.count} ${d.noticePeriod.count === 1 ? d.noticePeriod.unit.slice(0, -1) : d.noticePeriod.unit}${d.noticePeriod.clear ? " clear" : ""} notice before ${prettyDate(renewal)}`, agreementId: a.id, kind: "cancellation", state: reminderState(last, today), derived: true });
    }
  }
  for (const e of s.events) out.push({ id: e.id, date: e.date, label: e.label, detail: name(e.agreementId), ...(e.agreementId ? { agreementId: e.agreementId } : {}), kind: e.kind, state: reminderState(e.date, today), derived: false });
  return out.filter(e => daysUntil(today, e.date) <= horizonDays && daysUntil(today, e.date) >= -60).sort((a, b) => a.date.localeCompare(b.date));
}

export const coverageLabel = (id: string) => FieldRegistry[id]?.label ?? id;
export function eventsInUse(s: Snapshot): string[] {
  const used = new Set(s.facts.map(f => f.field));
  return CoverageEvents.filter(e => used.has(e));
}
export function inForceIds(s: Snapshot, today: string) { return s.agreements.filter(a => agreementStatus(s, a.id, today).status === "in_force").map(a => a.id); }
export function grid(s: Snapshot, today: string, events = eventsInUse(s)) {
  return coverageMatrix(s.versions, inForceIds(s, today), events, s.facts, today);
}
export function coverageChecks(s: Snapshot, today: string) {
  const rows = grid(s, today), subject = (id: string) => s.subjects.find(x => x.id === id)?.label ?? "someone";
  const name = (id: string) => s.agreements.find(a => a.id === id)?.name ?? id;
  const overlaps = rows.filter(r => r.status === "possible_overlap").map(r => ({ event: r.field, who: r.overlapSubjects.map(x => x === "unspecified" ? "someone not recorded" : subject(x)), agreements: r.cells.filter(c => c.cell.state === "covered" || c.cell.state === "conditional").map(c => name(c.agreementId)) }));
  const gaps = rows.filter(r => r.status === "confirmed_gap").map(r => ({ event: r.field }));
  const unverified = rows.filter(r => r.status === "unverified").map(r => ({ event: r.field }));
  return { overlaps, gaps, unverified };
}

// Manual, owner reviewed coverage fact for the public edition.
export function setCoverage(s: Snapshot, versionId: string, event: string, state: z.infer<typeof Coverage> | "clear", today: string, makeId: () => string): Snapshot {
  const facts = s.facts.filter(f => !(f.versionId === versionId && f.field === event));
  if (state === "clear") return { ...s, facts };
  return { ...s, facts: [...facts, Fact.parse({ id: makeId(), versionId, field: event, value: state, origin: "manual", verification: "confirmed", reviewedBy: OWNER, reviewedOn: today, evidence: [] })] };
}

// ---------- offer check ----------
export type OfferInput = {
  name: string; category: z.infer<typeof Agreement>["category"]; subject: string; pricePence: number; frequency: "monthly" | "annual";
  termMonths: number; setupPence: number; exitPence: number; covers: string[];
  compareWith?: { agreementId: string; monthlyPence: number; exitPence: number };
};
export function checkOffer(s: Snapshot, input: OfferInput, today: string) {
  const offer = AgreementVersion.parse({ id: "offer-draft", agreementId: "offer-draft-agreement", status: "proposed", subject: input.subject, amountPence: input.pricePence, frequency: input.frequency });
  const facts = [...s.facts, ...input.covers.map((e, i) => Fact.parse({ id: "offer-fact-" + i, versionId: offer.id, field: e, value: "covered", origin: "manual", verification: "confirmed", reviewedBy: OWNER, reviewedOn: today, evidence: [] }))];
  const rows = offerOverlap(offer, s.versions, input.covers, facts, today);
  const name = (id: string) => s.agreements.find(a => a.id === id)?.name ?? id;
  const yearly = annualCommitment(input.pricePence, input.frequency);
  const monthlyEquivalent = input.frequency === "monthly" ? input.pricePence : roundDiv(input.pricePence, 12);
  const minimumPence = input.setupPence + (input.frequency === "monthly" ? input.pricePence * input.termMonths : input.pricePence * Math.max(1, Math.ceil(input.termMonths / 12)));
  const alreadyHave = rows.filter(r => r.matches.length).map(r => ({ event: r.field, by: r.matches.map(m => ({ agreement: name(m.agreementId), state: m.cell.state })), subjectUnclear: r.subjectUnclear }));
  const adds = rows.filter(r => r.adds).map(r => r.field);
  const unclear = rows.filter(r => !r.adds && !r.matches.length).map(r => r.field);
  const questions = [
    "Is there a waiting period before I can make a claim?",
    "How much will the price rise at renewal, and does it renew automatically?",
    input.exitPence > 0 ? `Can I cancel without the ${gbp(input.exitPence)} fee, for example within the cooling off period?` : "Is there any fee if I cancel early?",
    "What is the excess on each claim, and is there a limit per claim or per year?",
    ...(input.covers.some(c => c.startsWith("boiler")) ? ["Are there age or make limits on the boiler, and does it need a service first?"] : []),
    ...(alreadyHave.length ? ["What does this give me that my existing cover does not?"] : []),
  ];
  return { yearlyPence: yearly, monthlyEquivalentPence: monthlyEquivalent, minimumPence, alreadyHave, adds, unclear, questions };
}

// Is this the same agreement as one already recorded? Used before adding, so several documents
// for one policy do not create duplicates. A matching reference decides; otherwise the same
// provider and the same name is a likely match to confirm. The same provider and type alone is
// not enough: one provider often has a separate plan for each product.
const norm = (x?: string) => (x ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
export const normKey = norm;
export function findSameAgreement(s: Snapshot, a: { name: string; provider: string; category: string; reference?: string }) {
  const ref = norm(a.reference);
  if (ref) { const byRef = s.agreements.find(x => norm(x.reference) === ref); if (byRef) return { agreement: byRef, why: "reference" as const }; }
  const prov = norm(a.provider), name = norm(a.name); if (!prov || !name) return null;
  const same = s.agreements.filter(x => norm(x.provider) === prov && norm(x.name) === name && (!ref || !x.reference));
  return same[0] ? { agreement: same[0], why: "provider" as const } : null;
}

// Sorting a pile of documents into agreements. Each document's details were read separately.
// 1. Documents are joined when it is certain: the same reference, or the same provider, type and
//    covered item. One provider often issues a separate plan per product, so less is not enough.
// 2. A general document (no reference and no item: a policy booklet, key facts, a leaflet) then
//    joins the one real policy from the same provider in the batch, if there is exactly one.
//    Quotes and applications do not attract general documents. Such joins are reported.
export type DocDetails = { fileId: string; name?: string; provider?: string; reference?: string; category?: string; item?: string; kind?: "policy" | "quote" | "application"; fileName?: string; amountPence?: number; frequency?: string };
const GENERIC = new Set(["limited", "ltd", "plc", "uk", "the", "insurance", "insurances", "general", "services", "service", "group", "company", "co", "care", "assurance", "life", "and"]);
// Legal company names that trade under a brand people know.
const BRANDS: Record<string, string> = { hutchison: "three", h3g: "three", "3": "three", ee: "ee", everything: "ee", telefonica: "o2", vodafone: "vodafone", d: "domestic" };
export const providerKey = (p?: string) => { const k = (p ?? "").normalize("NFKC").toLowerCase().replace(/&/g, " ").split(/[^\p{L}\p{N}]+/u).filter(w => w && !GENERIC.has(w))[0] ?? ""; return BRANDS[k] ?? k; };
// A long number shared by file names (an order number such as 400123456_70000001.pdf and _70000002.pdf).
const fileNumbers = (n?: string) => new Set((n ?? "").match(/\d{6,}/g) ?? []);
export function groupDocuments(items: readonly DocDetails[]): { groups: string[][]; joined: string[] } {
  type G = { refs: Set<string>; items: Set<string>; files: string[]; provider: string; kinds: Set<string> };
  const groups: G[] = [];
  for (const it of items) {
    const ref = norm(it.reference), item = norm(it.provider) && it.category && norm(it.item) ? `${norm(it.provider)}:${it.category}:${norm(it.item)}` : "";
    const g = groups.find(x => (ref && x.refs.has(ref)) || (item && x.items.has(item) && (!ref || !x.refs.size)));
    if (g) { if (ref) g.refs.add(ref); if (item) g.items.add(item); g.files.push(it.fileId); if (it.kind) g.kinds.add(it.kind); }
    else groups.push({ refs: new Set(ref ? [ref] : []), items: new Set(item ? [item] : []), files: [it.fileId], provider: providerKey(it.provider), kinds: new Set(it.kind ? [it.kind] : []) });
  }
  const joined: string[] = [];
  const general = (g: G) => !g.refs.size && !g.items.size;
  const info = new Map(items.map(it => [it.fileId, it]));
  // A document with no number of its own joins the one agreement it clearly belongs to: the same long
  // number in the file names, or else the same type and the same price.
  for (const g of groups.filter(general)) {
    if (!g.files.length) continue;
    const mine = g.files.map(f => info.get(f)!), nums = new Set(mine.flatMap(m => [...fileNumbers(m.fileName)]));
    const others = groups.filter(h => h !== g && h.files.length && !general(h));
    let home = others.filter(h => h.files.some(f => [...fileNumbers(info.get(f)!.fileName)].some(x => nums.has(x))));
    if (home.length !== 1) {
      const price = mine.find(m => m.amountPence)?.amountPence, cat = mine.find(m => m.category)?.category;
      home = price && cat ? others.filter(h => h.files.some(f => { const o = info.get(f)!; return o.amountPence === price && o.category === cat; })) : [];
    }
    if (home.length === 1) { home[0]!.files.push(...g.files); joined.push(...g.files); g.files = []; }
  }
  const policyLike = (g: G) => !general(g) && (g.kinds.has("policy") || !g.kinds.size);
  for (const g of groups.filter(general)) {
    if (!g.provider || !g.files.length) continue;
    const homes = groups.filter(h => h !== g && h.files.length && h.provider === g.provider && policyLike(h));
    if (homes.length === 1) { homes[0]!.files.push(...g.files); joined.push(...g.files); g.files = []; continue; }
    // No numbered policy from this provider at all: its general documents describe one plan, so they
    // go together (the first one keeps its card).
    if (homes.length === 0 && !groups.some(h => h !== g && h.files.length && h.provider === g.provider && !general(h))) {
      for (const h of groups.filter(h => h !== g && h.files.length && h.provider === g.provider && general(h))) { g.files.push(...h.files); joined.push(...h.files); h.files = []; }
    }
  }
  return { groups: groups.filter(g => g.files.length).map(g => g.files), joined };
}

// Updating an agreement already recorded from a new document (a schedule, a letter, a renewal).
// Each proposed change carries the page and words it came from. A field that is empty is ticked
// by default; a change to a value already recorded waits for the person's tick.
export type FoundDetail = { value: string | number; fileId: string; page: number; quote: string };
export type FoundDetails = Partial<Record<"reference" | "startDate" | "endDate" | "amountPence" | "frequency" | "kind", FoundDetail>>;
export type Update = { key: "reference" | "startDate" | "endDate" | "amountPence" | "frequency" | "status"; label: string; from: string; to: string; value: string | number; source: FoundDetail; tick: boolean };
const FREQ_WORDS: Record<string, string> = { weekly: "Weekly", monthly: "Monthly", quarterly: "Quarterly", annual: "Yearly", "one-off": "One off" };
export function currentVersionOf(s: Snapshot, agreementId: string) {
  const vs = s.versions.filter(v => v.agreementId === agreementId && v.status !== "superseded");
  return vs.sort((a, b) => (a.startDate ?? "").localeCompare(b.startDate ?? "")).at(-1);
}
export function proposeUpdates(s: Snapshot, agreementId: string, found: FoundDetails): Update[] {
  const a = s.agreements.find(x => x.id === agreementId); if (!a) return [];
  const v = currentVersionOf(s, agreementId), out: Update[] = [];
  const add = (key: Update["key"], label: string, before: string | number | undefined, value: string | number, show: (x: string | number) => string, source: FoundDetail) => {
    if (before !== undefined && before !== "" && String(before).toLowerCase().replace(/\s+/g, "") === String(value).toLowerCase().replace(/\s+/g, "")) return;
    out.push({ key, label, from: before === undefined || before === "" ? "empty" : show(before), to: show(value), value, source, tick: before === undefined || before === "" });
  };
  if (found.reference) add("reference", "Policy or account number", a.reference, String(found.reference.value), String, found.reference);
  if (found.startDate) add("startDate", "Start date", v?.startDate, String(found.startDate.value), x => prettyDate(String(x)), found.startDate);
  if (found.endDate) add("endDate", "Current period ends", v?.endDate, String(found.endDate.value), x => prettyDate(String(x)), found.endDate);
  if (found.amountPence) add("amountPence", "Price", v?.amountPence, Number(found.amountPence.value), x => gbp(Number(x)), found.amountPence);
  if (found.frequency) add("frequency", "Paid", v?.frequency, String(found.frequency.value), x => FREQ_WORDS[String(x)] ?? String(x), found.frequency);
  // A document showing cover in place turns a quote or unknown record into cover in force, once a start date is known.
  if (found.kind?.value === "policy" && v && (v.status === "proposed" || v.status === "unknown") && (v.startDate || found.startDate))
    out.push({ key: "status", label: "Status", from: v.status === "proposed" ? "Quote or offer" : "Not sure", to: "In force", value: "accepted", source: found.kind, tick: true });
  return out;
}
/** Applies the ticked updates to the agreement and its current record. */
export function applyUpdates(s: Snapshot, agreementId: string, chosen: readonly Update[]): Snapshot {
  if (!chosen.length) return s;
  const v = currentVersionOf(s, agreementId), get = (k: Update["key"]) => chosen.find(u => u.key === k)?.value;
  const agreements = s.agreements.map(a => a.id === agreementId && get("reference") !== undefined ? { ...a, reference: String(get("reference")) } : a);
  if (!v) return { ...s, agreements };
  const nv = { ...v,
    ...(get("startDate") !== undefined ? { startDate: String(get("startDate")) } : {}),
    ...(get("endDate") !== undefined ? { endDate: String(get("endDate")) } : {}),
    ...(get("amountPence") !== undefined ? { amountPence: Number(get("amountPence")), frequency: (get("frequency") ?? v.frequency ?? "monthly") as typeof v.frequency } : {}),
    ...(get("frequency") !== undefined && get("amountPence") === undefined && v.amountPence !== undefined ? { frequency: get("frequency") as typeof v.frequency } : {}),
    ...(get("status") !== undefined ? { status: "accepted" as const } : {}) };
  if (nv.status === "accepted" && !nv.startDate) nv.status = v.status;   // in force needs a start date
  if (nv.startDate && nv.endDate && nv.startDate > nv.endDate) throw new Error("The start date would be after the end date: untick one of them");
  return { ...s, agreements, versions: s.versions.map(x => x.id === v.id ? nv : x) };
}
