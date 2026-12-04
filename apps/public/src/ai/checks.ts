// The checks every AI answer must pass, shared by the private server and the public edition's own
// key AI. Nothing the AI says is shown or saved unless its quoted words are on the cited page of the
// person's own document and state what is claimed.
import { randomUUID } from "../uuid";
import { Category, Fact, FieldRegistry, checkEvidence, normalizeText, valuePresent, resolveCurrentVersion, type Fact as FactT } from "@coverlens/core";
import { DETECT_FIELDS, type HouseRecord, type Source, type OtherAgreement, type parseDetectReply, type parseReply, type parseAskReply, type parseOfferReply } from "@coverlens/core/ai";
import { agreementStatus, type Snapshot } from "../model";

export const SENSITIVE = new Set(["health", "life"]);
export const MAX_CONTEXT_CHARS = 600_000;
const label = (id: string) => FieldRegistry[id]?.label ?? id;

// ---- Sorting new documents: short details, each checked on its own terms ----
const FREQ: Record<string, RegExp> = { weekly: /week/, monthly: /month/, quarterly: /quarter/, annual: /year|annual/, "one-off": /one[- ]?off|single|once|total fee|total cost|in total|upfront|one payment/ };
const flat = (x: string) => normalizeText(x).toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/\s+/g, " ").trim();
const words = (x: string) => flat(x).split(/[^\p{L}\p{N}£.]+/u).filter(Boolean);
const onPage = (pages: readonly string[], page: number, quote: string) => { const t = pages[page - 1]; const q = flat(quote); return !!t && q.length >= 3 && flat(t).includes(q); };
function states(k: string, value: string | number, quote: string) {
  const q = flat(quote), qw = new Set(words(quote));
  if (k === "provider" || k === "reference" || k === "item") return words(String(value)).every(w => qw.has(w) || q.includes(w));
  if (k === "kind") return value === "policy" ? true : value === "quote" ? /quot|offer|illustration/.test(q) : /applica|accept|not yet start|before (your )?cover/.test(q);
  if (k === "category") return (Category.options as readonly string[]).includes(String(value));
  if (k === "startDate" || k === "endDate") return valuePresent({ field: "date", value } as FactT, quote);
  if (k === "amountPence") return valuePresent({ field: "amount_pence", value } as FactT, quote);
  if (k === "frequency") return FREQ[String(value)]!.test(q);
  return true;
}
export type DetectFound = { value: string | number; fileId: string; page: number; quote: string };
export function verifyDetect(parsed: ReturnType<typeof parseDetectReply>, docs: readonly (readonly string[])[], ids: readonly string[]) {
  const fields: Record<string, DetectFound> = {}; let dropped = parsed.bad;
  for (const k of DETECT_FIELDS) {
    const f = parsed.fields[k]; if (!f) continue;
    const id = ids[f.doc - 1], pages = docs[f.doc - 1];
    if (id && pages && onPage(pages, f.page, f.quote) && states(k, f.value as string | number, f.quote)) fields[k] = { value: f.value as string | number, fileId: id, page: f.page, quote: f.quote };
    else dropped++;
  }
  // Other agreements set out in the same documents (a device plan beside an airtime plan).
  const others = parsed.others.flatMap((x: OtherAgreement) => {
    const id = ids[x.doc - 1], pages = docs[x.doc - 1];
    if (!id || !pages || !onPage(pages, x.page, x.quote) || !states("amountPence", x.amountPence, x.quote)) { dropped++; return []; }
    const { doc: _d, frequency, ...rest } = x;
    return [{ ...rest, ...(frequency && states("frequency", frequency, x.quote) ? { frequency } : {}), fileId: id }];
  });
  return { fields, others, dropped };
}

// ---- Reading one document: proposals the person confirms one by one ----
export type Proposal = { fact: FactT; check: string; valueFound: boolean };
export function proposalsFrom(raw: ReturnType<typeof parseReply>, fileId: string, versionId: string, title: string, pages: readonly string[], newId: () => string = randomUUID): Proposal[] {
  const docs = [{ id: fileId, versionId, title, pageCount: pages.length }], rows = pages.map((text, i) => ({ documentId: fileId, page: i + 1, text }));
  const out: Proposal[] = [];
  for (const r of raw) {
    if (!FieldRegistry[r.field]) continue;
    const parsed = Fact.safeParse({ id: newId(), versionId, field: r.field, value: r.value, origin: "ai", verification: "unconfirmed", evidence: [{ documentId: fileId, page: r.page, quote: r.quote }] });
    if (!parsed.success) continue;
    out.push({ fact: parsed.data, check: checkEvidence(parsed.data.evidence[0]!, versionId, docs, rows), valueFound: valuePresent(parsed.data, r.quote) });
  }
  return out;
}
export const proposalView = (p: Proposal) => ({ id: p.fact.id, field: p.fact.field, value: p.fact.value, page: p.fact.evidence[0]!.page, quote: p.fact.evidence[0]!.quote, check: p.check, valueFound: p.valueFound });

// ---- Questions and the offer check ----
export type Material = { records: HouseRecord[]; recordAgreements: string[]; sources: (Source & { documentId: string })[]; skipped: string[]; chars: number };
/** What the AI may read: entries for the chosen agreements (medical ones only with permission). */
export function houseRecords(snap: Snapshot, chosenIds: readonly string[], includeSensitive: boolean, today: string) {
  const chosen = snap.agreements.filter(a => chosenIds.includes(a.id));
  const skipped = includeSensitive ? [] : chosen.filter(a => SENSITIVE.has(a.category)).map(a => a.name);
  const kept = chosen.filter(a => includeSensitive || !SENSITIVE.has(a.category));
  const records: HouseRecord[] = kept.map(a => {
    const cur = resolveCurrentVersion(snap.versions, a.id, today), v = cur.state === "current" ? cur.version : snap.versions.find(x => x.agreementId === a.id && x.status === "proposed");
    const d = v && snap.details.find(x => x.versionId === v.id), subject = v?.subject && snap.subjects.find(x => x.id === v.subject)?.label;
    const facts = v ? snap.facts.filter((f: FactT) => f.versionId === v.id && f.verification === "confirmed") : [];
    const lines = [`Provider: ${a.provider}`, `Category: ${a.category}`, `Status: ${agreementStatus(snap, a.id, today).status}`,
      ...(v ? Object.entries({ ...v, ...(d ?? {}) }).filter(([k]) => !/id$/i.test(k) && k !== "subject").map(([k, x]) => `${k}: ${x}`) : []),
      ...(subject ? [`Covers: ${subject}`] : []), ...facts.map(f => `${label(f.field)}: ${f.value}`)];
    return { agreement: a.name, details: lines.join("\n") };
  });
  return { records, kept, skipped };
}
export const materialChars = (m: Pick<Material, "records" | "sources">) => m.records.reduce((n, r) => n + r.details.length, 0) + m.sources.reduce((n, s) => n + s.pages.reduce((x, p) => x + p.length, 0), 0);
/** A refusal message before any call, or null. */
export function refusal(m: Material): { code: number; error: string; skipped?: string[] } | null {
  if (!m.sources.length && !m.records.length) return { code: 409, skipped: m.skipped, error: m.skipped.length ? "The agreements here may include medical details. Tick the box to include them." : "There is nothing to read yet. Add agreements and documents first." };
  if (m.chars > MAX_CONTEXT_CHARS) return { code: 413, error: "That is too much to read at once. Choose one agreement to ask about." };
  return null;
}
// Core evidence rules: the quote must be on that page of that document.
function check(m: Material, doc: number, page: number, quote: string) {
  const s = m.sources[doc - 1]; if (!s) return null;
  const docs = [{ id: s.documentId, versionId: "ask", title: s.title, pageCount: s.pages.length }], rows = s.pages.map((text, i) => ({ documentId: s.documentId, page: i + 1, text }));
  return checkEvidence({ documentId: s.documentId, page, quote }, "ask", docs, rows) === "quote_found" ? s : null;
}
export type AskSource = { kind: "record"; agreement: string } | { kind: "document"; documentId: string; name: string; agreement: string; page: number; quote: string };
/** An answer is shown only if every quote it cites is on its page; otherwise none of it is. */
export function verifyAsk(parsed: ReturnType<typeof parseAskReply>, m: Material): { found: true; answer: string; sources: AskSource[] } | { found: false; reason: "not_in_documents" | "unchecked" } {
  if (!parsed.found) return { found: false, reason: "not_in_documents" };
  const sources: AskSource[] = [];
  for (const s of parsed.sources) {
    if ("record" in s) { const a = m.recordAgreements[s.record - 1]; if (!a) return { found: false, reason: "unchecked" }; sources.push({ kind: "record", agreement: a }); continue; }
    const src = check(m, s.doc, s.page, s.quote);
    if (!src) return { found: false, reason: "unchecked" };
    sources.push({ kind: "document", documentId: src.documentId, name: src.title, agreement: src.agreement, page: s.page, quote: s.quote });
  }
  return { found: true, answer: parsed.answer, sources };
}
export function verifyOffer(raw: ReturnType<typeof parseOfferReply>, covers: readonly string[], m: Material) {
  const findings: { event: string; state: string; agreement: string; documentId: string; name: string; page: number; quote: string }[] = [], seen = new Set<string>(); let dropped = 0;
  for (const r of raw) {
    const src = covers.includes(r.item) ? check(m, r.doc, r.page, r.quote) : null;
    // The quote must also say the state claimed: "not covered" wording for excluded, "covered" wording for covered.
    if (!src || !valuePresent({ field: r.item, value: r.state } as FactT, r.quote)) { dropped++; continue; }
    const key = `${r.item}|${src.documentId}|${r.page}|${r.quote}`; if (seen.has(key)) continue; seen.add(key);
    findings.push({ event: r.item, state: r.state, agreement: src.agreement, documentId: src.documentId, name: src.title, page: r.page, quote: r.quote });
  }
  return { findings, notFound: covers.filter(c => !findings.some(f => f.event === c)), dropped };
}
