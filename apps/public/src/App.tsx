import React, { useEffect, useMemo, useState } from "react";
import {
  Category, CoverageEvents, transitionVersion, supersede, validateVersionTimeline, compareCosts, firstBreakEven,
  indexationYears, lastNoticeDay, coolingOffEnd, addDays, addMonths, type AgreementVersion as Version,
} from "@coverlens/core";
import {
  type Snapshot, emptySnapshot, parsePounds, gbp, prettyDate, agreementStatus, annualPence, totals, upcoming, coverageLabel,
  eventsInUse, grid, coverageChecks, setCoverage, checkOffer, daysUntil, roundDiv, ALLOWED_MIME, MAX_FILE_BYTES, type Status, type OfferInput,
  PersonalSnapshot, Snapshot as PublicSnapshot, findSameAgreement, groupDocuments, normKey, proposeUpdates, applyUpdates, currentVersionOf, type FoundDetails, type Update,
} from "./model";
import { FieldRegistry } from "@coverlens/core";
import { type Store } from "./store";
import { makeBackup, readBackup, isEncrypted } from "./backup";
import { calendarFile } from "./calendar";
import { sampleSnapshot, hasSample, removeSample } from "./sample";

export { randomUUID as uid } from "./uuid";
import { randomUUID as uid } from "./uuid";
import { AI_SERVICES, LOCAL_SERVERS, type AiKind } from "@coverlens/core/ai-services";
const PAGES = [
  ["overview", "Overview"], ["agreements", "Agreements"], ["coverage", "Coverage grid"], ["offer", "Check an offer"], ["ask", "Ask a question"],
  ["calendar", "Calendar"], ["documents", "Documents"], ["history", "Decisions and claims"], ["calculators", "Calculators"], ["backup", "Backup and privacy"], ["about", "About"],
] as const;
type Page = typeof PAGES[number][0];
const CATEGORY_LABEL: Record<string, string> = { car_finance: "car finance", credit_card: "credit card", council_tax: "council tax" };
const catLabel = (c: string) => (CATEGORY_LABEL[c] ?? c).replace(/^./, x => x.toUpperCase());
const STATUS_LABEL: Record<Status, string> = { in_force: "In force", quote: "Quote", ended: "Ended", cancelled: "Cancelled", not_started: "Starts later", unclear: "Check dates" };
const STATE_LABEL: Record<string, string> = { covered: "Covered", conditional: "Conditional", excluded: "Not covered", unknown: "Unknown" };
const field = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob), a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// Household edition only: reading documents with AI. Every proposal needs a person to confirm it.
export type AiProposal = { id: string; field: string; value: string | number | boolean; page: number; quote: string; check: string; valueFound: boolean };
export type AiClient = {
  status(): Promise<{ enabled: boolean; spentPence: number; capPence: number; model: string }>;
  extract(documentId: string, agreementId: string, includeSensitive: boolean): Promise<{ id: string; proposals: AiProposal[]; costPence: number }>;
  confirm(extractionId: string, accept: string[]): Promise<void>;
  /** False when detect stores nothing (own key AI in the browser): the form stores the files on save. */
  keepsUploads?: boolean;
  /** Reads not yet confirmed, checked again; free to review. */
  pending?(): Promise<{ id: string; documentId: string; agreementId: string; costPence: number; proposals: AiProposal[] }[]>;
  ask(question: string, agreementId: string | null, includeSensitive: boolean): Promise<AskResult>;
  offerCheck(subject: string, covers: string[], includeSensitive: boolean): Promise<OfferAiResult>;
  /** Stores the files in the current space and reads them together as one agreement; they stay only if it is saved. */
  detect(files: { id: string; blob: Blob }[], batch?: string[]): Promise<DetectResult>;
  discard(fileIds: string[]): Promise<void>;
};
export type Found = { value: string | number; fileId: string; page: number; quote: string };
export type OtherFound = { category?: string; name: string; provider?: string; item?: string; reference?: string; amountPence: number; frequency?: string; startDate?: string; endDate?: string; kind?: DocKind; page: number; quote: string; fileId: string };
export type DetectResult = { costPence: number; dropped: number; same?: Record<string, string>; others?: OtherFound[]; fields: Partial<Record<"name" | "provider" | "reference" | "item" | "kind" | "category" | "startDate" | "endDate" | "amountPence" | "frequency", Found>> };
let openAddForm = false;
export type AskSource = { kind: "document"; documentId: string; name: string; agreement: string; page: number; quote: string } | { kind: "record"; agreement: string };
export type AskResult = { costPence: number; skipped: string[] } & ({ found: true; answer: string; sources: AskSource[] } | { found: false; reason: "not_in_documents" | "unchecked" | "unreadable" });
export type OfferAiResult = { costPence: number; skipped: string[]; dropped: number; notFound: string[]; findings: { event: string; state: "covered" | "excluded" | "conditional"; agreement: string; name: string; page: number; quote: string }[] };
type Ctx = { ai?: AiClient; ownKey?: OwnKeyControl; reload: () => Promise<void>; personal: boolean; s: Snapshot; today: string; save: (next: Snapshot) => Promise<void>; store: Store; go: (p: Page) => void; flash: (m: string) => void; run: (fn: () => Promise<void>) => void };

export type OwnKeyService = { kind: AiKind; model: string; baseUrl?: string };
export type OwnKeyControl = { on: boolean; remembered: boolean; capPence: number; service: OwnKeyService | null; switchOn(service: OwnKeyService, key: string, remember: boolean, capPence: number): Promise<void>; switchOff(): void; setCap(pence: number): void };
export function App({ store, today, edition = "public", ai, ownKey }: { store: Store; today: string; edition?: "public" | "personal"; ai?: AiClient; ownKey?: OwnKeyControl }) {
  const personal = edition === "personal";
  const [s, setS] = useState<Snapshot | null>(null);
  const pages = PAGES.filter(p => p[0] !== "ask" || !!ai);
  const [page, setPage] = useState<Page>(() => (pages.some(p => p[0] === location.hash.slice(1)) ? location.hash.slice(1) : "overview") as Page);
  const [error, setError] = useState(""), [message, setMessage] = useState(""), [busy, setBusy] = useState(false), [menu, setMenu] = useState(false);
  useEffect(() => { store.load().then(setS).catch((e: unknown) => { setError(e instanceof Error ? e.message : String(e)); setS(emptySnapshot()); }); }, []);
  useEffect(() => { const h = () => { const p = location.hash.slice(1); if (pages.some(x => x[0] === p)) setPage(p as Page); }; addEventListener("hashchange", h); return () => removeEventListener("hashchange", h); }, []);
  if (!s) return <main className="loading"><p role="status">Opening your local records…</p></main>;
  const go = (p: Page) => { setPage(p); setMenu(false); history.replaceState(null, "", "#" + p); setError(""); setMessage(""); window.scrollTo(0, 0); };
  const save = async (next: Snapshot) => { await store.save(next); setS(next); };
  const flash = (m: string) => { setMessage(m); setError(""); };
  const run = (fn: () => Promise<void>) => { if (busy) return; setBusy(true); setError(""); fn().catch((e: unknown) => setError(e instanceof Error ? e.message.replace(/^\[.*\]$/s, "Please check the values entered") : String(e))).finally(() => setBusy(false)); };
  const ctx: Ctx = { ai, ownKey, reload: async () => setS(await store.load()), personal, s, today, save: async next => { await save(next); }, store, go, flash, run };
  const title = PAGES.find(p => p[0] === page)![1];
  return <div className="shell">
    <a className="skip" href="#main">Skip to content</a>
    <aside className={menu ? "side open" : "side"}>
      <div className="brand"><span className="logo" aria-hidden="true"><svg viewBox="0 0 64 64"><circle cx="29" cy="29" r="17" fill="none" stroke="#28d89b" strokeWidth="5" /><path d="M42 42l10 10" stroke="#28d89b" strokeWidth="5" strokeLinecap="round" /><path d="M21 29l6 6 11-12" fill="none" stroke="#aef5d5" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" /></svg></span><div><strong>CoverLens</strong><small>See beyond the small print</small></div>
        <button className="menu" aria-expanded={menu} aria-controls="nav" onClick={() => setMenu(!menu)}>Menu</button></div>
      <nav id="nav" aria-label="Main">{pages.map(([id, label]) => <a key={id} href={"#" + id} aria-current={page === id ? "page" : undefined} onClick={(e: React.MouseEvent) => { e.preventDefault(); go(id); }}>{label}</a>)}</nav>
      <div className="device">
        <strong><Lock /> {personal ? "On your home server" : store.persistent ? "On this device only" : "Not being saved"}</strong>
        <p>{personal ? "Stored on your server, documents encrypted. Only you can see your records." : ownKey?.on ? "AI is on: only the documents you choose to read go to the AI service you picked, with your key." : store.persistent ? "Your records stay in this browser. Nothing is sent to CoverLens. AI is off unless you switch it on." : "This browser blocked local storage. Export a backup before you close the page."}</p>
        <p className="muted">{s.settings.lastBackupOn ? "Last backup " + prettyDate(s.settings.lastBackupOn) : "No backup exported yet"}</p>
        <button className="secondary" onClick={() => go("backup")}>Export backup</button>
      </div>
    </aside>
    <main id="main" tabIndex={-1}>
      <h1>{title}</h1>
      {(window as unknown as { __COVERLENS_PREVIEW__?: boolean }).__COVERLENS_PREVIEW__ && <p className="alert preview">Preview copy. It works like the real app, but this preview window blocks downloads, so backups, calendar files and document downloads only work in the released app. {store.persistent ? "Your entries stay in this browser." : "This window does not keep entries after you close it."}</p>}
      {hasSample(s) && <div className="alert sample" role="note"><p><strong>This is sample data.</strong> A made up household to show how CoverLens works. Every item ends in "(sample)"; none of it is yours.</p>
        <ConfirmButton className="secondary" label="Remove the sample" confirmLabel="Click again to remove the sample" onConfirm={() => run(async () => { await save(removeSample(s)); go("overview"); flash("Sample removed. Add your own agreements to start."); })} /></div>}
      {error && <p role="alert" className="alert error">{error}</p>}
      {message && <p role="status" className="alert ok">{message}</p>}
      <fieldset className="page" disabled={busy}>
        {page === "overview" && <Overview {...ctx} />}
        {page === "agreements" && <Agreements {...ctx} />}
        {page === "coverage" && <CoverageGrid {...ctx} />}
        {page === "offer" && <OfferCheck {...ctx} />}
        {page === "ask" && ai && <Ask {...ctx} ai={ai} />}
        {page === "calendar" && <Calendar {...ctx} />}
        {page === "documents" && <Documents {...ctx} />}
        {page === "about" && <About {...ctx} />}
        {page === "history" && <History {...ctx} />}
        {page === "calculators" && <Calculators {...ctx} />}
        {page === "backup" && <Backup {...ctx} />}
      </fieldset>
      <footer>CoverLens shows what your agreements say and what you have entered. It is information, not financial advice, and it never tells you to buy, cancel or switch. {personal ? "Private edition, on your home server." : "No account and no tracking. AI only if you switch it on with your own key."}<br />Made by Samuel Aikulola and Bilkisu Ibrahim, the team behind CostLens.</footer>
    </main>
  </div>;
}

// Two step confirmation inside the page (native confirm dialogs are blocked in some frames
// and easy to click through). The second click within 6 seconds performs the action.
function ConfirmButton({ label, confirmLabel, onConfirm, className = "danger" }: { label: string; confirmLabel: string; onConfirm: () => void; className?: string }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (!armed) return; const t = setTimeout(() => setArmed(false), 6000); return () => clearTimeout(t); }, [armed]);
  return <button type="button" className={className + (armed ? " armed" : "")} aria-live="polite" onClick={() => { if (armed) { setArmed(false); onConfirm(); } else setArmed(true); }}>{armed ? confirmLabel : label}</button>;
}
function Lock() { return <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>; }
const nameOf = (s: Snapshot, id?: string) => s.agreements.find(a => a.id === id)?.name ?? "";
const subjectOf = (s: Snapshot, id?: string) => s.subjects.find(x => x.id === id)?.label ?? "Not recorded";

// ---------------- Overview ----------------
function Overview({ s, today, go, save, flash, run, personal }: Ctx) {
  const t = totals(s, today), soon = upcoming(s, today).filter(e => daysUntil(today, e.date) <= 90).slice(0, 6), checks = coverageChecks(s, today);
  if (!s.agreements.length) return <section className="empty card">
    <h2>Start with what you already pay for</h2>
    <p><strong>Track what you pay, what is covered and when each agreement renews or needs notice.</strong></p>
    <p>Add your insurance, contracts and subscriptions, or try CoverLens with a made up household first. {personal ? "Everything is stored on your home server." : "Your records stay in this browser by default. If you switch on cloud AI and read a document, its text goes to the AI service you choose."} Renewal reminders come from your own calendar: export the dates from Calendar.</p>
    <div className="row"><button onClick={() => { openAddForm = true; go("agreements"); }}>Add an agreement</button>
      <button className="secondary" onClick={() => run(async () => { await save(sampleSnapshot(today)); flash("Sample household loaded. Remove it any time with the Remove the sample button."); })}>Try with sample data</button></div>
  </section>;
  return <>
    <div className="stats">
      <Stat label="Monthly commitments" value={gbp(t.monthlyPence)} note={`From ${t.regularCount} regular ${t.regularCount === 1 ? "payment" : "payments"}${t.unknownCount ? ` · ${t.unknownCount} without a price` : ""}`} />
      <Stat label="Annual commitments" value={gbp(t.annualPence)} />
      <Stat label="One off payments" value={gbp(t.oneOffPence)} note={t.oneOffCount ? `${t.oneOffCount} paid once, not in the monthly total` : "None in force"} />
      <Stat label="Agreements" value={String(t.total)} note={agreementsNote(t.byStatus)} />
      <Stat label="Dates in the next 60 days" value={String(upcoming(s, today).filter(e => daysUntil(today, e.date) <= 60 && e.state !== "overdue").length)} />
    </div>
    <div className="two">
      <section className="card"><div className="head"><h2>Coming up</h2><button className="link" onClick={() => go("calendar")}>Calendar</button></div>
        {soon.length ? <ul className="list">{soon.map(e => <li key={e.id}><div><strong>{e.label}</strong><small>{prettyDate(e.date)}{e.detail ? " · " + e.detail : ""}</small></div><span className={"due " + e.state}>{e.state === "overdue" ? "Overdue" : e.state === "today" ? "Today" : daysUntil(today, e.date) + " days"}</span></li>)}</ul> : <p className="muted">Nothing in the next 90 days.</p>}
      </section>
      <section className="card"><div className="head"><h2>Coverage checks</h2><button className="link" onClick={() => go("coverage")}>Coverage grid</button></div>
        {checks.overlaps.map(o => <div key={o.event} className="flag amber"><strong>Possible duplicate</strong><p>{coverageLabel(o.event)} for {o.who.join(", ")}: {o.agreements.join(" and ")}.</p></div>)}
        {checks.gaps.map(g => <div key={g.event} className="flag rose"><strong>Not covered by anything you hold</strong><p>{coverageLabel(g.event)}: every agreement you marked says not covered.</p></div>)}
        {checks.unverified.length > 0 && <div className="flag grey"><strong>Needs checking</strong><p>{checks.unverified.map(u => coverageLabel(u.event)).join(", ")}: not marked for every agreement, or marked unknown, so CoverLens assumes nothing.</p></div>}
        {!checks.overlaps.length && !checks.gaps.length && !checks.unverified.length && <p className="muted">Mark what each agreement covers in the coverage grid to see duplicates and gaps.</p>}
      </section>
    </div>
    <p className="muted small">Duplicates and gaps are prompts to read the small print, not conclusions about any claim.</p>
  </>;
}
// Where every agreement sits, so the count adds up to all of them. Totals use only those in force.
const STATUS_WORDS: [string, string][] = [["in_force", "in force"], ["unclear", "need dates checked"], ["not_started", "not started yet"], ["quote", "quotes"], ["ended", "ended"], ["cancelled", "cancelled"]];
function agreementsNote(by: Record<string, number>): string {
  const parts = STATUS_WORDS.filter(([k]) => by[k]).map(([k, w]) => `${by[k]} ${w}`);
  return parts.join(" · ") + (parts.length > 1 ? ". Totals count those in force" : "");
}
function Stat({ label, value, note }: { label: string; value: string; note?: string }) { return <div className="card stat"><small>{label}</small><b>{value}</b>{note && <span className="muted small">{note}</span>}</div>; }

// ---------------- Agreements ----------------
type Chosen = { id: string; file: File; mime: string };
type DocKind = "policy" | "quote" | "application";
// Changes a new document would make to an agreement already recorded, each with its page and words.
function UpdateList({ ups, picks, setPick, fileName }: { ups: Update[]; picks: Record<string, boolean>; setPick: (k: string, v: boolean) => void; fileName: (id: string) => string }) {
  if (!ups.length) return <p className="muted small">Nothing in these documents differs from what you have.</p>;
  return <div className="updates"><p className="small"><strong>Also update it from these documents?</strong> Empty details are ticked; changes to what you have wait for your tick.</p>
    <ul className="list">{ups.map(u => <li key={u.key}><label className="check"><input type="checkbox" checked={picks[u.key] ?? u.tick} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setPick(u.key, e.target.checked)} />
      <span><strong>{u.label}:</strong> {u.from} → {u.to}<small className="found">{fileName(u.source.fileId)}, page {u.source.page}: “{u.source.quote}”</small></span></label></li>)}</ul></div>;
}
const chosenUpdates = (ups: Update[], picks: Record<string, boolean>) => ups.filter(u => picks[u.key] ?? u.tick);
const foundOf = (f: DetectResult["fields"] | undefined): FoundDetails => { const o: FoundDetails = {};
  for (const k of ["reference", "startDate", "endDate", "amountPence", "frequency", "kind"] as const) if (f?.[k]) o[k] = f[k]; return o; };
// "CAMERA, CAMERA SYSTEM or ACCESSORY from £100 to £149.99" reads better in sentence case.
const tidyItem = (x: string) => x.replace(/\b[A-Z][A-Z]+\b/g, w => w === "UK" || w === "TV" ? w : w.toLowerCase()).replace(/^\p{Ll}/u, c => c.toUpperCase());
type Group = { id: string; files: string[]; from?: { fileId: string; page: number; quote: string }; include: boolean; useExisting: string | null; found: FoundDetails; picks: Record<string, boolean>; v: { quote: boolean; item: string; name: string; provider: string; reference: string; category: string; price: string; frequency: string; start: string; end: string } };
// Several documents, possibly for several different policies: each is read on its own, then they are
// sorted into agreements (same policy number, or same provider and type). Every agreement is shown
// for review; nothing is saved until "Save all", and a match with an existing agreement is offered.
// How often a price is paid, from the words around it; empty when they do not say.
function freqFromWords(q?: string): string {
  const t = (q ?? "").toLowerCase();
  if (/one[- ]?off|single payment|paid once|total fee|total cost|in total|upfront/.test(t)) return "one-off";
  if (/a month|per month|monthly|\/ ?month|pcm/.test(t)) return "monthly";
  if (/a year|per year|annual|yearly|per annum|p\.a\./.test(t)) return "annual";
  if (/quarter/.test(t)) return "quarterly";
  if (/week/.test(t)) return "weekly";
  return "";
}
// Other agreements found inside documents (a device plan beside an airtime plan), once each.
function extraGroups(found: readonly OtherFound[]): Group[] {
  const seen = new Set<string>();
  return found.filter(o => { const k = normKey(o.name) + ":" + o.amountPence; if (seen.has(k)) return false; seen.add(k); return true; }).map(o => ({
    id: uid(), files: [], from: { fileId: o.fileId, page: o.page, quote: o.quote }, include: true, useExisting: null, found: {}, picks: {},
    v: { quote: o.kind === "quote" || o.kind === "application", item: o.item ? tidyItem(o.item) : "", name: (o.item && !normKey(o.name).includes(normKey(o.item)) ? `${o.name} (${tidyItem(o.item)})` : o.name).slice(0, 200), provider: o.provider ?? "", reference: o.reference ?? "", category: o.category ?? "other",
      price: (o.amountPence / 100).toFixed(2), frequency: o.frequency ?? freqFromWords(o.quote), start: o.startDate ?? "", end: o.endDate ?? "" } }));
}
function BulkAdd({ s, today, ai, store, save, flash, run, done }: { s: Snapshot; today: string; ai: AiClient; store: Store; save: Ctx["save"]; flash: Ctx["flash"]; run: Ctx["run"]; done: () => void }) {
  const [files, setFiles] = useState<Chosen[]>([]), [uploaded, setUploaded] = useState<string[]>([]), [groups, setGroups] = useState<Group[] | null>(null);
  const [progress, setProgress] = useState(""), [notes, setNotes] = useState<Record<string, string>>({}), [aiOn, setAiOn] = useState<boolean | null>(null);
  const [skipped, setSkipped] = useState<{ name: string; why: string }[]>([]);
  useEffect(() => { ai.status().then(x => setAiOn(x.enabled)).catch(() => setAiOn(false)); }, [ai]);
  const mimeOf = (f: File) => (ALLOWED_MIME as readonly string[]).includes(f.type) ? f.type : f.name.toLowerCase().endsWith(".txt") ? "text/plain" : null;
  const fileName = (id: string) => files.find(f => f.id === id)?.file.name ?? "";
  const choose = (e: React.ChangeEvent<HTMLInputElement>) => { const picked = [...(e.target.files ?? [])]; e.target.value = ""; run(async () => {
    for (const f of picked) { if (f.size > MAX_FILE_BYTES) throw new Error(`${f.name}: files can be up to 10 MB`); if (!mimeOf(f)) throw new Error(`${f.name}: use a PDF, PNG, JPEG or text file`); }
    if (files.length + picked.length > 20) throw new Error("Up to 20 documents at a time");
    setFiles([...files, ...picked.map(file => ({ id: uid(), file, mime: mimeOf(file)! }))]);
  }); };
  const cancel = () => { if (uploaded.length) ai.discard(uploaded).catch(() => undefined); done(); };
  const read = () => run(async () => {
    const results: { fileId: string; r?: DetectResult }[] = [], up: string[] = [], note: Record<string, string> = {};
    let i = 0;
    for (const f of files) {
      i++; setProgress(`Reading ${i} of ${files.length}: ${f.file.name}`);
      if (f.mime.startsWith("image/")) { results.push({ fileId: f.id }); note[f.id] = "photo, not read"; continue; }
      try { const r = await ai.detect([{ id: f.id, blob: new Blob([f.file], { type: f.mime }) }], [...up]); results.push({ fileId: f.id, r }); if (ai.keepsUploads !== false) up.push(f.id); }
      catch (e) {
        // Only the monthly spending cap stops the batch; any other problem skips just this file.
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.includes("month's AI limit")) { setProgress(""); setUploaded(up); throw e; }
        results.push({ fileId: f.id }); note[f.id] = "could not be read: " + msg;
      }
    }
    setProgress("");
    // Identical files: a copy of a document already stored, or of one earlier in this batch, is skipped.
    const dupes: Record<string, string> = {};
    for (const x of results) { const other = x.r?.same?.[x.fileId]; if (!other) continue;
      const stored = s.documents.find(d => d.id === other), earlier = files.find(f => f.id === other);
      dupes[x.fileId] = stored ? `already stored with ${s.agreements.find(a => a.id === stored.agreementId)?.name ?? "an agreement"}` : earlier ? `same file as ${earlier.file.name}` : "already stored"; }
    const skip = Object.keys(dupes);
    if (skip.length) await ai.discard(skip.filter(id => up.includes(id))).catch(() => undefined);
    setSkipped(skip.map(id => ({ name: files.find(f => f.id === id)!.file.name, why: dupes[id]! })));
    setFiles(fs => fs.filter(f => !skip.includes(f.id)));
    setUploaded(up.filter(id => !skip.includes(id))); setNotes(note);
    const kept = results.filter(x => !skip.includes(x.fileId));
    const val = (id: string, k: keyof DetectResult["fields"]) => results.find(x => x.fileId === id)?.r?.fields[k]?.value;
    for (const x of kept) { const item = val(x.fileId, "item"); if (item) note[x.fileId] = `covers ${tidyItem(String(item))}` + (note[x.fileId] ? ` · ${note[x.fileId]}` : ""); }
    const sortedAll = groupDocuments(kept.map(x => ({ fileId: x.fileId, name: val(x.fileId, "name") as string, provider: val(x.fileId, "provider") as string, reference: val(x.fileId, "reference") as string, category: val(x.fileId, "category") as string, item: val(x.fileId, "item") as string, kind: val(x.fileId, "kind") as DocKind,
      fileName: files.find(f => f.id === x.fileId)?.file.name, amountPence: val(x.fileId, "amountPence") as number, frequency: val(x.fileId, "frequency") as string })));
    const sorted = sortedAll.groups;
    for (const id of sortedAll.joined) note[id] = "joined by provider: no policy number of its own" + (note[id] ? ` · ${note[id]}` : "");
    for (const x of kept) { const k = val(x.fileId, "kind"); if (k === "quote" || k === "application") note[x.fileId] = (k === "quote" ? "a quote" : "an application, before cover starts") + (note[x.fileId] ? ` · ${note[x.fileId]}` : ""); }
    setGroups(sorted.map(ids => {
      const first = (k: keyof DetectResult["fields"]) => ids.map(id => val(id, k)).find(x => x !== undefined);
      const amount = first("amountPence");
      const item = first("item");
      const itemText = item === undefined ? "" : tidyItem(String(item)), baseName = String(first("name") ?? "");
      const prov = String(first("provider") ?? ""), cat = String(first("category") ?? "");
      // Name plans after what they cover, so several plans from one provider stay distinct.
      const named = (itemText && baseName && !normKey(baseName).includes(normKey(itemText)) ? `${baseName} (${itemText})` : baseName || itemText || (prov ? `${prov}${cat ? ` ${catLabel(cat).toLowerCase()}` : ""}` : "")).slice(0, 200);
      // A group made only of quotes or applications is saved as a quote, not as cover in force.
      const kinds = ids.map(id => val(id, "kind")).filter(Boolean);
      const quoteOnly = kinds.length > 0 && !kinds.includes("policy");
      const v = { quote: quoteOnly, item: itemText, name: named, provider: String(first("provider") ?? ""), reference: String(first("reference") ?? ""), category: String(first("category") ?? "other"),
        price: typeof amount === "number" ? (amount / 100).toFixed(2) : "", frequency: String(first("frequency") ?? (typeof amount === "number" ? freqFromWords(ids.map(id => results.find(x => x.fileId === id)?.r?.fields.amountPence?.quote).find(Boolean)) : "monthly")), start: String(first("startDate") ?? ""), end: String(first("endDate") ?? "") };
      const match = v.provider ? findSameAgreement(s, { name: v.name, provider: v.provider, category: v.category, ...(v.reference ? { reference: v.reference } : {}) }) : null;
      const foundG: FoundDetails = {};
      for (const k of ["reference", "startDate", "endDate", "amountPence", "frequency", "kind"] as const) { const src = ids.map(id => results.find(x => x.fileId === id)?.r?.fields[k]).find(Boolean); if (src) foundG[k] = src; }
      return { id: uid(), files: ids, include: true, useExisting: match?.agreement.id ?? null, found: foundG, picks: {}, v } as Group;
    }).concat(extraGroups(kept.flatMap(x => (x.r?.others ?? []).map(o => ({ ...o, category: String(val(x.fileId, "category") ?? "other") }))))));
  });
  const setV = (gid: string, k: keyof Group["v"], value: string) => setGroups(gs => gs!.map(g => g.id === gid ? { ...g, v: { ...g.v, [k]: value } } : g));
  const setG = (gid: string, patch: Partial<Group>) => setGroups(gs => gs!.map(g => g.id === gid ? { ...g, ...patch } : g));
  const move = (fileId: string, to: string) => setGroups(gs => { const next = gs!.map(g => ({ ...g, files: g.files.filter(x => x !== fileId) }));
    if (to === "__new") next.push({ id: uid(), files: [fileId], include: true, useExisting: null, found: {}, picks: {}, v: { quote: false, item: "", name: "", provider: "", reference: "", category: "other", price: "", frequency: "monthly", start: "", end: "" } });
    else next.find(g => g.id === to)!.files.push(fileId);
    return next.filter(g => g.files.length || g.from); });
  const saveAll = () => run(async () => {
    if (!groups) return;
    let next: Snapshot = { ...s, agreements: [...s.agreements], versions: [...s.versions], documents: [...s.documents] };
    let added = 0, attached = 0; const keep = new Set<string>();
    for (const [n, g] of groups.entries()) {
      if (!g.include) continue;
      let agreementId = g.useExisting;
      if (!agreementId) {
        if (!g.v.name.trim() || !g.v.provider.trim()) throw new Error(`Agreement ${n + 1} (${g.files.map(fileName).join(", ")}): enter a name and provider, move its document to another agreement under Belongs to, or untick it`);
        if (g.v.price && !g.v.frequency) throw new Error(`Agreement ${n + 1} (${g.v.name}): choose how often the price is paid. The documents do not say`);
        agreementId = uid(); const vid = uid();
        next.agreements.push({ id: agreementId, name: g.v.name.trim(), provider: g.v.provider.trim(), category: g.v.category as "home", ...(g.v.reference.trim() ? { reference: g.v.reference.trim() } : {}) });
        next.versions.push({ id: vid, agreementId, status: g.v.quote ? "proposed" : g.v.start ? "accepted" : "unknown", ...(s.subjects[0] ? { subject: s.subjects[0].id } : {}), ...(g.v.price ? { amountPence: parsePounds(g.v.price), frequency: g.v.frequency as "monthly" } : {}), ...(g.v.start ? { startDate: g.v.start } : {}), ...(g.v.end ? { endDate: g.v.end } : {}) });
        added++;
      } else { attached++; next = applyUpdates(next, agreementId, chosenUpdates(proposeUpdates(next, agreementId, g.found), g.picks)); next = { ...next, documents: [...next.documents] }; }
      for (const id of g.files) { const f = files.find(x => x.id === id)!; keep.add(id); next.documents.push({ id, agreementId, name: f.file.name.slice(0, 250), mime: f.mime as "application/pdf", size: f.file.size, addedOn: today }); }
    }
    for (const f of files) if (keep.has(f.id) && !uploaded.includes(f.id)) await store.putFile(f.id, new Blob([f.file], { type: f.mime }), next);
    await save(next);
    const unused = uploaded.filter(id => !keep.has(id)); if (unused.length) await ai.discard(unused);
    flash(`${added} ${added === 1 ? "agreement" : "agreements"} added${attached ? `, ${attached} matched to ones you already had` : ""}, with ${keep.size} ${keep.size === 1 ? "document" : "documents"}. To use the cover details in the grid, open Documents and choose Read with AI.`);
    done();
  });
  return <section className="card bulk">
    <h2>Add several from documents</h2>
    {!groups ? <>
      <p>Choose the documents you have, for one policy or many (for example home insurance, life assurance, a phone contract). Each is read, then they are sorted into agreements by policy number, provider and type. You check everything before it is saved.</p>
      {files.length > 0 && <ul className="chosen">{files.map(f => <li key={f.id}><strong>{f.file.name}</strong> <button type="button" className="link" onClick={() => setFiles(files.filter(x => x.id !== f.id))}>Remove</button></li>)}</ul>}
      <label>Documents (PDF, image or text, up to 10 MB each, up to 20)<input type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.txt,application/pdf,image/png,image/jpeg,text/plain" onChange={choose} /></label>
      <p className="muted small">The text of each document is sent to the AI service you chose. Include life or health documents only if you are happy to send them. Photos are kept but not read.</p>
      {progress && <p role="status">{progress}</p>}
      <div className="row"><button type="button" disabled={!files.length || aiOn === false} onClick={read}>Read and sort {files.length || ""} {files.length === 1 ? "document" : "documents"}</button><button type="button" className="secondary" onClick={cancel}>Cancel</button></div>
      {aiOn === false && <p className="muted small">AI is switched off on the server. Use Add agreement and type the details.</p>}
    </> : <>
      <p>{groups.length} {groups.length === 1 ? "agreement" : "agreements"} found in {files.length} {files.length === 1 ? "document" : "documents"}. Check each one, change anything, then save. Documents are only put together when the policy number, or the provider, type and item covered, match: if two belong to one policy, choose it under Belongs to.</p>
      {skipped.length > 0 && <div className="flag amber"><strong>Duplicate documents skipped</strong><ul>{skipped.map((x, i) => <li key={i}>{x.name}: {x.why}</li>)}</ul></div>}
      {groups.map((g, n) => { const existing = g.useExisting ? s.agreements.find(a => a.id === g.useExisting) : undefined;
        const match = findSameAgreement(s, { name: g.v.name, provider: g.v.provider, category: g.v.category, ...(g.v.reference ? { reference: g.v.reference } : {}) });
        return <div key={g.id} className={"card inner group" + (g.include ? "" : " off")}>
          <div className="head"><h3>{n + 1}. {g.v.name || "Not recognised"}{g.v.category ? ` · ${catLabel(g.v.category)}` : ""}</h3><label className="check"><input type="checkbox" checked={g.include} onChange={e => setG(g.id, { include: e.target.checked })} />Include</label></div>
          {g.from && <p className="muted small">A separate agreement set out in {fileName(g.from.fileId)}, page {g.from.page}: “{g.from.quote}”. It is saved without a document of its own.</p>}
          <ul className="list docs">{g.files.map(id => <li key={id}><span>{fileName(id)}{notes[id] ? <small className="muted"> · {notes[id]}</small> : null}</span>
            <label className="inline">Belongs to <select value={g.id} onChange={e => move(id, e.target.value)}>{groups.map((x, m) => <option key={x.id} value={x.id}>{m + 1}. {x.v.name || "Not recognised"}</option>)}<option value="__new">A new agreement</option></select></label></li>)}</ul>
          {(() => { const twin = groups.findIndex(o => o.id !== g.id && o.include && normKey(o.v.provider) === normKey(g.v.provider) && normKey(o.v.name) === normKey(g.v.name) && !(o.v.reference && g.v.reference && normKey(o.v.reference) !== normKey(g.v.reference)));
            return g.include && g.v.provider && twin >= 0 && twin < n ? <p className="flag amber">Looks like the same policy as {twin + 1}. {groups[twin]!.v.name}. If it is, choose it under Belongs to so it is not saved twice.</p> : null; })()}
          {g.include && g.v.item && groups.some(o => o.id !== g.id && o.include && normKey(o.v.item) === normKey(g.v.item)) && <p className="flag amber">Another agreement here also covers {g.v.item}. You may be paying twice for the same thing.</p>}
          {match && <div className="flag amber"><label className="check"><input type="radio" name={"ex-" + g.id} checked={!!existing} onChange={() => setG(g.id, { useExisting: match.agreement.id })} />Add these documents to {match.agreement.name} ({match.agreement.provider}), which you already have</label>
            <label className="check"><input type="radio" name={"ex-" + g.id} checked={!existing} onChange={() => setG(g.id, { useExisting: null })} />It is a different agreement: save as new</label></div>}
          {existing && <UpdateList ups={proposeUpdates(s, existing.id, g.found)} picks={g.picks} setPick={(k, val) => setG(g.id, { picks: { ...g.picks, [k]: val } })} fileName={fileName} />}
          {!existing && <div className="form compact">
            <label>Name<input value={g.v.name} maxLength={200} onChange={e => setV(g.id, "name", e.target.value)} /></label>
            <label>Provider<input value={g.v.provider} maxLength={200} onChange={e => setV(g.id, "provider", e.target.value)} /></label>
            <label>Policy or account number<input value={g.v.reference} maxLength={100} onChange={e => setV(g.id, "reference", e.target.value)} /></label>
            <label>What it covers (type the exact product if you like)<input value={g.v.item} maxLength={200} placeholder="For example: Aqara Camera Hub G3" onChange={e => setV(g.id, "item", e.target.value)} /></label>
            <label className="check"><input type="checkbox" checked={g.v.quote} onChange={e => setG(g.id, { v: { ...g.v, quote: e.target.checked } })} />This is a quote or offer, not cover in place</label>
            <label>Category<select value={g.v.category} onChange={e => setV(g.id, "category", e.target.value)}>{Category.options.map(c => <option key={c} value={c}>{catLabel(c)}</option>)}</select></label>
            <label>Price (£)<input value={g.v.price} inputMode="decimal" onChange={e => setV(g.id, "price", e.target.value)} /></label>
            <label>Paid<select value={g.v.frequency} onChange={e => setV(g.id, "frequency", e.target.value)}>{!g.v.frequency && <option value="">Choose: the documents do not say</option>}<option value="monthly">Monthly</option><option value="annual">Yearly</option><option value="quarterly">Quarterly</option><option value="weekly">Weekly</option><option value="one-off">One off</option></select></label>
            <label>Start date<input type="date" value={g.v.start} onChange={e => setV(g.id, "start", e.target.value)} /></label>
            <label>Current period ends<input type="date" value={g.v.end} onChange={e => setV(g.id, "end", e.target.value)} /></label>
          </div>}
        </div>; })}
      <div className="row"><button type="button" onClick={saveAll}>Save all</button><button type="button" className="secondary" onClick={cancel}>Cancel</button></div>
    </>}
  </section>;
}
type Draft = { name: string; provider: string; category: string; reference?: string; build: (agreementId: string) => Snapshot };
function Agreements({ s, today, store, save, flash, run, ai, personal }: Ctx) {
  const [filter, setFilter] = useState("all"), [adding, setAdding] = useState(() => { const o = openAddForm; openAddForm = false; return o; }), [action, setAction] = useState<{ kind: "renew" | "cancel" | "accept"; version: Version } | null>(null);
  const [files, setFiles] = useState<Chosen[]>([]), [uploaded, setUploaded] = useState(false), [found, setFound] = useState<DetectResult | null>(null), [aiOn, setAiOn] = useState(false), [formKey, setFormKey] = useState(0);
  const [bulk, setBulk] = useState(false), [picks, setPicks] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [dupe, setDupe] = useState<{ draft: Draft; match: NonNullable<ReturnType<typeof findSameAgreement>> } | null>(null);
  useEffect(() => { if (adding && ai) ai.status().then(x => setAiOn(x.enabled)).catch(() => setAiOn(false)); }, [adding, ai]);
  const list = s.agreements.filter(a => filter === "all" || a.category === filter);
  const mimeOf = (f: File) => (ALLOWED_MIME as readonly string[]).includes(f.type) ? f.type : f.name.toLowerCase().endsWith(".txt") ? "text/plain" : null;
  const drop = (ids: string[]) => { if (uploaded && ai && ids.length) ai.discard(ids).catch(() => undefined); };
  const clear = () => { setFiles([]); setUploaded(false); setFound(null); setDupe(null); setPicks({}); setFormKey(k => k + 1); };
  const reset = () => { drop(files.map(f => f.id)); clear(); };
  const close = () => { reset(); setAdding(false); };
  const chooseFiles = (e: React.ChangeEvent<HTMLInputElement>) => { const picked = [...(e.target.files ?? [])]; e.target.value = ""; run(async () => {
    for (const f of picked) { if (f.size > MAX_FILE_BYTES) throw new Error(`${f.name}: files can be up to 10 MB`); if (!mimeOf(f)) throw new Error(`${f.name}: use a PDF, PNG, JPEG or text file`); }
    if (files.length + picked.length > 10) throw new Error(ai && personal ? "This form is for one agreement, up to 10 documents. For many documents or several policies, close this form and use Add several from documents." : "This form is for one agreement, up to 10 documents.");
    drop(files.map(f => f.id)); setUploaded(false); setFound(null);
    setFiles([...files, ...picked.map(file => ({ id: uid(), file, mime: mimeOf(file)! }))]);
  }); };
  const readable = files.filter(f => !f.mime.startsWith("image/"));
  const detect = () => run(async () => {
    if (!ai || !readable.length) return;
    const r = await ai.detect(readable.map(f => ({ id: f.id, blob: new Blob([f.file], { type: f.mime }) })));
    setUploaded(ai.keepsUploads !== false); setFound(r); setFormKey(k => k + 1);
    const n = Object.keys(r.fields).length;
    flash(n ? `Filled in ${n} ${n === 1 ? "detail" : "details"} from ${readable.length === 1 ? "the document" : `${readable.length} documents, read as one agreement`}. Check each one, change anything, then save.` : "Nothing clear enough to fill in. Type the details below.");
  });
  const nameOfFile = (id: string) => files.find(f => f.id === id)?.file.name ?? "the document";
  const fv = (k: keyof DetectResult["fields"]) => found?.fields[k]?.value;
  const src = (k: keyof DetectResult["fields"]) => { const x = found?.fields[k]; return x ? <small className="found">{files.length > 1 ? `${nameOfFile(x.fileId)}, page ${x.page}` : `From page ${x.page}`}: “{x.quote}”</small> : null; };
  const docsFor = (agreementId: string) => files.map(f => ({ id: f.id, agreementId, name: f.file.name.slice(0, 250), mime: f.mime as "application/pdf", size: f.file.size, addedOn: today }));
  const storeFiles = async (next: Snapshot) => { if (!uploaded) for (const f of files) await store.putFile(f.id, new Blob([f.file], { type: f.mime }), next); else for (const f of files.filter(x => x.mime.startsWith("image/"))) await store.putFile(f.id, new Blob([f.file], { type: f.mime }), next); };
  const finish = (msg: string) => { setUploaded(false); clear(); setAdding(false); flash(msg); };
  const saveNew = (d: Draft) => run(async () => {
    const next = d.build(uid()); await storeFiles(next); await save(next);
    finish(files.length ? `Agreement added with ${files.length === 1 ? "its document" : `its ${files.length} documents`}.${ai ? " To use the cover details in the grid, open Documents and choose Read with AI." : ""}` : "Agreement added.");
  });
  const addToExisting = (d: Draft, existing: { id: string; name: string; reference?: string }) => run(async () => {
    const updated = applyUpdates(s, existing.id, chosenUpdates(proposeUpdates(s, existing.id, foundOf(found?.fields)), picks));
    const agreements = updated.agreements.map(a => a.id === existing.id && !a.reference && d.reference ? { ...a, reference: d.reference } : a);
    const next = { ...updated, agreements, documents: [...updated.documents, ...docsFor(existing.id)] } as Snapshot;
    await storeFiles(next); await save(next);
    finish(`${files.length === 1 ? "Document" : `${files.length} documents`} added to ${existing.name}. No new agreement was created.`);
  });
  const add = (e: React.SyntheticEvent<HTMLFormElement>) => { e.preventDefault(); const form = e.currentTarget as HTMLFormElement, f = new FormData(form); run(async () => {
    const price = field(f, "price"), status = field(f, "status"), start = field(f, "start"), end = field(f, "end"), notice = field(f, "notice"), reference = field(f, "reference");
    let subject = field(f, "subject"); const subjects = [...s.subjects];
    if (subject === "__new") { const label = field(f, "newSubject"); if (!label) throw new Error("Enter who this covers"); subject = uid(); subjects.push({ id: subject, label }); }
    if (status === "accepted" && !start) throw new Error("Enter the start date of an agreement in force");
    const draft: Draft = { name: field(f, "name"), provider: field(f, "provider"), category: field(f, "category"), ...(reference ? { reference } : {}), build: id => {
      const vid = uid(), version = { id: vid, agreementId: id, status, subject, ...(price ? { amountPence: parsePounds(price), frequency: field(f, "frequency") } : {}), ...(start ? { startDate: start } : {}), ...(end ? { endDate: end } : {}) };
      const details = notice ? [...s.details, { versionId: vid, noticePeriod: { unit: field(f, "noticeUnit"), count: Number(notice), clear: false } }] : s.details;
      return { ...s, subjects, agreements: [...s.agreements, { id, name: field(f, "name"), provider: field(f, "provider"), category: field(f, "category"), ...(reference ? { reference } : {}) }], versions: [...s.versions, version], details, documents: [...s.documents, ...docsFor(id)] } as Snapshot;
    } };
    const match = findSameAgreement(s, draft);
    if (match) { setDupe({ draft, match }); return; }
    const next = draft.build(uid()); await storeFiles(next); await save(next);
    finish(files.length ? `Agreement added with ${files.length === 1 ? "its document" : `its ${files.length} documents`}.${ai ? " To use the cover details in the grid, open Documents and choose Read with AI." : ""}` : "Agreement added.");
  }); };
  const pounds = (p: unknown) => typeof p === "number" ? (p / 100).toFixed(2) : "";
  return <>
    <div className="row between"><label className="inline">Show <select value={filter} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setFilter((e.target as HTMLSelectElement).value)}><option value="all">All categories</option>{Category.options.map(c => <option key={c} value={c}>{catLabel(c)}</option>)}</select></label>
      <div className="row">{ai && !adding && <button className="secondary" onClick={() => setBulk(!bulk)} aria-expanded={bulk}>{bulk ? "Close" : "Add several from documents"}</button>}
        {!bulk && <button onClick={() => adding ? close() : setAdding(true)} aria-expanded={adding}>{adding ? "Close form" : "Add agreement"}</button>}</div></div>
    {bulk && ai && <BulkAdd s={s} today={today} ai={ai} store={store} save={save} flash={flash} run={run} done={() => setBulk(false)} />}
    {adding && <form key={formKey} className="card form" onSubmit={add}>
      <h2>Add an agreement</h2>
      <div className="wide upload">
        {files.length > 0 && <ul className="chosen">{files.map(f => <li key={f.id}><strong>{f.file.name}</strong> {!uploaded && <button type="button" className="link" onClick={() => setFiles(files.filter(x => x.id !== f.id))}>Remove</button>}</li>)}</ul>}
        <label>{files.length ? "Add another document for the same agreement" : "Policy, contract or letter (optional): PDF, image or text, up to 10 MB each. Choose several if they are for the same agreement."}
          <input name="file" type="file" multiple disabled={uploaded} accept=".pdf,.png,.jpg,.jpeg,.txt,application/pdf,image/png,image/jpeg,text/plain" onChange={chooseFiles} /></label>
        {files.length > 0 && <p className="muted small">{files.length === 1 ? "It is" : "They are"} saved with the agreement{personal ? ", encrypted on your server" : " in this browser"}. {uploaded && <button type="button" className="link" onClick={reset}>Start again</button>}</p>}
        {ai && aiOn && files.length > 0 && (readable.length === 0 ? <p className="muted small">Photos and scans cannot be read yet. Type the details below.</p>
          : <div className="row"><button type="button" className="secondary" onClick={detect} disabled={!!found}>{found ? "Filled in from the documents" : readable.length > 1 ? `Fill in from all ${readable.length} documents with AI` : "Fill in from the document with AI"}</button>
            <span className="muted small">Sends the text to the AI service you chose. For life or health documents, only if you are happy to send them.{readable.length < files.length ? " Photos are kept but not read." : ""}</span></div>)}
        {found && found.dropped > 0 && <p className="muted small">{found.dropped} {found.dropped === 1 ? "detail was" : "details were"} left out because the quoted words were not on the page or did not say that.</p>}
        {(() => {
          // Say straight away when the documents belong to an agreement already recorded.
          if (!found || dupe) return null;
          const fv2 = (k: keyof DetectResult["fields"]) => found.fields[k]?.value;
          const draft: Draft = { name: String(fv2("name") ?? ""), provider: String(fv2("provider") ?? ""), category: String(fv2("category") ?? "other"), ...(fv2("reference") ? { reference: String(fv2("reference")) } : {}), build: () => s };
          const m = findSameAgreement(s, draft); if (!m) return null;
          return <div className="flag amber existing" role="note"><strong>This is your existing {m.agreement.name} ({m.agreement.provider}){m.why === "reference" ? `, number ${m.agreement.reference}` : ""}.</strong>
            <p>Add {files.length === 1 ? "this document" : "these documents"} to it instead of saving a new agreement.</p>
            <UpdateList ups={proposeUpdates(s, m.agreement.id, foundOf(found.fields))} picks={picks} setPick={(k, v) => setPicks({ ...picks, [k]: v })} fileName={nameOfFile} />
            <div className="row"><button type="button" onClick={() => addToExisting(draft, m.agreement)}>Add to {m.agreement.name}</button></div></div>;
        })()}
        {!files.length && <p className="muted small">Or just type the details below.</p>}
      </div>
      <label>Name<input name="name" required maxLength={200} placeholder="Home insurance" defaultValue={String(fv("name") ?? "")} />{src("name")}</label>
      <label>Provider<input name="provider" required maxLength={200} defaultValue={String(fv("provider") ?? "")} />{src("provider")}</label>
      <label>Policy or account number (optional)<input name="reference" maxLength={100} defaultValue={String(fv("reference") ?? "")} />{src("reference")}</label>
      <label>Category<select name="category" defaultValue={String(fv("category") ?? "home")}>{Category.options.map(c => <option key={c} value={c}>{catLabel(c)}</option>)}</select>{src("category")}</label>
      <label>Status<select name="status" defaultValue="accepted"><option value="accepted">In force</option><option value="proposed">Quote or offer</option><option value="unknown">Not sure</option></select></label>
      <label>Who or what it covers<select name="subject">{s.subjects.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}<option value="__new">Someone or something else…</option></select></label>
      <label>If someone else, who<input name="newSubject" maxLength={80} placeholder="For example: Partner, or the car" /></label>
      <label>Price (£), blank if unknown<input name="price" inputMode="decimal" defaultValue={pounds(fv("amountPence"))} />{src("amountPence")}</label>
      <label>Paid<select name="frequency" defaultValue={String(fv("frequency") ?? "monthly")}><option value="monthly">Monthly</option><option value="annual">Yearly</option><option value="quarterly">Quarterly</option><option value="weekly">Weekly</option><option value="one-off">One off</option></select>{src("frequency")}</label>
      <label>Start date (needed if in force)<input name="start" type="date" defaultValue={String(fv("startDate") ?? "")} />{src("startDate")}</label>
      <label>Current period ends (renewal is the next day)<input name="end" type="date" defaultValue={String(fv("endDate") ?? "")} />{src("endDate")}</label>
      <label>Notice needed to cancel<input name="notice" type="number" min="0" max="365" /></label>
      <label>Notice in<select name="noticeUnit"><option value="days">Days</option><option value="months">Months</option></select></label>
      {dupe ? <div className="wide flag amber" role="alert"><strong>You may already have this: {dupe.match.agreement.name} ({dupe.match.agreement.provider})</strong>
        <p>{dupe.match.why === "reference" ? "It has the same policy or account number." : "It is with the same provider and of the same type."} {files.length ? "Add the documents to it so the policy is not recorded twice?" : "Save it again only if it is a separate agreement."}</p>
        {files.length > 0 && found && <UpdateList ups={proposeUpdates(s, dupe.match.agreement.id, foundOf(found.fields))} picks={picks} setPick={(k, v) => setPicks({ ...picks, [k]: v })} fileName={nameOfFile} />}
        <div className="row">{files.length > 0 && <button type="button" onClick={() => addToExisting(dupe.draft, dupe.match.agreement)}>Add {files.length === 1 ? "the document" : `the ${files.length} documents`} to {dupe.match.agreement.name}</button>}
          <button type="button" className="secondary" onClick={() => saveNew(dupe.draft)}>It is a different agreement: save as new</button>
          <button type="button" className="link" onClick={() => setDupe(null)}>Back to the form</button></div></div>
      : <div className="actions"><button>Save agreement</button><button type="button" className="secondary" onClick={close}>Cancel</button></div>}
    </form>}
    {action && <VersionAction s={s} today={today} action={action} close={() => setAction(null)} save={save} flash={flash} run={run} />}
    {list.length ? <div className="cards">{list.map(a => {
      const st = agreementStatus(s, a.id, today), v = st.version, yearly = annualPence(v), mine = s.versions.filter(x => x.agreementId === a.id);
      return <article key={a.id} className="card agreement">
        <div className="head"><div><h2>{a.name}</h2><p className="muted">{a.provider}{a.reference ? ` · ${a.reference}` : ""} · {catLabel(a.category)} · covers {subjectOf(s, v?.subject)} · {s.documents.filter(d => d.agreementId === a.id).length || "no"} {s.documents.filter(d => d.agreementId === a.id).length === 1 ? "document" : "documents"}</p></div><span className={"chip " + st.status}>{STATUS_LABEL[st.status]}</span></div>
        <p>{v?.frequency === "one-off" && v.amountPence !== undefined ? `${gbp(v.amountPence)} paid once` : yearly === undefined ? "Price not recorded" : `${gbp(roundDiv(yearly, 12))} a month · ${gbp(yearly)} a year`}{v?.startDate ? ` · from ${prettyDate(v.startDate)}` : ""}{v?.endDate ? ` to ${prettyDate(v.endDate)}` : ""}</p>
        {mine.length > 1 && <details><summary>History ({mine.length} versions)</summary><ul>{[...mine].sort((x, y) => (x.startDate ?? "").localeCompare(y.startDate ?? "")).map(x => <li key={x.id}>{x.status} · {x.startDate ? prettyDate(x.startDate) : "no start"} to {x.endDate ? prettyDate(x.endDate) : "open"} · {annualPence(x) === undefined ? "no price" : gbp(annualPence(x)!) + " a year"}</li>)}</ul></details>}
        {editing === a.id ? <EditAgreement s={s} agreementId={a.id} close={() => setEditing(null)} save={save} flash={flash} run={run} /> : <div className="row">
          <button className="secondary" onClick={() => setEditing(a.id)}>Edit details</button>
          {st.status === "in_force" && v && <><button className="secondary" onClick={() => setAction({ kind: "renew", version: v })}>Record renewal or change</button><button className="secondary" onClick={() => setAction({ kind: "cancel", version: v })}>Record cancellation</button></>}
          {st.status === "quote" && v && <><button className="secondary" onClick={() => setAction({ kind: "accept", version: v })}>Record that I took it</button><button className="secondary" onClick={() => run(async () => { await save({ ...s, versions: s.versions.map(x => x.id === v.id ? transitionVersion(x, "cancelled") : x), records: [...s.records, { id: uid(), agreementId: a.id, kind: "decision", date: today, text: `Declined: ${a.name}` }] }); flash("Recorded as declined."); })}>Record that I declined it</button></>}
          <ConfirmButton label="Delete" confirmLabel="Click again to delete everything for this agreement" onConfirm={() => run(async () => { const vids = new Set(mine.map(x => x.id)); const docs = s.documents.filter(d => d.agreementId === a.id); const next: Snapshot = { ...s, agreements: s.agreements.filter(x => x.id !== a.id), versions: s.versions.filter(x => !vids.has(x.id)), details: s.details.filter(d => !vids.has(d.versionId)), facts: s.facts.filter(f => !vids.has(f.versionId)), events: s.events.filter(e => e.agreementId !== a.id), records: s.records.filter(r => r.agreementId !== a.id), documents: s.documents.filter(d => d.agreementId !== a.id) }; for (const d of docs) await store.deleteFile(d.id, next); await save(next); flash("Deleted."); })} />
        </div>}
      </article>; })}</div> : <p className="muted">No agreements yet.</p>}
  </>;
}

// Correcting or completing a saved agreement by hand (a start date from a bank statement, a missing
// price). The current record is changed in place; renewals and price changes keep their history
// through Record renewal or change instead.
function EditAgreement({ s, agreementId, close, save, flash, run }: { s: Snapshot; agreementId: string; close: () => void; save: Ctx["save"]; flash: Ctx["flash"]; run: Ctx["run"] }) {
  const a = s.agreements.find(x => x.id === agreementId)!, v = currentVersionOf(s, agreementId), d = v ? s.details.find(x => x.versionId === v.id) : undefined;
  const statusChoices: [string, string][] = [["accepted", "In force"], ["proposed", "Quote or offer"], ["unknown", "Not sure"], ...(v && !["accepted", "proposed", "unknown"].includes(v.status) ? [[v.status, STATUS_WORD[v.status] ?? v.status] as [string, string]] : [])];
  const submit = (e: React.SyntheticEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget as HTMLFormElement); run(async () => {
    const name = field(f, "name"), provider = field(f, "provider"); if (!name || !provider) throw new Error("Enter a name and provider");
    const status = field(f, "status"), start = field(f, "start"), end = field(f, "end"), price = field(f, "price"), reference = field(f, "reference"), notice = field(f, "notice");
    if (status === "accepted" && !start) throw new Error("Enter the start date of an agreement in force");
    if (start && end && start > end) throw new Error("The end date is before the start date");
    let subject = field(f, "subject"); const subjects = [...s.subjects];
    if (subject === "__new") { const label = field(f, "newSubject"); if (!label) throw new Error("Enter who this covers"); subject = uid(); subjects.push({ id: subject, label }); }
    const vid = v?.id ?? uid();
    const { startDate: _s, endDate: _e, amountPence: _a, frequency: _f, monthlyPence: _m, annualPence: _y, ...keep } = v ?? ({ id: vid, agreementId } as Version);
    const nv = { ...keep, id: vid, agreementId, status, subject, ...(start ? { startDate: start } : {}), ...(end ? { endDate: end } : {}), ...(price ? { amountPence: parsePounds(price), frequency: field(f, "frequency") } : {}) } as Version;
    const { reference: _r, ...rest } = a;
    const na = { ...rest, name, provider, category: field(f, "category"), ...(reference ? { reference } : {}) } as typeof a;
    const details = notice ? [...s.details.filter(x => x.versionId !== vid), { ...(d ?? {}), versionId: vid, noticePeriod: { unit: field(f, "noticeUnit"), count: Number(notice), clear: d?.noticePeriod?.clear ?? false } }]
      : s.details.map(x => x.versionId === vid ? (({ noticePeriod: _n, ...r }) => r)(x) : x);
    await save({ ...s, subjects, agreements: s.agreements.map(x => x.id === agreementId ? na : x), versions: v ? s.versions.map(x => x.id === vid ? nv : x) : [...s.versions, nv], details } as Snapshot);
    flash(`${name} updated.`); close();
  }); };
  const price = v?.amountPence !== undefined ? (v.amountPence / 100).toFixed(2) : v?.monthlyPence !== undefined ? (v.monthlyPence / 100).toFixed(2) : v?.annualPence !== undefined ? (v.annualPence / 100).toFixed(2) : "";
  const freq = v?.frequency ?? (v?.annualPence !== undefined && v.monthlyPence === undefined ? "annual" : "monthly");
  return <form className="form compact edit" onSubmit={submit}>
    <label>Name<input name="name" required maxLength={200} defaultValue={a.name} /></label>
    <label>Provider<input name="provider" required maxLength={200} defaultValue={a.provider} /></label>
    <label>Policy or account number<input name="reference" maxLength={100} defaultValue={a.reference ?? ""} /></label>
    <label>Category<select name="category" defaultValue={a.category}>{Category.options.map(c => <option key={c} value={c}>{catLabel(c)}</option>)}</select></label>
    <label>Status<select name="status" defaultValue={v?.status ?? "unknown"}>{statusChoices.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
    <label>Who or what it covers<select name="subject" defaultValue={v?.subject ?? s.subjects[0]?.id}>{s.subjects.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}<option value="__new">Someone or something else…</option></select></label>
    <label>If someone else, who<input name="newSubject" maxLength={80} /></label>
    <label>Price (£), blank if unknown<input name="price" inputMode="decimal" defaultValue={price} /></label>
    <label>Paid<select name="frequency" defaultValue={freq}><option value="monthly">Monthly</option><option value="annual">Yearly</option><option value="quarterly">Quarterly</option><option value="weekly">Weekly</option><option value="one-off">One off</option></select></label>
    <label>Start date<input name="start" type="date" defaultValue={v?.startDate ?? ""} /></label>
    <label>Current period ends<input name="end" type="date" defaultValue={v?.endDate ?? ""} /></label>
    <label>Notice needed to cancel<input name="notice" type="number" min="0" max="365" defaultValue={d?.noticePeriod?.count ?? ""} /></label>
    <label>Notice in<select name="noticeUnit" defaultValue={d?.noticePeriod?.unit ?? "days"}><option value="days">Days</option><option value="months">Months</option></select></label>
    <p className="muted small wide">For corrections and missing details. To record a renewal or a new price from a date, use Record renewal or change, which keeps the history.</p>
    <div className="row wide"><button>Save changes</button><button type="button" className="secondary" onClick={close}>Cancel</button></div>
  </form>;
}
const STATUS_WORD: Record<string, string> = { superseded: "Replaced", cancelled: "Cancelled", expired: "Ended" };

function VersionAction({ s, today, action, close, save, flash, run }: { s: Snapshot; today: string; action: { kind: "renew" | "cancel" | "accept"; version: Version }; close: () => void; save: Ctx["save"]; flash: Ctx["flash"]; run: Ctx["run"] }) {
  const v = action.version, a = s.agreements.find(x => x.id === v.agreementId)!;
  const submit = (e: React.SyntheticEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget as HTMLFormElement); run(async () => {
    const date = field(f, "date"), price = field(f, "price"), end = field(f, "end");
    if (action.kind === "cancel") {
      const updated = transitionVersion(v, "cancelled", date);
      await save({ ...s, versions: s.versions.map(x => x.id === v.id ? updated : x), records: [...s.records, { id: uid(), agreementId: a.id, kind: "decision", date: today, text: `Cancelled ${a.name} from ${prettyDate(date)}` }] });
      flash("Cancellation recorded. History before that date is kept."); close(); return;
    }
    if (action.kind === "accept") {
      const accepted = { ...transitionVersion(v, "accepted"), startDate: date, ...(end ? { endDate: end } : {}) };
      const versions = validateVersionTimeline(s.versions.map(x => x.id === v.id ? accepted : x));
      await save({ ...s, versions, records: [...s.records, { id: uid(), agreementId: a.id, kind: "decision", date: today, text: `Took out ${a.name} from ${prettyDate(date)}` }] });
      flash("Recorded as in force."); close(); return;
    }
    const next = { id: uid(), agreementId: v.agreementId, status: "proposed" as const, ...(v.subject ? { subject: v.subject } : {}), ...(price ? { amountPence: parsePounds(price), frequency: field(f, "frequency") as "monthly" } : v.amountPence !== undefined && v.frequency ? { amountPence: v.amountPence, frequency: v.frequency } : {}), ...(end ? { endDate: end } : {}) };
    const [old, replacement] = supersede(v, next, date);
    const notice = s.details.find(d => d.versionId === v.id);
    await save({ ...s, versions: s.versions.map(x => x.id === v.id ? old : x).concat(replacement), details: notice ? [...s.details, { ...notice, versionId: replacement.id }] : s.details,
      records: [...s.records, { id: uid(), agreementId: a.id, kind: "decision", date: today, text: `Renewed or changed ${a.name} from ${prettyDate(date)}${price ? " at " + gbp(parsePounds(price)) : ""}` }] });
    flash("Recorded. The previous period is kept in its history."); close();
  }); };
  const renewDefault = v.endDate ? addDays(v.endDate, 1) : today;
  return <form className="card form highlight" onSubmit={submit}>
    <h2>{action.kind === "cancel" ? "Record cancellation" : action.kind === "accept" ? "Record that you took it" : "Record renewal or change"}: {a.name}</h2>
    <label>{action.kind === "cancel" ? "Cover stops from" : action.kind === "accept" ? "Starts on" : "New terms start on"}<input name="date" type="date" required defaultValue={action.kind === "renew" ? renewDefault : today} /></label>
    {action.kind !== "cancel" && <label>New period ends<input name="end" type="date" defaultValue={action.kind === "renew" && v.endDate ? addDays(addMonths(addDays(v.endDate, 1), 12), -1) : ""} /></label>}
    {action.kind === "renew" && <><label>New price (£), blank to keep {v.amountPence !== undefined ? gbp(v.amountPence) : "unknown"}<input name="price" inputMode="decimal" /></label>
      <label>Paid<select name="frequency" defaultValue={v.frequency ?? "monthly"}><option value="monthly">Monthly</option><option value="annual">Yearly</option><option value="quarterly">Quarterly</option><option value="weekly">Weekly</option></select></label></>}
    <div className="actions"><button>Save</button><button type="button" className="secondary" onClick={close}>Cancel</button></div>
  </form>;
}

// ---------------- Coverage grid ----------------
function CoverageGrid({ s, today, save, run }: Ctx) {
  const [extra, setExtra] = useState<string[]>([]);
  const events = [...eventsInUse(s), ...extra.filter(e => !eventsInUse(s).includes(e))];
  const rows = grid(s, today, events), ids = rows[0]?.cells.map(c => c.agreementId) ?? s.agreements.filter(a => agreementStatus(s, a.id, today).status === "in_force").map(a => a.id);
  const versionFor = (agreementId: string) => agreementStatus(s, agreementId, today).version;
  const statusText: Record<string, string> = { possible_overlap: "Possible duplicate", covered: "Covered", confirmed_gap: "Not covered", unverified: "Check" };
  if (!ids.length) return <p className="card muted">Add agreements that are in force first.</p>;
  return <>
    <p>For each event, mark what each agreement says. Unknown stays unknown: CoverLens never assumes cover is missing.</p>
    <div className="tablewrap card"><table>
      <thead><tr><th scope="col">Event</th>{ids.map(id => <th scope="col" key={id}>{nameOf(s, id)}<small>{subjectOf(s, versionFor(id)?.subject)}</small></th>)}<th scope="col">Result</th></tr></thead>
      <tbody>{rows.map(r => <tr key={r.field}><th scope="row">{coverageLabel(r.field)}</th>
        {r.cells.map(c => { const v = versionFor(c.agreementId); return <td key={c.agreementId} className={"cell " + c.cell.state}>
          <select aria-label={`${coverageLabel(r.field)}, ${nameOf(s, c.agreementId)}`} value={c.cell.reason === "missing" ? "clear" : c.cell.state} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => { const value = (e.target as HTMLSelectElement).value as "covered"; if (v) run(async () => save(setCoverage(s, v.id, r.field, value, today, uid))); }}>
            <option value="clear">Not marked</option><option value="covered">Covered</option><option value="conditional">Conditional</option><option value="excluded">Not covered</option><option value="unknown">Unknown</option></select>{c.cell.reason === "conflict" && <small>Sources disagree: choose one to settle it</small>}</td>; })}
        <td><span className={"result " + r.status}>{statusText[r.status]}</span>{r.subjectUnclear && <small>Check who each covers</small>}</td></tr>)}</tbody>
    </table></div>
    <label className="inline">Add an event to the grid <select value="" onChange={(e: React.ChangeEvent<HTMLSelectElement>) => { const v = (e.target as HTMLSelectElement).value; if (v) setExtra([...extra, v]); }}><option value="">Choose…</option>{CoverageEvents.filter(e => !events.includes(e)).map(e => <option key={e} value={e}>{coverageLabel(e)}</option>)}</select></label>
  </>;
}

// ---------------- Offer check ----------------
function OfferCheck({ s, today, save, flash, run, go, ai, personal }: Ctx) {
  const [input, setInput] = useState<OfferInput | null>(null), [compare, setCompare] = useState<{ id: string; exit: number } | null>(null);
  const inForce = s.agreements.filter(a => agreementStatus(s, a.id, today).status === "in_force");
  const result = useMemo(() => input ? checkOffer(s, input, today) : null, [input, s]);
  const submit = (e: React.SyntheticEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget as HTMLFormElement); run(async () => {
    const covers = CoverageEvents.filter(ev => f.get("cover-" + ev) === "on");
    if (!covers.length) throw new Error("Tick at least one thing the offer covers");
    const term = Number(field(f, "term") || "12");
    setInput({ name: field(f, "name"), category: field(f, "category") as OfferInput["category"], subject: field(f, "subject"), pricePence: parsePounds(field(f, "price")), frequency: field(f, "frequency") as "monthly", termMonths: term, setupPence: field(f, "setup") ? parsePounds(field(f, "setup")) : 0, exitPence: field(f, "exit") ? parsePounds(field(f, "exit")) : 0, covers });
    const cw = field(f, "compareWith"); setCompare(cw ? { id: cw, exit: field(f, "currentExit") ? parsePounds(field(f, "currentExit")) : 0 } : null);
  }); };
  const switching = (() => {
    if (!input || !compare) return null;
    const v = agreementStatus(s, compare.id, today).version, yearly = annualPence(v); if (yearly === undefined) return { missing: true as const };
    const stay = { monthlyPence: roundDiv(yearly, 12), upfrontPence: 0, exitPence: compare.exit, changes: [] }, move = { monthlyPence: input.frequency === "monthly" ? input.pricePence : roundDiv(input.pricePence, 12), upfrontPence: input.setupPence, exitPence: 0, changes: [] };
    const horizon = Math.max(12, input.termMonths); return { missing: false as const, horizon, ...compareCosts(stay, move, horizon), breakEven: firstBreakEven(stay, move, 120) };
  })();
  const keep = () => run(async () => {
    if (!input) return; const id = uid(), vid = uid();
    let next: Snapshot = { ...s, agreements: [...s.agreements, { id, name: input.name, provider: "Offer", category: input.category }], versions: [...s.versions, { id: vid, agreementId: id, status: "proposed", subject: input.subject, amountPence: input.pricePence, frequency: input.frequency }],
      details: [...s.details, { versionId: vid, minimumTermMonths: input.termMonths, setupFeePence: input.setupPence, exitFeePence: input.exitPence }] };
    for (const ev of input.covers) next = setCoverage(next, vid, ev, "covered", today, uid);
    await save(next); flash("Saved as a quote under Agreements. Record there whether you took it or declined it.");
  });
  return <>
    <p>Someone selling you something? Enter what they offer and see what you may already have. {personal ? "Nothing is sent to the AI unless you choose to check your documents." : "What you enter here stays in this browser."}</p>
    <div className="two offer">
      <form className="card form" onSubmit={submit}>
        <h2>The offer</h2>
        <label className="wide">What is it<input name="name" required defaultValue="Boiler and heating cover" maxLength={200} /></label>
        <label>Category<select name="category" defaultValue="boiler">{Category.options.map(c => <option key={c} value={c}>{catLabel(c)}</option>)}</select></label>
        <label>Who or what it covers<select name="subject">{s.subjects.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}</select></label>
        <label>Price (£)<input name="price" required inputMode="decimal" defaultValue="19.00" /></label>
        <label>Paid<select name="frequency"><option value="monthly">Monthly</option><option value="annual">Yearly</option></select></label>
        <label>Minimum term (months)<input name="term" type="number" min="0" max="120" defaultValue="12" /></label>
        <label>Setup fee (£)<input name="setup" inputMode="decimal" placeholder="0" /></label>
        <label className="wide">Fee to cancel this offer early (£)<input name="exit" inputMode="decimal" placeholder="0" /></label>
        <fieldset className="wide checks"><legend>What it covers</legend>{CoverageEvents.map(ev => <label key={ev} className="check"><input type="checkbox" name={"cover-" + ev} defaultChecked={ev === "boiler_breakdown" || ev === "boiler_service" || ev === "central_heating"} />{coverageLabel(ev)}</label>)}</fieldset>
        <label className="wide">Compare costs with an agreement you have (optional)<select name="compareWith"><option value="">No cost comparison</option>{inForce.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        <label className="wide">Fee to leave that agreement early (£)<input name="currentExit" inputMode="decimal" placeholder="0" /></label>
        <div className="actions wide"><button>Compare with what I have</button></div>
      </form>
      <section className="results" aria-live="polite">{result && input ? <>
        <div className="stats three"><Stat label="Cost per year" value={gbp(result.yearlyPence)} /><Stat label="Minimum you would pay" value={gbp(result.minimumPence)} note={`${input.termMonths} month term${input.setupPence ? " plus setup" : ""}`} /><Stat label="Monthly equivalent" value={gbp(result.monthlyEquivalentPence)} /></div>
        {result.alreadyHave.length > 0 && <div className="flag amber"><strong>Possible duplicate protection</strong><ul>{result.alreadyHave.map(x => <li key={x.event}>{coverageLabel(x.event)}: {x.by.map(b => `${b.agreement} (${STATE_LABEL[b.state]?.toLowerCase()})`).join(", ")}{x.subjectUnclear ? " · check who each covers" : ""}</li>)}</ul></div>}
        <div className="card two inner"><div><h3>This offer adds</h3>{result.adds.length ? <ul>{result.adds.map(a => <li key={a}>{coverageLabel(a)}</li>)}</ul> : <p className="muted">Nothing that your marked agreements do not already show.</p>}</div>
          <div><h3>Cannot tell yet</h3>{result.unclear.length ? <><ul>{result.unclear.map(a => <li key={a}>{coverageLabel(a)}</li>)}</ul><p className="muted small">Some of your agreements are not marked for these. <button className="link" onClick={() => go("coverage")}>Mark them</button></p></> : <p className="muted">Nothing unclear.</p>}</div></div>
        {switching && (switching.missing ? <p className="card muted">The agreement you chose has no price recorded, so costs cannot be compared.</p> : <div className="card"><h3>Costs over {switching.horizon} months</h3><p>Staying: {gbp(switching.currentPence)} · Switching: {gbp(switching.proposedPence)} (includes the fee to leave and any setup fee).</p><p>{switching.savingsPence >= 0 ? `Switching would cost ${gbp(switching.savingsPence)} less over this period.` : `Switching would cost ${gbp(-switching.savingsPence)} more over this period.`} {switching.breakEven === null ? "It does not catch up within 10 years at these prices." : switching.breakEven === 0 ? "" : `It catches up after ${switching.breakEven} months.`}</p></div>)}
        {ai && <OfferAi s={s} ai={ai} input={input} run={run} />}
        <div className="card"><h3>Questions to ask the seller</h3><ol>{result.questions.map(q => <li key={q}>{q}</li>)}</ol></div>
        <div className="row between"><p className="muted small">{ai ? "The figures above use only what you entered." : "Based only on what you entered."} CoverLens shows the facts; it does not tell you whether to buy.</p><button className="secondary" onClick={keep}>Save as a quote</button></div>
      </> : <div className="card muted"><p>Fill in the offer and choose Compare. Results appear here.</p><p>Tip: mark what your current agreements cover in the coverage grid first, so the check has something to compare with.</p></div>}</section>
    </div>
  </>;
}

const SENSITIVE = ["health", "life"];
function SensitiveBox({ s, agreementId, checked, set }: { s: Snapshot; agreementId?: string | null; checked: boolean; set: (v: boolean) => void }) {
  const any = s.agreements.some(a => SENSITIVE.includes(a.category) && (!agreementId || a.id === agreementId));
  return any ? <label className="check"><input type="checkbox" checked={checked} onChange={(e: React.ChangeEvent<HTMLInputElement>) => set(e.target.checked)} />Include life and health agreements, which may hold medical details</label> : null;
}
function Skipped({ names }: { names: string[] }) { return names.length ? <p className="muted small">Left out because they may hold medical details: {names.join(", ")}.</p> : null; }
const STATE_WORD = { covered: "Covered", excluded: "Not covered", conditional: "Covered with conditions" } as const;

// Household edition: what the household's own documents say about each item a seller offers.
function OfferAi({ s, ai, input, run }: { s: Snapshot; ai: AiClient; input: OfferInput; run: Ctx["run"] }) {
  const [include, setInclude] = useState(false), [r, setR] = useState<OfferAiResult | null>(null);
  useEffect(() => setR(null), [input]);
  return <div className="card ai">
    <h3>Check your documents with AI</h3>
    {!r ? <>
      <p className="muted small">Sends the items above and the text of documents for agreements in force to the AI service you chose. Only wording found on the page is shown. Nothing is saved.</p>
      <SensitiveBox s={s} checked={include} set={setInclude} />
      <div className="row"><button type="button" className="secondary" onClick={() => run(async () => setR(await ai.offerCheck(input.subject, input.covers, include)))}>Check my documents</button></div>
    </> : <>
      {r.findings.length ? <ul className="list">{r.findings.map((f, i) => <li key={i}><div><strong>{coverageLabel(f.event)}: {STATE_WORD[f.state]}</strong><small>{f.agreement}, page {f.page} of {f.name}: “{f.quote}”</small></div></li>)}</ul> : <p>Your documents say nothing clear about these items.</p>}
      {r.notFound.length > 0 && <p className="muted small">Not found in your documents: {r.notFound.map(coverageLabel).join(", ")}. That does not mean you are not covered; the wording may be elsewhere or in a document not stored here.</p>}
      {r.dropped > 0 && <p className="muted small">{r.dropped} {r.dropped === 1 ? "finding was" : "findings were"} left out because the quoted words were not on the page or did not say that.</p>}
      <Skipped names={r.skipped} />
      <p className="muted small">Cost about {gbp(r.costPence)}. To use a finding in the coverage grid, read the document with AI on the Documents page and confirm it there.</p>
    </>}
  </div>;
}

// Household edition: questions answered only from the household's own documents and entries.
function Ask({ s, ai, run }: Ctx & { ai: AiClient }) {
  const [include, setInclude] = useState(false), [agreementId, setAgreementId] = useState(""), [question, setQuestion] = useState("");
  const [answers, setAnswers] = useState<{ q: string; r: AskResult }[]>([]), [status, setStatus] = useState<Awaited<ReturnType<AiClient["status"]>> | null>(null);
  useEffect(() => { ai.status().then(setStatus).catch(() => setStatus(null)); }, [ai, answers.length]);
  const submit = (e: React.SyntheticEvent<HTMLFormElement>) => { e.preventDefault(); const q = question.trim(); run(async () => {
    if (q.length < 3) throw new Error("Type a question");
    const r = await ai.ask(q, agreementId || null, include); setAnswers([{ q, r }, ...answers]); setQuestion("");
  }); };
  const why = { not_in_documents: "This is not in your documents or entries.", unchecked: "The AI gave an answer that could not be checked against your documents, so it is not shown.", unreadable: "The AI reply was not in the expected form, so nothing is shown." };
  return <>
    <p>Ask about your own cover, for example "What is the excess on my home insurance?" Answers come only from your stored documents and what you have entered, with the page they come from. If it is not there, CoverLens says so. Questions and answers are not saved.</p>
    {status && <p className="muted small">{status.enabled ? `AI this month: ${gbp(status.spentPence)} of ${gbp(status.capPence)}.` : "AI is switched off on the server."}</p>}
    <form className="card form" onSubmit={submit}>
      <label className="wide">Your question<textarea name="question" required minLength={3} maxLength={1000} rows={3} value={question} onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setQuestion(e.target.value)} /></label>
      <label>About<select value={agreementId} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setAgreementId(e.target.value)}><option value="">All agreements</option>{s.agreements.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
      <div className="wide"><SensitiveBox s={s} agreementId={agreementId || null} checked={include} set={setInclude} /></div>
      <p className="muted small wide">Sends your question, your entries and the text of the chosen documents to the AI service you chose.</p>
      <div className="actions wide"><button disabled={!status?.enabled}>Ask</button></div>
    </form>
    {answers.map(({ q, r }, i) => <section key={answers.length - i} className="card answer" aria-live={i === 0 ? "polite" : undefined}>
      <p className="muted small">You asked: {q}</p>
      {r.found ? <>
        <p><strong>{r.answer}</strong></p>
        <ul className="sources">{r.sources.map((x, j) => <li key={j}>{x.kind === "document" ? <>{x.agreement}, page {x.page} of {x.name}: “{x.quote}”</> : <>What you entered for {x.agreement}</>}</li>)}</ul>
      </> : <p className="flag amber">{why[r.reason]}</p>}
      <Skipped names={r.skipped} />
      <p className="muted small">Cost about {gbp(r.costPence)}. Check the page before relying on it. This is information, not advice.</p>
    </section>)}
  </>;
}

// ---------------- Calendar ----------------
function Calendar({ s, today, save, flash, run, personal }: Ctx) {
  const items = upcoming(s, today, 800);
  const add = (e: React.SyntheticEvent<HTMLFormElement>) => { e.preventDefault(); const form = e.currentTarget as HTMLFormElement, f = new FormData(form); run(async () => {
    const agreementId = field(f, "agreement");
    await save({ ...s, events: [...s.events, { id: uid(), ...(agreementId ? { agreementId } : {}), kind: field(f, "kind") as "other", date: field(f, "date"), label: field(f, "label") }] }); form.reset(); flash("Date added.");
  }); };
  const leads = s.settings.leadDays;
  return <>
    <p>Renewal dates and notice deadlines are worked out from your agreements. Add your own dates too, then put them all in your phone or computer calendar, which does the reminding.{personal ? " The home server also sends reminders on Telegram and ntfy at the times chosen below, without amounts. ntfy only says how many dates need attention." : ""}</p>
    <div className="row"><button onClick={() => download("coverlens-dates.ics", new Blob([calendarFile(items.filter(i => i.state !== "overdue").map(i => ({ id: i.id, date: i.date, label: i.label, detail: i.detail })), new Date(), leads)], { type: "text/calendar" }))}>Add all to my calendar (.ics)</button>
      <label className="inline">Remind me <select value={leads.join(",")} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => run(async () => save({ ...s, settings: { ...s.settings, leadDays: (e.target as HTMLSelectElement).value.split(",").filter(Boolean).map(Number) } }))}>
        <option value="30,7,1">30, 7 and 1 days before</option><option value="90,30,14,7,1">90, 30, 14, 7 and 1 days before</option><option value="180,90,60,30,14,7,1">180 to 1 days before</option><option value="7,1">7 and 1 days before</option><option value="">No alerts</option></select></label></div>
    <section className="card">{items.length ? <ul className="list">{items.map(e => <li key={e.id}><div><strong>{e.label}</strong><small>{prettyDate(e.date)}{e.detail ? " · " + e.detail : ""}</small></div><div className="row">
      <span className={"due " + e.state}>{e.state === "overdue" ? "Overdue" : e.state === "today" ? "Today" : daysUntil(today, e.date) + " days"}</span>
      {!e.derived && <button className="link" onClick={() => run(async () => save({ ...s, events: s.events.filter(x => x.id !== e.id) }))} aria-label={"Remove " + e.label}>Remove</button>}</div></li>)}</ul> : <p className="muted">No dates yet.</p>}</section>
    <form className="card form" onSubmit={add}><h2>Add a date</h2>
      <label>What<input name="label" required maxLength={200} placeholder="Boiler service" /></label>
      <label>Date<input name="date" type="date" required /></label>
      <label>Type<select name="kind">{["service", "renewal", "cancellation", "warranty", "review", "claim", "other"].map(k => <option key={k} value={k}>{catLabel(k)}</option>)}</select></label>
      <label>Agreement<select name="agreement"><option value="">None</option>{s.agreements.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
      <div className="actions"><button>Add date</button></div></form>
  </>;
}

// ---------------- Documents ----------------
function showValue(field: string, value: string | number | boolean) {
  const kind = FieldRegistry[field]?.kind;
  if (kind === "money" && typeof value === "number") return gbp(value);
  if (kind === "date" && typeof value === "string") return prettyDate(value);
  if (kind === "coverage") return STATE_LABEL[String(value)] ?? String(value);
  return String(value);
}
function AiReview({ s, ai, documentId, run, flash, reload, close }: { s: Snapshot; ai: AiClient; documentId: string; run: Ctx["run"]; flash: Ctx["flash"]; reload: Ctx["reload"]; close: () => void }) {
  const d = s.documents.find(x => x.id === documentId)!, a = s.agreements.find(x => x.id === d.agreementId);
  const sensitive = a?.category === "health" || a?.category === "life";
  const [include, setInclude] = useState(false), [result, setResult] = useState<Awaited<ReturnType<AiClient["extract"]>> | null>(null), [ticked, setTicked] = useState<string[]>([]);
  const usable = (p: AiProposal) => p.check === "quote_found" && p.valueFound;
  return <div className="card highlight ai">
    <div className="head"><h2>Read with AI: {d.name}</h2><button type="button" className="link" onClick={close}>Close</button></div>
    {!result ? <>
      <p>The document's text is sent to the AI service you chose to find what it covers, amounts and dates. Nothing is saved until you confirm each item.</p>
      {sensitive && <label className="check"><input type="checkbox" checked={include} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setInclude(e.target.checked)} />This agreement may include medical details. Send it anyway.</label>}
      <div className="row"><button type="button" disabled={sensitive && !include} onClick={() => run(async () => { setResult(await ai.extract(documentId, d.agreementId, include)); })}>Read document</button></div>
    </> : <>
      <p className="muted small">Cost about {gbp(result.costPence)}. Tick only what the quoted words really say. Items whose quote is not on the page, or does not contain the value, cannot be confirmed.</p>
      {result.proposals.length ? <ul className="list">{result.proposals.map(p => <li key={p.id}><label className="check proposal">
        <input type="checkbox" disabled={!usable(p)} checked={ticked.includes(p.id)} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTicked(e.target.checked ? [...ticked, p.id] : ticked.filter(x => x !== p.id))} />
        <span><strong>{coverageLabel(p.field)}: {showValue(p.field, p.value)}</strong><small>Page {p.page}: “{p.quote}”{usable(p) ? "" : p.check !== "quote_found" ? " · quote not found on that page" : " · quote does not state this value"}</small></span></label></li>)}</ul> : <p className="muted">Nothing recognised in this document.</p>}
      <div className="row"><button type="button" disabled={!ticked.length} onClick={() => run(async () => { await ai.confirm(result.id, ticked); await reload(); flash(`${ticked.length} confirmed and saved.`); close(); })}>Confirm ticked items</button>
        <button type="button" className="secondary" onClick={() => run(async () => { await ai.confirm(result.id, []); close(); })}>Discard all</button></div>
    </>}
  </div>;
}
// Read every document not yet read, then review all findings in one list. Nothing is saved until
// Confirm; only findings whose words are on the page and state the value can be ticked.
function ReadAll({ s, ai, run, flash, reload, close }: { s: Snapshot; ai: AiClient; run: Ctx["run"]; flash: Ctx["flash"]; reload: Ctx["reload"]; close: () => void }) {
  const isSensitive = (agreementId: string) => { const c = s.agreements.find(a => a.id === agreementId)?.category; return c === "health" || c === "life"; };
  const [waiting, setWaiting] = useState<NonNullable<Awaited<ReturnType<NonNullable<AiClient["pending"]>>>>>([]);
  useEffect(() => { ai.pending?.().then(setWaiting, () => setWaiting([])); }, [ai]);
  const unread = s.documents.filter(d => d.mime !== "image/png" && d.mime !== "image/jpeg" && !s.facts.some(f => f.evidence.some(e => e.documentId === d.id)) && !waiting.some(w => w.documentId === d.id));
  const [include, setInclude] = useState(false), [progress, setProgress] = useState(""), [results, setResults] = useState<{ docId: string; r: Awaited<ReturnType<AiClient["extract"]>> }[] | null>(null);
  const [failed, setFailed] = useState<{ name: string; why: string }[]>([]), [ticked, setTicked] = useState<string[]>([]);
  const todo = unread.filter(d => include || !isSensitive(d.agreementId)), sensitiveCount = unread.length - unread.filter(d => !isSensitive(d.agreementId)).length;
  const usable = (p: AiProposal) => p.check === "quote_found" && p.valueFound;
  const start = () => run(async () => {
    const out: typeof results = [], bad: typeof failed = []; let i = 0;
    for (const d of todo) {
      i++; setProgress(`Reading ${i} of ${todo.length}: ${d.name}`);
      try { out.push({ docId: d.id, r: await ai.extract(d.id, d.agreementId, include) }); }
      catch (e) { const msg = e instanceof Error ? e.message : String(e); bad.push({ name: d.name, why: msg }); if (msg.includes("month's AI limit")) break; }
    }
    setProgress(""); setResults(out); setFailed(bad);
  });
  const all = (results ?? []).flatMap(x => x.r.proposals.filter(usable).map(p => p.id));
  const confirm = () => run(async () => {
    let n = 0;
    for (const x of results ?? []) { const mine = x.r.proposals.filter(p => ticked.includes(p.id)).map(p => p.id); n += mine.length; await ai.confirm(x.r.id, mine); }
    await reload(); flash(`${n} ${n === 1 ? "finding" : "findings"} confirmed and saved. The coverage grid and checks now use them.`); close();
  });
  const discard = () => run(async () => { for (const x of results ?? []) await ai.confirm(x.r.id, []); close(); });
  const cost = (results ?? []).reduce((n, x) => n + x.r.costPence, 0);
  return <div className="card highlight ai">
    <div className="head"><h2>Read all with AI</h2>{!results && <button type="button" className="link" onClick={close}>Close</button>}</div>
    {!results && waiting.length > 0 && <div className="flag"><strong>{waiting.length} {waiting.length === 1 ? "document was" : "documents were"} read but not confirmed.</strong> Review them now at no cost; they are not read again.
      <div className="row"><button type="button" onClick={() => setResults(waiting.map(w => ({ docId: w.documentId, r: { id: w.id, proposals: w.proposals, costPence: 0 } })))}>Review {waiting.length} unconfirmed {waiting.length === 1 ? "read" : "reads"}</button></div></div>}
    {!results ? <>
      <p>{todo.length ? `${todo.length} ${todo.length === 1 ? "document has" : "documents have"} not been read yet.` : sensitiveCount ? "Only life or health documents are left to read: tick the box below to include them." : "Every document has been read."} Each is sent to the AI service you chose to find what it covers, amounts and dates. You review everything before anything is saved. Long booklets cost more, about 20 to 30p for 100 pages.</p>
      {sensitiveCount > 0 && <label className="check"><input type="checkbox" checked={include} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setInclude(e.target.checked)} />Also read {sensitiveCount} life or health {sensitiveCount === 1 ? "document" : "documents"}, which may include medical details</label>}
      {progress ? <p role="status">{progress}</p> : <div className="row"><button type="button" disabled={!todo.length} onClick={start}>Read {todo.length} {todo.length === 1 ? "document" : "documents"}</button></div>}
    </> : <>
      <p className="muted small">Cost about {gbp(cost)}. Tick only what the quoted words really say; findings whose words are not on the page, or do not state the value, cannot be ticked.</p>
      {failed.length > 0 && <div className="flag amber"><strong>Not read</strong><ul>{failed.map((f, i) => <li key={i}>{f.name}: {f.why}</li>)}</ul></div>}
      <div className="row"><button type="button" className="secondary" disabled={!all.length} onClick={() => setTicked(all)}>Tick all checked findings ({all.length})</button><button type="button" className="link" onClick={() => setTicked([])}>Untick all</button></div>
      {results.map(x => { const d = s.documents.find(y => y.id === x.docId)!; return <section key={x.docId} className="readall-doc"><h3>{d.name} <small className="muted">· {nameOf(s, d.agreementId)}</small></h3>
        {x.r.proposals.length ? <ul className="list">{x.r.proposals.map(p => <li key={p.id}><label className="check proposal">
          <input type="checkbox" disabled={!usable(p)} checked={ticked.includes(p.id)} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTicked(e.target.checked ? [...ticked, p.id] : ticked.filter(y => y !== p.id))} />
          <span><strong>{coverageLabel(p.field)}: {showValue(p.field, p.value)}</strong><small>Page {p.page}: “{p.quote}”{usable(p) ? "" : p.check !== "quote_found" ? " · quote not found on that page" : " · quote does not state this value"}</small></span></label></li>)}</ul> : <p className="muted small">Nothing recognised in this document.</p>}</section>; })}
      <div className="row"><button type="button" disabled={!ticked.length} onClick={confirm}>Confirm {ticked.length} ticked</button><button type="button" className="secondary" onClick={discard}>Discard all</button></div>
    </>}
  </div>;
}
function Documents({ ai, reload, personal, s, today, store, save, flash, run }: Ctx) {
  const [reviewing, setReviewing] = useState<string | null>(null), [aiStatus, setAiStatus] = useState<Awaited<ReturnType<AiClient["status"]>> | null>(null);
  const [readingAll, setReadingAll] = useState(false);
  useEffect(() => { ai?.status().then(setAiStatus).catch(() => setAiStatus(null)); }, [ai]);
  const add = (e: React.SyntheticEvent<HTMLFormElement>) => { e.preventDefault(); const form = e.currentTarget as HTMLFormElement, f = new FormData(form); run(async () => {
    const file = f.get("file"); if (!(file instanceof File) || !file.size) throw new Error("Choose a file");
    if (file.size > MAX_FILE_BYTES) throw new Error("Files can be up to 10 MB");
    const mime = (ALLOWED_MIME as readonly string[]).includes(file.type) ? file.type : null; if (!mime) throw new Error("Use a PDF, PNG, JPEG or text file");
    const id = uid(), next: Snapshot = { ...s, documents: [...s.documents, { id, agreementId: field(f, "agreement"), name: file.name.slice(0, 250), mime: mime as "application/pdf", size: file.size, addedOn: today }] };
    await store.putFile(id, file, next); await save(next); form.reset(); flash(personal ? "Stored on your server, encrypted." : "Stored in this browser.");
  }); };
  const open = (id: string, name: string) => run(async () => { const b = await store.getFile(id); if (!b) throw new Error(personal ? "File missing on the server" : "File missing from this browser"); download(name, b); });
  if (!s.agreements.length) return <p className="card muted">Add an agreement first, then attach its documents.</p>;
  return <>
    <p>Keep policy schedules, terms and letters with each agreement. {personal ? "Files are stored encrypted on your home server." : "Files stay in this browser and are included in backups. Nobody reads them unless you switch on AI in Backup and privacy and choose to read one; then its text goes to the AI service you picked."}</p>
    <form className="card form" onSubmit={add}><h2>Add a document</h2>
      <label>Agreement<select name="agreement" required>{s.agreements.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
      <label>File (PDF, image or text, up to 10 MB)<input name="file" type="file" accept=".pdf,.png,.jpg,.jpeg,.txt,application/pdf,image/png,image/jpeg,text/plain" required /></label>
      <div className="actions"><button>Store document</button></div></form>
    {ai && aiStatus && <div className="row between"><p className="muted small">{aiStatus.enabled ? `AI this month: ${gbp(aiStatus.spentPence)} of ${gbp(aiStatus.capPence)}.` : "AI reading is switched off on the server."}</p>
      {aiStatus.enabled && !readingAll && !reviewing && <button onClick={() => setReadingAll(true)}>Read all with AI</button>}</div>}
    {ai && readingAll && <ReadAll s={s} ai={ai} run={run} flash={flash} reload={async () => { await reload(); setAiStatus(await ai.status()); }} close={() => setReadingAll(false)} />}
    {ai && reviewing && <AiReview s={s} ai={ai} documentId={reviewing} run={run} flash={flash} reload={async () => { await reload(); setAiStatus(await ai.status()); }} close={() => setReviewing(null)} />}
    <section className="card">{s.documents.length ? <ul className="list">{s.documents.map(d => { const found = s.facts.filter(f => f.evidence.some(e => e.documentId === d.id)); return <li key={d.id}><div><strong>{d.name}</strong><small>{nameOf(s, d.agreementId)} · {d.size < 1024 ? "under 1 KB" : (d.size / 1024).toFixed(0) + " KB"} · added {prettyDate(d.addedOn)}</small>
      {found.length > 0 && <small className="facts">Confirmed from this document: {found.map(f => `${coverageLabel(f.field)} ${showValue(f.field, f.value)} (page ${f.evidence[0]?.page})`).join("; ")}</small>}</div><div className="row">
      {ai && aiStatus?.enabled && d.mime !== "image/png" && d.mime !== "image/jpeg" && <button className="link" onClick={() => setReviewing(d.id)}>Read with AI</button>}
      <button className="link" onClick={() => open(d.id, d.name)}>Download</button>
      <ConfirmButton className="link danger" label="Delete" confirmLabel="Click again to delete" onConfirm={() => run(async () => { const next = { ...s, documents: s.documents.filter(x => x.id !== d.id) }; await store.deleteFile(d.id, next); await save(next); })} /></div></li>; })}</ul> : <p className="muted">No documents stored.</p>}</section>
  </>;
}

// ---------------- History ----------------
function History({ s, today, save, flash, run }: Ctx) {
  const add = (e: React.SyntheticEvent<HTMLFormElement>) => { e.preventDefault(); const form = e.currentTarget as HTMLFormElement, f = new FormData(form); run(async () => {
    const agreementId = field(f, "agreement");
    await save({ ...s, records: [...s.records, { id: uid(), ...(agreementId ? { agreementId } : {}), kind: field(f, "kind") as "note", date: field(f, "date") || today, text: field(f, "text") }] }); form.reset(); flash("Recorded.");
  }); };
  const list = [...s.records].sort((a, b) => b.date.localeCompare(a.date));
  return <>
    <p>Keep a note of what you decided and why, claims you made, and benefits you found. Next time an offer or renewal comes round, the reasons are here.</p>
    <form className="card form" onSubmit={add}><h2>Add a record</h2>
      <label>Type<select name="kind"><option value="decision">Decision</option><option value="claim">Claim</option><option value="benefit">Benefit found</option><option value="note">Note</option></select></label>
      <label>Agreement<select name="agreement"><option value="">None</option>{s.agreements.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
      <label>Date<input name="date" type="date" defaultValue={today} /></label>
      <label className="wide">What happened and why<textarea name="text" required maxLength={10000} /></label>
      <div className="actions"><button>Save record</button></div></form>
    <section className="card">{list.length ? <ul className="list">{list.map(r => <li key={r.id}><div><strong>{catLabel(r.kind)} · {prettyDate(r.date)}{r.agreementId ? " · " + nameOf(s, r.agreementId) : ""}</strong><p>{r.text}</p></div><button className="link" onClick={() => run(async () => save({ ...s, records: s.records.filter(x => x.id !== r.id) }))} aria-label="Remove record">Remove</button></li>)}</ul> : <p className="muted">No records yet.</p>}</section>
  </>;
}

// ---------------- Calculators ----------------
function Calculators({ run }: Ctx) {
  const [ix, setIx] = useState<ReturnType<typeof indexationYears> | null>(null), [notice, setNotice] = useState(""), [cool, setCool] = useState("");
  return <>
    <p>Worked out exactly in pounds and pence on your device. Illustrations, not forecasts.</p>
    <form className="card form" onSubmit={(e: React.SyntheticEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget as HTMLFormElement); run(async () => {
      const pct = (k: string) => { const n = Number(field(f, k) || "0"); if (!Number.isFinite(n) || n < -100 || n > 100) throw new Error("Enter a percentage between minus 100 and 100"); return Math.round(n * 100); };
      setIx(indexationYears({ premiumPence: parsePounds(field(f, "premium")), coverPence: parsePounds(field(f, "cover")), inflationBps: pct("inflation"), premiumAdjustmentBps: pct("adjust"), years: Number(field(f, "years")) }));
    }); }}><h2>Accept or decline an indexation offer</h2>
      <label>Monthly premium now (£)<input name="premium" required inputMode="decimal" defaultValue="42.00" /></label>
      <label>Cover amount now (£)<input name="cover" required inputMode="decimal" defaultValue="300000" /></label>
      <label>Yearly increase in cover (%)<input name="inflation" inputMode="decimal" defaultValue="3" /></label>
      <label>Extra premium increase on top (%)<input name="adjust" inputMode="decimal" defaultValue="0" /></label>
      <label>Years<input name="years" type="number" min="1" max="30" defaultValue="5" /></label>
      <div className="actions"><button>Show years</button></div></form>
    {ix && <div className="card tablewrap"><table><thead><tr><th>Year</th><th>Accept: premium</th><th>Accept: cover</th><th>Decline: premium</th><th>Decline: cover</th><th>Extra paid if accepted, to date</th></tr></thead>
      <tbody>{ix.map(r => <tr key={r.year}><td>{r.year}</td><td>{gbp(r.acceptPremiumPence)}</td><td>{gbp(r.acceptCoverPence)}</td><td>{gbp(r.declinePremiumPence)}</td><td>{gbp(r.declineCoverPence)}</td><td>{gbp(r.acceptTotalPaidPence - r.declineTotalPaidPence)}</td></tr>)}</tbody></table>
      <p className="muted small">Declining may change or end future indexation offers. Check your policy wording.</p></div>}
    <div className="two">
      <form className="card form" onSubmit={(e: React.SyntheticEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget as HTMLFormElement); run(async () => setNotice(prettyDate(lastNoticeDay(field(f, "renewal"), { unit: field(f, "unit") as "days", count: Number(field(f, "count")), clear: f.get("clear") === "on" })))); }}>
        <h2>Last day to give notice</h2>
        <label>Renewal or end date<input name="renewal" type="date" required /></label>
        <label>Notice needed<input name="count" type="number" min="0" max="365" required defaultValue="30" /></label>
        <label>In<select name="unit"><option value="days">Days</option><option value="months">Months</option></select></label>
        <label className="check"><input type="checkbox" name="clear" />Contract says "clear days"</label>
        <div className="actions"><button>Work it out</button></div>{notice && <p className="answer" role="status">Give notice by <b>{notice}</b>.</p>}</form>
      <form className="card form" onSubmit={(e: React.SyntheticEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget as HTMLFormElement); run(async () => setCool(prettyDate(coolingOffEnd(field(f, "start"), field(f, "terms") || undefined, Number(field(f, "days")))))); }}>
        <h2>Cooling off period</h2>
        <label>Date you agreed<input name="start" type="date" required /></label>
        <label>Date the terms arrived, if later<input name="terms" type="date" /></label>
        <label>Length<select name="days"><option value="14">14 days (most insurance and contracts)</option><option value="30">30 days (life and protection insurance)</option></select></label>
        <div className="actions"><button>Work it out</button></div>{cool && <p className="answer" role="status">You can cancel until <b>{cool}</b>.</p>}</form>
    </div>
  </>;
}

// ---------------- About ----------------
const PUBLIC_REPO = "https://github.com/kayodes15/coverlens-app", COSTLENS = "https://costlens.samuelaikulola.com";
const Ext = ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}<span className="visually-hidden"> (opens in a new tab)</span></a>;
function About({ personal }: Ctx) {
  return <article className="info-page">
    <p>CoverLens is a free, independent project for the insurance, contracts and subscriptions a household already pays for: what each one covers, where two cover the same thing, renewal dates and notice periods, whether a new offer adds anything, and the history of decisions and claims.</p>
    <p>It shows what your agreements say and what you have entered. It is information, not financial advice, and it never tells you to buy, cancel or switch.</p>
    <h2>A sister project to CostLens UK</h2>
    <p>CoverLens is made by the team behind <Ext href={COSTLENS}>CostLens UK</Ext>, which compares pay, relocation budgets and home ownership scenarios across the UK. The two share one look and the same approach: free, no account, and your figures stay with you.</p>
    <h2>Privacy and code</h2>
    <p>{personal ? "This private edition keeps your records on your own home server." : "Everything you enter stays in your browser on this device. AI is off unless you switch it on with your own key in Backup and privacy."} The software is MIT licensed and the source is public on <Ext href={PUBLIC_REPO}>GitHub</Ext>. To report an issue, use the <Ext href={`${PUBLIC_REPO}/issues`}>project issue tracker</Ext> with made up details, never your own documents.</p>
    <section className="about-team" aria-labelledby="about-team-heading">
      <h2 id="about-team-heading">Meet the team</h2>
      <ul className="team-grid" role="list">
        <li className="team-card"><img className="team-portrait" src="team/bilkisu.jpg" alt="Bilkisu Ibrahim" width={520} height={520} loading="lazy" /><strong>Bilkisu Ibrahim</strong><span className="team-title">Co-author</span></li>
        <li className="team-card"><img className="team-portrait" src="team/samuel.jpg" alt="Samuel Aikulola" width={520} height={520} loading="lazy" /><strong>Samuel Aikulola</strong><span className="team-title">Co-author</span></li>
      </ul>
    </section>
    <h2>Contact</h2>
    <p>For questions, email <a href="mailto:ibilkisu072@gmail.com">ibilkisu072@gmail.com</a> or <a href="mailto:samuelaikulola@gmail.com">samuelaikulola@gmail.com</a>.</p>
  </article>;
}
// ---------------- Backup and privacy ----------------
// AI with the person's own Anthropic key (public edition). Off unless switched on here.
function OwnKeyPanel({ ownKey, flash, run }: { ownKey: OwnKeyControl; flash: (m: string) => void; run: Ctx["run"] }) {
  const [cap, setCap] = useState((ownKey.capPence / 100).toFixed(2));
  const [kind, setKind] = useState<AiKind>(ownKey.service?.kind ?? "anthropic"), svc = AI_SERVICES[kind];
  // ChatGPT models are reached through OpenRouter, so the key is an OpenRouter key.
  const keyName = kind === "chatgpt" ? "OpenRouter" : svc.label.replace(/ \(.*\)$/, "");
  const [model, setModel] = useState(ownKey.service?.kind === kind ? ownKey.service.model : svc.model);
  const [server, setServer] = useState<keyof typeof LOCAL_SERVERS>(ownKey.service?.baseUrl === LOCAL_SERVERS.lmstudio ? "lmstudio" : "ollama");
  const local = kind === "local", origin = typeof location === "undefined" ? "" : location.origin;
  const pick = (k: AiKind) => { setKind(k); setModel(ownKey.service?.kind === k ? ownKey.service.model : AI_SERVICES[k].model); };
  const on = (e: React.SyntheticEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget as HTMLFormElement); run(async () => {
    const key = local ? "" : field(f, "key"), pence = parsePounds(field(f, "cap") || "5"), m = model.trim();
    if (!local && svc.keyPattern && !svc.keyPattern.test(key)) throw new Error(`That does not look like a valid ${svc.label.replace(/ \(.*\)$/, "")} key. It starts with ${svc.keyHint.replace("...", "")}`);
    if (!m) throw new Error(local ? "Enter the name of the model you run, for example llama3.3" : "Enter a model name");
    if (pence < 1 && !local) throw new Error("Set a monthly limit of at least 1p");
    await ownKey.switchOn({ kind, model: m, ...(local ? { baseUrl: LOCAL_SERVERS[server] } : {}) }, key, f.get("remember") === "on", Math.max(pence, 1));
    flash("AI is on. Ask a question is in the menu; Documents and Agreements can now read your documents.");
  }); };
  const using = ownKey.service ? `${AI_SERVICES[ownKey.service.kind].label}, model ${ownKey.service.model}` : "";
  return <section className="card ownkey"><h2>AI with your own key</h2>
    {ownKey.on ? <>
      <p>AI is on with {using}{ownKey.remembered ? ", remembered in this browser" : " for this visit; it is forgotten when you close the page"}. {ownKey.service?.kind === "local" ? "Your documents go only to the model on this computer." : "Only the pages of documents you choose to read, and your question, go to that service with your key."} Everything else stays in this browser.</p>
      {ownKey.service?.kind !== "local" && <form className="row" onSubmit={(e: React.SyntheticEvent<HTMLFormElement>) => { e.preventDefault(); run(async () => { const p = parsePounds(cap); if (p < 1) throw new Error("Set a monthly limit of at least 1p"); ownKey.setCap(p); flash("Monthly limit saved."); }); }}>
        <label>Monthly limit (£)<input name="cap" inputMode="decimal" value={cap} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setCap(e.target.value)} /></label><button className="secondary">Save limit</button></form>}
      <div className="row"><button className="secondary" onClick={() => { ownKey.switchOff(); flash("AI switched off and your key forgotten in this browser."); }}>Switch off and forget my key</button></div>
    </> : <>
      <p>Optional. With your own AI key, or a model running on your computer, CoverLens can fill in agreements from documents, read what they cover and answer questions from them, with the page each answer comes from. You pay the AI service directly, usually a few pence per document; a local model is free. With AI off, CoverLens does not send your records or documents anywhere.</p>
      <form className="form" onSubmit={on} autoComplete="off">
        <label className="wide">AI service<select name="kind" value={kind} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => pick(e.target.value as AiKind)}>
          {(Object.keys(AI_SERVICES) as AiKind[]).map(k => <option key={k} value={k}>{AI_SERVICES[k].label}</option>)}</select></label>
        {local ? <>
          <label>Program<select value={server} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setServer(e.target.value as keyof typeof LOCAL_SERVERS)}><option value="ollama">Ollama</option><option value="lmstudio">LM Studio</option></select></label>
          <label>Model name<input name="model" value={model} placeholder={server === "ollama" ? "for example llama3.3" : "the model loaded in LM Studio"} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setModel(e.target.value)} /></label>
          <p className="wide muted small">{server === "ollama" ? <>Ollama must allow this site once. On a Mac, run <code>launchctl setenv OLLAMA_ORIGINS "{origin}"</code> in Terminal and restart Ollama; on Windows, add the user variable OLLAMA_ORIGINS with the value {origin}.</> : <>In LM Studio, start the local server and switch on CORS in its server settings.</>} Your browser may ask to allow this site to reach this computer: allow it. Small models find less; answers are still checked against your documents.</p>
        </> : <>
          <label className="wide">{keyName} API key<input name="key" type="password" autoComplete="off" spellCheck={false} placeholder={svc.keyHint} required /></label>
          <label>Model<input name="model" value={model} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setModel(e.target.value)} /></label>
          <label>Monthly limit (£)<input name="cap" inputMode="decimal" defaultValue={(ownKey.capPence / 100).toFixed(2)} /></label>
        </>}
        <label className="check wide"><input type="checkbox" name="remember" />Remember {local ? "this choice" : "my key"} in this browser (otherwise it is forgotten when you close the page)</label>
        {!local && <p className="wide muted small">Your key is never part of your records or backups and is sent only to {keyName}. Create a key at {svc.keyUrl} and give it a spending limit there too.{kind === "chatgpt" ? " OpenAI's own service does not accept calls from web pages, so ChatGPT's models are reached through OpenRouter: create an OpenRouter account and key there. A ChatGPT Plus subscription or an OpenAI key cannot be used here." : ""} Life and health documents are only read if you tick the box each time.</p>}
        <div className="actions"><button>Switch on AI</button></div>
      </form>
    </>}
  </section>;
}
function Backup({ personal, ownKey, s, today, store, save, flash, run }: Ctx) {
  const [usage, setUsage] = useState(""), [persisted, setPersisted] = useState<boolean | null>(null);
  const [pending, setPending] = useState<Awaited<ReturnType<typeof readBackup>> | null>(null);
  useEffect(() => { navigator.storage?.estimate?.().then(e => setUsage(`${((e.usage ?? 0) / 1048576).toFixed(1)} MB used`)).catch(() => {}); navigator.storage?.persisted?.().then(setPersisted).catch(() => {}); }, []);
  const exportBackup = (e: React.SyntheticEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget as HTMLFormElement); run(async () => {
    const pass = field(f, "pass"); if (pass && pass !== field(f, "pass2")) throw new Error("The passphrases do not match");
    const files = new Map<string, Blob>(); for (const d of s.documents) { const b = await store.getFile(d.id); if (b) files.set(d.id, b); }
    const text = await makeBackup(s, files, today, pass || undefined, personal ? PersonalSnapshot : PublicSnapshot);
    download(`coverlens-backup-${today}${pass ? "-protected" : ""}.json`, new Blob([text], { type: "application/json" }));
    await save({ ...s, settings: { ...s.settings, lastBackupOn: today } }); flash("Backup downloaded. Keep it somewhere private" + (pass ? " and remember the passphrase: it cannot be recovered." : "."));
  }); };
  const importBackup = (e: React.SyntheticEvent<HTMLFormElement>) => { e.preventDefault(); const form = e.currentTarget as HTMLFormElement, f = new FormData(form); run(async () => {
    const file = f.get("file"); if (!(file instanceof File) || !file.size) throw new Error("Choose a backup file");
    const text = await file.text(), pass = field(f, "pass");
    if (isEncrypted(text) && !pass) throw new Error("This backup is protected: enter its passphrase");
    setPending(await readBackup(text, pass || undefined, personal ? PersonalSnapshot : PublicSnapshot)); form.reset();
  }); };
  return <>
    {personal ? <section className="card"><h2>Your privacy</h2><ul>
      <li>Records are stored on your home server, reached only over your home network and Tailscale. Documents are encrypted on disk.</li>
      <li>Only people added on the server can sign in. Your records are hidden from everyone else who signs in, enforced by the database.</li>
      <li>The server is backed up nightly. You can also export your own copy here.</li>
    </ul></section> : <section className="card"><h2>Your privacy</h2><ul>
      <li>Everything you enter, including documents, is stored only in this browser on this device.</li>
      <li>CoverLens has no account, no server for your data, no analytics and no advertising. The page blocks its own network connections, except to the one AI service you pick if you switch on AI with your own key below.</li>
      <li>Clearing your browser data, private windows, or a lost device can remove it. Export backups regularly.</li>
      <li>Browsers limit how much a site can store. {usage} {persisted === true ? "· Storage marked as persistent." : persisted === false ? "· The browser may clear storage when space runs low." : ""}</li>
    </ul>{persisted === false && <button className="secondary" onClick={() => run(async () => { const ok = await navigator.storage?.persist?.(); setPersisted(!!ok); flash(ok ? "The browser will keep this data unless you clear it." : "The browser did not agree. Keep backups."); })}>Ask the browser to keep my data</button>}</section>}
    {!personal && ownKey && <OwnKeyPanel ownKey={ownKey} flash={flash} run={run} />}
    <div className="two">
      <form className="card form" onSubmit={exportBackup}><h2>Export a backup</h2>
        <p className="wide muted small">A file with all records and documents. Add a passphrase to encrypt it; without one, anyone with the file can read it.</p>
        <label>Passphrase (optional, 10 or more characters)<input name="pass" type="password" autoComplete="new-password" minLength={10} /></label>
        <label>Repeat passphrase<input name="pass2" type="password" autoComplete="new-password" /></label>
        <div className="actions"><button>Download backup</button></div></form>
      <form className="card form" onSubmit={importBackup}><h2>Restore a backup</h2>
        <p className="wide muted small">Replaces everything in {personal ? "this space (the one chosen at the top)" : "this browser"} after checking the file.</p>
        <label>Backup file<input name="file" type="file" accept=".json,application/json" required /></label>
        <label>Passphrase, if it has one<input name="pass" type="password" autoComplete="off" /></label>
        <div className="actions"><button>Check backup</button></div>
        {pending && <div className="wide flag amber" role="status"><strong>Backup checked</strong><p>{pending.snapshot.agreements.length} agreements, {pending.snapshot.documents.length} documents, {pending.snapshot.records.length} records. Restoring replaces everything in {personal ? "this space" : "this browser"}.</p>
          <div className="row"><button type="button" onClick={() => run(async () => { await store.replaceAll(pending.snapshot, pending.files); await save(pending.snapshot); setPending(null); flash("Backup restored."); })}>Replace with this backup</button><button type="button" className="secondary" onClick={() => setPending(null)}>Cancel</button></div></div>}</form>
    </div>
    <section className="card"><h2>Sample data and starting again</h2>
      <p className="muted small">The sample is a made up household for trying CoverLens. Removing it keeps anything you added yourself. Starting again deletes everything{personal ? " in your space" : " in this browser"}, including documents.</p>
      <div className="row">
      {hasSample(s) ? <ConfirmButton className="secondary" label="Remove the sample only" confirmLabel="Click again to remove the sample" onConfirm={() => run(async () => { await save(removeSample(s)); flash("Sample removed. Anything you added yourself is kept."); })} />
        : <ConfirmButton className="secondary" label="Show the sample household" confirmLabel={s.agreements.length ? "Click again: this replaces your records with the sample" : "Click again to load the sample"} onConfirm={() => run(async () => { await store.replaceAll(sampleSnapshot(today), new Map()); await save(sampleSnapshot(today)); flash("Sample household loaded. Remove it any time."); })} />}
      <ConfirmButton label="Start again from empty" confirmLabel="Click again: this deletes everything and cannot be undone" onConfirm={() => run(async () => { await store.wipe(); await save(emptySnapshot()); flash(personal ? "Everything in your space deleted. You are starting from empty." : "All CoverLens data deleted from this browser. You are starting from empty."); })} />
    </div></section>
  </>;
}
