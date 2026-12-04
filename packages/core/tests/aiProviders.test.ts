// The AI services for the public edition, with each service simulated: request shape, reply
// reading and cost, and that a local model can only be one of the two known programs.
import { describe, it, expect, afterEach, vi } from "vitest";
import { GeminiProvider, ChatCompletionsProvider, LimitedProvider, makeProvider, AiServiceError } from "../src/ai";

type Call = { url: string; init: RequestInit & { targetAddressSpace?: string } };
function serve(status: number, body: unknown) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(JSON.stringify(body), { status }); });
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

describe("Google Gemini", () => {
  it("sends the key in a header, the instructions as system text, and leaves out thinking", async () => {
    const calls = serve(200, { candidates: [{ content: { parts: [{ text: "plan", thought: true }, { text: "[]" }] } }], usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 30, thoughtsTokenCount: 70 } });
    const r = await new GeminiProvider("AIza-test", "gemini-3.8-flash").complete("rules", "document", 500);
    expect(r).toEqual({ text: "[]", inputTokens: 1200, outputTokens: 100 });
    expect(calls[0]!.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent");
    expect((calls[0]!.init.headers as Record<string, string>)["x-goog-api-key"]).toBe("AIza-test");
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.system_instruction.parts[0].text).toBe("rules"); expect(body.generationConfig.maxOutputTokens).toBe(500);
  });
  it("passes on the service's own reason when it refuses", async () => {
    serve(400, { error: { message: "API key not valid" } });
    await expect(new GeminiProvider("bad", "m").complete("s", "u", 10)).rejects.toThrow(AiServiceError);
  });
});

describe("OpenRouter and local models", () => {
  it("OpenRouter: bearer key, chat format, and the real cost it reports", async () => {
    const calls = serve(200, { choices: [{ message: { content: "{}" } }], usage: { prompt_tokens: 900, completion_tokens: 40, cost: 0.0031 } });
    const r = await makeProvider({ kind: "openrouter", key: "sk-or-test", model: "openai/gpt-5.4" }).complete("rules", "doc", 300);
    expect(r).toEqual({ text: "{}", inputTokens: 900, outputTokens: 40, costMicroUsd: 3100 });
    expect(calls[0]!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer sk-or-test");
    expect(JSON.parse(String(calls[0]!.init.body)).messages.map((m: { role: string }) => m.role)).toEqual(["system", "user"]);
  });
  it("local: no key sent, marked as a request to this computer", async () => {
    const calls = serve(200, { choices: [{ message: { content: "[]" } }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
    await makeProvider({ kind: "local", key: "", model: "llama3.3", baseUrl: "http://localhost:11434/v1" }).complete("s", "u", 10);
    expect(calls[0]!.url).toBe("http://localhost:11434/v1/chat/completions");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBeUndefined();
    expect(calls[0]!.init.targetAddressSpace).toBe("loopback");
  });
  it("local: only Ollama or LM Studio on this computer", () => {
    expect(() => makeProvider({ kind: "local", key: "", model: "m", baseUrl: "https://example.org/v1" })).toThrow(/Ollama or LM Studio/);
    expect(new ChatCompletionsProvider("http://localhost:1234/v1", null, "m").model).toBe("m");
  });
});

describe("ChatGPT choice and local size guard", () => {
  it("ChatGPT goes through OpenRouter with an OpenAI model", async () => {
    const calls = serve(200, { choices: [{ message: { content: "[]" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    await makeProvider({ kind: "chatgpt", key: "sk-or-test", model: "openai/gpt-5.4" }).complete("s", "u", 5);
    expect(calls[0]!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(JSON.parse(String(calls[0]!.init.body)).model).toBe("openai/gpt-5.4");
  });
  it("a local model is never sent more than it can read", async () => {
    const calls = serve(200, { choices: [{ message: { content: "[]" } }] });
    const p = new LimitedProvider(new ChatCompletionsProvider("http://127.0.0.1:11434/v1", null, "llama3.3"), 50);
    await expect(p.complete("rules", "x".repeat(100), 10)).rejects.toThrow(/too long for the local model/);
    expect(calls).toHaveLength(0);
    await p.complete("rules", "short", 10); expect(calls).toHaveLength(1); expect(p.model).toBe("llama3.3");
  });
});
