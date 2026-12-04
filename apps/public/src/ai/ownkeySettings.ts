// Settings for own key AI, kept in this browser only. The key is never part of the records or
// of a backup. By default it is held only while the page is open; "remember" keeps it in this
// browser's local storage until the person switches AI off.
const KEY = "coverlens-ai-key", CAP = "coverlens-ai-cap-pence", SPEND = "coverlens-ai-spend";
let memoryKey: string | null = null;
const get = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const set = (k: string, v: string) => { try { localStorage.setItem(k, v); return true; } catch { return false; } };
const del = (k: string) => { try { localStorage.removeItem(k); } catch { /* nothing kept */ } };

export const DEFAULT_CAP_PENCE = 500;
export const looksLikeKey = (k: string) => /^sk-ant-[A-Za-z0-9_-]{20,}$/.test(k.trim());
export function savedKey(): string | null { return memoryKey ?? get(KEY); }
export function keyRemembered(): boolean { return !!get(KEY); }
export function rememberKey(key: string, remember: boolean) {
  memoryKey = key.trim();
  if (remember) set(KEY, memoryKey); else del(KEY);
}
export function forgetKey() { memoryKey = null; del(KEY); }
export function capPence(): number { const n = Number(get(CAP)); return Number.isInteger(n) && n > 0 ? n : DEFAULT_CAP_PENCE; }
export function setCapPence(p: number) { set(CAP, String(Math.max(1, Math.round(p)))); }
/** Spending this month in millionths of a dollar, as recorded after each call. */
export function readSpend(month: string): number {
  try { const x = JSON.parse(get(SPEND) ?? "{}") as { month?: string; micro?: number }; return x.month === month ? Number(x.micro) || 0 : 0; } catch { return 0; }
}
export function addSpend(month: string, micro: number) { set(SPEND, JSON.stringify({ month, micro: readSpend(month) + micro })); }
