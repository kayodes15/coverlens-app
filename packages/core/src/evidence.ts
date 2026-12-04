import { CivilDate, Document, Evidence, Fact, Id } from "./models.js";
import type { z } from "zod";

type Doc = z.infer<typeof Document>;
type PageText = { documentId: string; page: number; text: string };
// "quote_found" means the words are on the page. It is not proof of meaning (H1).
export type EvidenceCheck = "quote_found" | "quote_too_short" | "missing_document" | "wrong_version" | "page_out_of_range" | "page_unavailable" | "quote_not_found" | "ambiguous_document" | "ambiguous_page";
export const MIN_QUOTE_CHARS = 20, MIN_QUOTE_WORDS = 4;

// L2: fold PDF artefacts (ligatures, curly quotes, hyphenated line breaks) but still match literally.
export const normalizeText = (s: string) => s.normalize("NFKC").replace(/(\p{L})-\s*\r?\n\s*(?=\p{L})/gu, "$1")
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/gu, " ").trim();

export function checkEvidence(e: z.infer<typeof Evidence>, versionId: string, docs: readonly Doc[], pages: readonly PageText[]): EvidenceCheck {
  const source = Evidence.parse(e), matches = docs.filter(d => d.id === source.documentId);
  if (!matches.length) return "missing_document";
  if (matches.length !== 1) return "ambiguous_document";
  const doc = Document.parse(matches[0]);
  if (doc.versionId !== Id.parse(versionId)) return "wrong_version";
  if (source.page > doc.pageCount) return "page_out_of_range";
  const available = pages.filter(p => p.documentId === doc.id && p.page === source.page);
  if (!available.length) return "page_unavailable";
  if (available.length !== 1) return "ambiguous_page";
  const quote = normalizeText(source.quote);
  // Labels with a date or amount are short in tables ("Start Date: 18/01/2026", "Claim excess £0.00");
  // they need at least three words. Wording without numbers keeps the usual minimum.
  const words = quote.split(" ").length, labelled = /\d/.test(quote) || /[:✓]/.test(quote);
  if (labelled ? quote.length < 12 || words < 3 : quote.length < MIN_QUOTE_CHARS || words < MIN_QUOTE_WORDS) return "quote_too_short";
  return normalizeText(available[0]!.text).includes(quote) ? "quote_found" : "quote_not_found";
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
// Does the quote state the value? Money, numbers, dates and coverage words are checked;
// other text values rely on the reviewer. A check, not semantic proof.
export function valuePresent(f: z.infer<typeof Fact>, quote: string): boolean {
  const q = normalizeText(quote).toLowerCase();
  if (typeof f.value === "number") {
    if (f.field.endsWith("_pence"))
      return [...q.matchAll(/£\s*([\d,]+)(?:\.(\d{1,2}))?(?![\d.,]*\d)/g)].some(m => BigInt(m[1]!.replace(/,/g, "")) * 100n + BigInt((m[2] ?? "").padEnd(2, "0")) === BigInt(f.value as number));
    return (q.match(/-?\d+(?:\.\d+)?/g) ?? []).some(n => Number(n) === f.value);
  }
  if (typeof f.value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(f.value)) {
    const [y, m, d] = f.value.split("-") as [string, string, string], month = MONTHS[Number(m) - 1]!;
    // Dates are written many ways: 2025-07-22, 22/07/2025, 22/7/2025, 22.7.25, 22 Jul 2025, 22nd July 2025.
    const dn = Number(d), mn = Number(m), yy = y.slice(2);
    const numeric = new RegExp(`(?<![\\d])0?${dn}\\s*[/.\\-]\\s*0?${mn}\\s*[/.\\-]\\s*(?:${y}|${yy})(?![\\d])`);
    const short = month.slice(0, 3) + (mn === 9 ? "t?" : "");
    const words = new RegExp(`(?<![\\d])0?${dn}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${month}|${short})\\.?,?\\s+${y}(?![\\d])`);
    return q.includes(f.value) || numeric.test(q) || words.test(q);
  }
  const negated = /\b(?:not|never|no longer|isn't|is not|are not|aren't)\s+(?:be\s+)?(?:covered|included|insured)\b|\bexcluded\b|\bexclusions?\b|\bwe (?:will|do) not (?:pay|cover)\b|\bn(?:o|')t cover\b|\bno cover\b/;
  // A life plan's own name states its death cover: "Life Cover Age 90 £350,000.00", "death benefit".
  const deathWords = f.field === "death" && /\blife (?:cover|insurance|assurance)\b|\bdeath benefit\b|\bon (?:your )?death\b|\bif you die\b|\bterminal illness\b/.test(q);
  if (f.value === "covered") return (/\b(?:covered|included|includes|insured|we will pay)\b|✓/.test(q) || deathWords) && !negated.test(q);
  if (f.value === "excluded") return negated.test(q);
  return true;
}

export function reviewFact(input: z.infer<typeof Fact>, decision: "confirmed" | "rejected", reviewer: string, date: string, docs: readonly Doc[], pages: readonly PageText[], meaningConfirmed = false, rejectionReason?: string): z.infer<typeof Fact> {
  const fact = Fact.parse(input);
  if (fact.verification !== "unconfirmed") throw new Error("Fact already reviewed; create a new revision");
  const stamp = { reviewedBy: Id.parse(reviewer), reviewedOn: CivilDate.parse(date) };
  if (decision === "rejected") return Fact.parse({ ...fact, verification: "rejected", ...stamp, ...(rejectionReason ? { rejectionReason } : {}) });
  if (fact.origin === "ai") {
    if (!meaningConfirmed) throw new Error("A person must confirm the meaning, not only the words");
    if (!fact.evidence.length || fact.evidence.some(e => checkEvidence(e, fact.versionId, docs, pages) !== "quote_found")) throw new Error("AI evidence is not grounded");
    if (!fact.evidence.some(e => valuePresent(fact, e.quote))) throw new Error("No quote states this value");
    return Fact.parse({ ...fact, verification: "confirmed", ...stamp, grounding: "quote_found", meaningConfirmed: true });
  }
  return Fact.parse({ ...fact, verification: "confirmed", ...stamp });
}
