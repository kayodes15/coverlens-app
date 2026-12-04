// Own key AI in the browser (Stage 4), with a stand in for Anthropic: the same checks as the
// private edition, the monthly limit, and medical documents only with permission.
import { describe, it, expect, beforeEach } from "vitest";
import { makeOwnKeyAi } from "../src/ai/ownkey";
import { MemoryStore } from "../src/store";
import { emptySnapshot, Snapshot } from "../src/model";

const storage = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) };
const TEXT = "Example Mutual home insurance policy schedule.\nThe excess is £250 for each claim.\nAccidental damage is covered in full under this section.\n";
function fake(reply: unknown) { const f = { calls: 0, model: "stand-in", async complete() { f.calls++; return { text: JSON.stringify(reply), inputTokens: 3000, outputTokens: 400 }; } }; return f; }
async function household(category = "home") {
  const store = new MemoryStore(), s = emptySnapshot();
  s.agreements.push({ id: "a1", name: "Home insurance", provider: "Example Mutual", category } as never);
  s.versions.push({ id: "v1", agreementId: "a1", status: "accepted", startDate: "2026-01-01", subject: "household" } as never);
  s.documents.push({ id: "d1", agreementId: "a1", name: "schedule.txt", mime: "text/plain", size: TEXT.length, addedOn: "2026-12-04" } as never);
  const next = Snapshot.parse(s); await store.putFile("d1", new Blob([TEXT], { type: "text/plain" }), next); await store.save(next);
  return store;
}
const now = () => Date.parse("2026-12-04T12:00:00Z");
beforeEach(() => storage.clear());

describe("own key AI", () => {
  it("reads a document, keeps only findings whose quotes are on the page, and saves confirmed ones", async () => {
    const store = await household(), p = fake([
      { field: "excess_pence", value: 25000, page: 1, quote: "The excess is £250 for each claim" },
      { field: "fire", value: "covered", page: 1, quote: "Fire is covered up to one million pounds" }]);
    const ai = makeOwnKeyAi(store, { key: "k", capPence: 500, provider: p, now });
    const r = await ai.extract("d1", "a1", false);
    expect(r.proposals.map(x => [x.field, x.check])).toEqual([["excess_pence", "quote_found"], ["fire", "quote_not_found"]]);
    await expect(ai.confirm(r.id, [r.proposals[1]!.id])).rejects.toThrow(/Cannot confirm/);
    const again = await ai.extract("d1", "a1", false);
    await ai.confirm(again.id, [again.proposals[0]!.id]);
    const s = await store.load();
    expect(s.facts.map(f => [f.field, f.value, f.verification])).toEqual([["excess_pence", 25000, "confirmed"]]);
    expect((await ai.status()).spentPence).toBeGreaterThan(0);
  });
  it("shows an answer only when every quote it cites is on its page", async () => {
    const store = await household();
    const good = makeOwnKeyAi(store, { key: "k", capPence: 500, provider: fake({ found: true, answer: "£250.", sources: [{ doc: 1, page: 1, quote: "The excess is £250 for each claim" }] }), now });
    expect(await good.ask("What is my excess?", null, false)).toMatchObject({ found: true, answer: "£250." });
    const bad = makeOwnKeyAi(store, { key: "k", capPence: 500, provider: fake({ found: true, answer: "£99.", sources: [{ doc: 1, page: 1, quote: "The excess is £99 for each and every claim" }] }), now });
    expect(await bad.ask("What is my excess?", null, false)).toMatchObject({ found: false, reason: "unchecked" });
  });
  it("stops at the monthly limit before calling Anthropic", async () => {
    const store = await household(), p = fake([]);
    const ai = makeOwnKeyAi(store, { key: "k", capPence: 1, provider: p, now });
    await expect(ai.extract("d1", "a1", false)).rejects.toThrow(/AI limit/);
    expect(p.calls).toBe(0);
  });
  it("reads life and health documents only with permission", async () => {
    const store = await household("life"), p = fake([]);
    const ai = makeOwnKeyAi(store, { key: "k", capPence: 500, provider: p, now });
    await expect(ai.extract("d1", "a1", false)).rejects.toThrow(/medical details/);
    await expect(ai.ask("Am I covered?", null, false)).rejects.toThrow(/medical details/);
    expect(p.calls).toBe(0);
  });
});

describe("other AI services", () => {
  it("uses the cost the service reports, when it reports one", async () => {
    const store = await household();
    const p = { model: "openai/gpt-5.4", async complete() { return { text: "[]", inputTokens: 100, outputTokens: 10, costMicroUsd: 250_000 }; } };
    const ai = makeOwnKeyAi(store, { kind: "openrouter", key: "k", capPence: 500, provider: p, now });
    await ai.extract("d1", "a1", false);
    expect((await ai.status()).spentPence).toBe(20);   // 25 cents at 80p a dollar
  });
  it("a model on this computer is free, so the monthly limit does not stop it", async () => {
    const store = await household(), p = fake([]);
    const ai = makeOwnKeyAi(store, { kind: "local", key: "", model: "llama3.3", capPence: 1, provider: p, now });
    await ai.extract("d1", "a1", false);
    expect(p.calls).toBe(1); expect((await ai.status()).spentPence).toBe(0);
  });
});
