// Own key AI for the public edition (Stage 4). Loaded only after the person switches it on in
// Backup and privacy with their own Anthropic key. Documents are read in this browser; the text of
// the chosen pages goes only to api.anthropic.com, with the person's key, and nowhere else. Every
// answer passes the same quote checks as the private edition before it is shown or saved.
import { londonDateAt, reviewFact, resolveCurrentVersion, CoverageEvents, Category, FieldRegistry, type Fact } from "@coverlens/core";
import {
  makeProvider, pricingFor, AI_SERVICES, costMicroUsd, estimateMicroUsd, microUsdToPence, type Provider, type AiKind,
  buildPrompt, parseReply, buildDetectPrompt, parseDetectReply, buildAskPrompt, parseAskReply, buildOfferPrompt, parseOfferReply,
} from "@coverlens/core/ai";
import type { AiClient, DetectResult } from "../App";
import type { Store } from "../store";
import { agreementStatus, type Snapshot } from "../model";
import { verifyDetect, proposalsFrom, proposalView, houseRecords, materialChars, refusal, verifyAsk, verifyOffer, type Material, type Proposal } from "./checks";
import { readSpend, addSpend } from "./ownkeySettings";

const MAX_PAGES = 150, MAX_CHARS = 600_000, DETECT_PAGES = 30, MAX_OUTPUT = 8000, ASK_OUTPUT = 4000, OFFER_OUTPUT = 6000;
const label = (id: string) => FieldRegistry[id]?.label ?? id;

/** Page by page text, read in this browser. Text PDFs and plain text only. */
export async function pageTexts(blob: Blob, mime: string, o: { firstPages?: number } = {}): Promise<string[]> {
  if (mime === "text/plain") return [(await blob.text()).slice(0, MAX_CHARS)];
  if (mime !== "application/pdf") throw new Error("Only PDF and text documents can be read (photos need text recognition, which comes later)");
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).href;
  const task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), disableFontFace: true, useSystemFonts: false, disableAutoFetch: true, disableStream: true });
  const doc = await task.promise;
  try {
    if (!o.firstPages && doc.numPages > MAX_PAGES) throw new Error(`This document has ${doc.numPages} pages; the limit is ${MAX_PAGES}`);
    const last = o.firstPages ? Math.min(doc.numPages, o.firstPages) : doc.numPages;
    const pages: string[] = []; let total = 0;
    for (let i = 1; i <= last; i++) {
      const content = await (await doc.getPage(i)).getTextContent();
      let text = "";
      for (const item of content.items as { str?: string; hasEOL?: boolean }[]) text += (item.str ?? "") + (item.hasEOL ? "\n" : " ");
      total += text.length;
      if (total > MAX_CHARS) { if (o.firstPages) break; throw new Error("This document has too much text to read at once"); }
      pages.push(text.trim());
    }
    if (pages.every(p => !p)) throw new Error("No text found: this looks like a scanned document, which needs text recognition (a later step)");
    return pages;
  } finally { await task.destroy(); }
}

export type OwnKeyOptions = { kind?: AiKind; key: string; model?: string; baseUrl?: string; capPence: number; provider?: Provider; now?: () => number };

export function makeOwnKeyAi(store: Store, o: OwnKeyOptions): AiClient & { keepsUploads: false } {
  const kind = o.kind ?? "anthropic", local = kind === "local";
  const provider = o.provider ?? makeProvider({ kind, key: o.key, model: o.model || AI_SERVICES[kind].model, ...(o.baseUrl ? { baseUrl: o.baseUrl } : {}) });
  const now = () => o.now?.() ?? Date.now(), today = () => londonDateAt(now()), month = () => today().slice(0, 7);
  // A model on this computer costs nothing, so the monthly limit does not apply to it.
  const pricing = pricingFor(kind);
  const spentPence = () => microUsdToPence(pricing, readSpend(month()));
  const guard = (chars: number, maxOutput: number) => {
    if (!local && microUsdToPence(pricing, readSpend(month()) + estimateMicroUsd(pricing, chars, maxOutput)) > o.capPence)
      throw new Error(`This month's AI limit of ${(o.capPence / 100).toFixed(2)} pounds would be passed. Change it in Backup and privacy, or wait until next month.`);
  };
  const call = async (system: string, user: string, maxOutput: number) => {
    const r = await provider.complete(system, user, maxOutput);
    const micro = r.costMicroUsd ?? costMicroUsd(pricing, r.inputTokens, r.outputTokens);
    addSpend(month(), micro);
    return { text: r.text, costPence: microUsdToPence(pricing, micro) };
  };
  // Page text kept in memory for this visit, so a document is read from the file once.
  const texts = new Map<string, string[]>();
  const docPages = async (s: Snapshot, id: string) => {
    const hit = texts.get(id); if (hit) return hit;
    const d = s.documents.find(x => x.id === id); if (!d) throw new Error("Document not found");
    const blob = await store.getFile(id); if (!blob) throw new Error("The file is missing from this browser");
    const pages = await pageTexts(blob, d.mime); texts.set(id, pages); return pages;
  };
  // Reads not yet confirmed, for this visit.
  const pending = new Map<string, { documentId: string; agreementId: string; versionId: string; title: string; proposals: Proposal[] }>();

  async function gather(pick: (s: Snapshot, agreementId: string) => boolean, includeSensitive: boolean): Promise<Material & { snap: Snapshot }> {
    const snap = await store.load();
    const { records, kept, skipped } = houseRecords(snap, snap.agreements.filter(a => pick(snap, a.id)).map(a => a.id), includeSensitive, today());
    const keptIds = new Set(kept.map(a => a.id)), sources: Material["sources"] = [];
    for (const d of snap.documents.filter(x => keptIds.has(x.agreementId) && x.mime !== "image/png" && x.mime !== "image/jpeg"))
      sources.push({ documentId: d.id, title: d.name, agreement: snap.agreements.find(a => a.id === d.agreementId)!.name, pages: await docPages(snap, d.id) });
    return { records, recordAgreements: kept.map(a => a.name), sources, skipped, chars: materialChars({ records, sources }), snap };
  }
  const stop = (m: Material) => { const r = refusal(m); if (r) throw Object.assign(new Error(r.error), { skipped: r.skipped }); };

  return {
    keepsUploads: false,
    status: async () => ({ enabled: true, spentPence: spentPence(), capPence: local ? 0 : o.capPence, model: `${AI_SERVICES[kind].label.replace(/ \(.*\)$/, "")}, ${provider.model}` }),

    async detect(files) {
      const docs: string[][] = [];
      for (const f of files) docs.push(await pageTexts(f.blob, f.blob.type || "application/pdf", { firstPages: DETECT_PAGES }));
      const chars = docs.flat().reduce((n, p) => n + p.length, 0);
      if (chars > MAX_CHARS) throw new Error("These documents are too long to read together. Try fewer at a time.");
      guard(chars, 4000);
      const { system, user } = buildDetectPrompt(docs, Category.options);
      const r = await call(system, user, 4000);
      let parsed: ReturnType<typeof parseDetectReply>;
      try { parsed = parseDetectReply(r.text); } catch { throw new Error("The AI reply was not in the expected form. Fill in the details yourself."); }
      const ids = files.map(f => f.id);
      for (const [i, id] of ids.entries()) if (docs[i]!.length < DETECT_PAGES) texts.set(id, docs[i]!);
      const { fields, others, dropped } = verifyDetect(parsed, docs, ids);
      return { costPence: r.costPence, dropped, fields, others } as DetectResult;
    },
    async discard() { /* nothing is stored before the person saves */ },

    async extract(documentId, agreementId, includeSensitive) {
      const s = await store.load(), d = s.documents.find(x => x.id === documentId && x.agreementId === agreementId), a = s.agreements.find(x => x.id === agreementId);
      if (!d || !a) throw new Error("Document not found");
      if ((a.category === "health" || a.category === "life") && !includeSensitive) throw new Error("This agreement may include medical details. Confirm that it may be sent to the AI.");
      const cur = resolveCurrentVersion(s.versions, a.id, today());
      const version = cur.state === "current" ? cur.version : s.versions.find(v => v.agreementId === a.id && v.status === "proposed");
      if (!version) throw new Error("This agreement has no version in force or quote to attach facts to");
      const pages = await docPages(s, documentId);
      guard(pages.reduce((n, p) => n + p.length, 0), MAX_OUTPUT);
      const { system, user } = buildPrompt(pages);
      const r = await call(system, user, MAX_OUTPUT);
      let raw: ReturnType<typeof parseReply>;
      try { raw = parseReply(r.text); } catch { throw new Error("The AI reply was not in the expected form. Nothing was saved."); }
      const proposals = proposalsFrom(raw, documentId, version.id, d.name, pages);
      const id = crypto.getRandomValues(new Uint32Array(2)).join("-");
      pending.set(id, { documentId, agreementId, versionId: version.id, title: d.name, proposals });
      return { id, costPence: r.costPence, proposals: proposals.map(proposalView) };
    },
    async pending() {
      return [...pending.entries()].map(([id, p]) => ({ id, documentId: p.documentId, agreementId: p.agreementId, costPence: 0, proposals: p.proposals.map(proposalView) }));
    },
    // The same review rules as the private edition: each ticked finding is checked again.
    async confirm(extractionId, accept) {
      const p = pending.get(extractionId); if (!p) throw new Error("This read is no longer available. Read the document again.");
      pending.delete(extractionId);
      if (!accept.length) return;
      const s = await store.load(), pages = texts.get(p.documentId) ?? await docPages(s, p.documentId);
      const docs = [{ id: p.documentId, versionId: p.versionId, title: p.title, pageCount: pages.length }], rows = pages.map((text, i) => ({ documentId: p.documentId, page: i + 1, text }));
      const confirmed: Fact[] = [];
      for (const x of p.proposals) if (accept.includes(x.fact.id)) {
        try { confirmed.push(reviewFact(x.fact, "confirmed", "me", today(), docs, rows, true)); }
        catch (e) { throw new Error(`Cannot confirm ${label(x.fact.field)}: ${(e as Error).message}`); }
      }
      await store.save({ ...s, facts: [...s.facts, ...confirmed] });
    },

    async ask(question, agreementId, includeSensitive) {
      const m = await gather((_s, id) => agreementId === null || id === agreementId, includeSensitive);
      stop(m); guard(m.chars + 2000, ASK_OUTPUT);
      const { system, user } = buildAskPrompt(question, m.records, m.sources);
      const r = await call(system, user, ASK_OUTPUT);
      const base = { costPence: r.costPence, skipped: m.skipped };
      let parsed: ReturnType<typeof parseAskReply>;
      try { parsed = parseAskReply(r.text); } catch { return { ...base, found: false, reason: "unreadable" } as never; }
      return { ...base, ...verifyAsk(parsed, m) } as never;
    },
    async offerCheck(subjectId, covers, includeSensitive) {
      const items = covers.filter(c => CoverageEvents.includes(c));
      const m = await gather((s, id) => agreementStatus(s, id, today()).status === "in_force", includeSensitive);
      stop(m); guard(m.chars + 2000, OFFER_OUTPUT);
      const subject = m.snap.subjects.find(x => x.id === subjectId)?.label ?? "the household";
      const { system, user } = buildOfferPrompt(items.map(id => ({ id, label: label(id) })), subject, m.records, m.sources);
      const r = await call(system, user, OFFER_OUTPUT);
      let raw: ReturnType<typeof parseOfferReply>;
      try { raw = parseOfferReply(r.text); } catch { throw new Error("The AI reply was not in the expected form. Nothing was saved."); }
      return { costPence: r.costPence, skipped: m.skipped, ...verifyOffer(raw, items, m) } as never;
    },
  };
}
