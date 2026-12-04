// The AI services the public edition can use with the person's own key. No network code here,
// so the settings page can show the choices without loading the AI connector.
export type AiKind = "anthropic" | "chatgpt" | "gemini" | "openrouter" | "local";
/** The services the public edition can use with the person's own key, and their usual prices
 *  (US dollars per million tokens, rounded up so the monthly limit errs on the safe side). */
export const AI_SERVICES: Record<AiKind, { label: string; model: string; keyHint: string; keyPattern: RegExp | null; inUsdPerM: number; outUsdPerM: number; keyUrl: string }> = {
  anthropic: { label: "Anthropic (Claude)", model: "claude-sonnet-5-5", keyHint: "sk-ant-...", keyPattern: /^sk-ant-[A-Za-z0-9_-]{20,}$/, inUsdPerM: 2, outUsdPerM: 10, keyUrl: "console.anthropic.com" },
  // OpenAI's own API refuses calls from web pages, so ChatGPT's models are reached through OpenRouter.
  chatgpt: { label: "ChatGPT (OpenAI, through OpenRouter)", model: "openai/gpt-5.4", keyHint: "sk-or-...", keyPattern: /^sk-or-[A-Za-z0-9_-]{20,}$/, inUsdPerM: 2.5, outUsdPerM: 15, keyUrl: "openrouter.ai" },
  gemini: { label: "Google Gemini", model: "gemini-3.8-flash", keyHint: "AIza...", keyPattern: /^AIza[A-Za-z0-9_-]{30,}$/, inUsdPerM: 0.75, outUsdPerM: 3.75, keyUrl: "aistudio.google.com" },
  openrouter: { label: "OpenRouter (many models)", model: "openai/gpt-5.4", keyHint: "sk-or-...", keyPattern: /^sk-or-[A-Za-z0-9_-]{20,}$/, inUsdPerM: 2.5, outUsdPerM: 15, keyUrl: "openrouter.ai" },
  local: { label: "A model on this computer (Ollama or LM Studio)", model: "", keyHint: "", keyPattern: null, inUsdPerM: 0, outUsdPerM: 0, keyUrl: "" },
};
export const LOCAL_SERVERS = { ollama: "http://localhost:11434/v1", lmstudio: "http://localhost:1234/v1" } as const;
