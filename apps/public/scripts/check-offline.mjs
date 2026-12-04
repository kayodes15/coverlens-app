// Release gate for the public build. The page itself cannot send data anywhere: no network code
// outside the offline worker, and a CSP that allows connections only to the AI services a person
// can choose (Anthropic, Google Gemini, OpenRouter, or a model on their own computer). Those are
// used only by the own key AI files, which the page loads only after the person switches AI on.
const CONNECT = ["https://api.anthropic.com", "https://generativelanguage.googleapis.com", "https://openrouter.ai", "http://localhost:11434", "http://127.0.0.1:11434", "http://localhost:1234", "http://127.0.0.1:1234"];
const AI_HOSTS = new Set(CONNECT.map(u => new URL(u).hostname));
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, extname, basename } from "node:path";

const dir = process.argv[2] ?? "dist";
const files = []; (function walk(d) { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : files.push(p); } })(dir);
const problems = [];
const API = [/\bfetch\s*\(/, /XMLHttpRequest/, /\bWebSocket\b/, /\bEventSource\b/, /sendBeacon/, /\bimportScripts\b/, /RTCPeerConnection/];
// The own key AI files: the connector (the only file that may name api.anthropic.com) and the
// PDF reader with its worker (network code inside the library, unused: documents are passed as data).
const AI_CONNECTOR = /^ownkey-[\w-]+\.js$/, PDF_READER = /^pdf(\.worker\.min)?-[\w-]+\.m?js$/;
// Identifier strings that are not connections: React error links, JSON Schema ids in zod, and XML
// namespaces and examples inside the PDF reader.
// Links a person may choose to open from the About page (the source code and the sister project);
// they are not connections, and the CSP would block any connection to them.
const NAMES = /^(react\.dev|reactjs\.org|www\.w3\.org|json-schema\.org|github\.com|costlens\.samuelaikulola\.com)$/i, PDF_NAMES = /^(www\.xfa\.org|ns\.adobe\.com|www\.apache\.org|foo\.bar|example\.com)$/i;
const seen = { connector: 0, reader: 0 };
for (const f of files) {
  const ext = extname(f), name = basename(f); if (![".js", ".mjs", ".html"].includes(ext)) continue;
  const text = readFileSync(f, "utf8"), connector = AI_CONNECTOR.test(name), reader = PDF_READER.test(name);
  if (connector) seen.connector++; if (reader) seen.reader++;
  const networkOk = connector || reader || (name === "sw.js");
  for (const re of API) if (re.test(text) && !(networkOk && (connector || reader || String(re) === String(API[0])))) problems.push(`${f}: uses ${re}`);
  for (const m of text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) {
    const host = m[1];
    if (NAMES.test(host) || (reader && PDF_NAMES.test(host))) continue;
    if (AI_HOSTS.has(host) && (connector || name === "index.html")) continue;
    // The local model choices (localhost addresses) are shown in settings; the CSP limits the ports.
    if ((host === "localhost" || host === "127.0.0.1") && /index-[\w-]+\.js$/.test(name)) continue;
    problems.push(`${f}: refers to ${m[0]}`);
  }
}
const html = readFileSync(join(dir, "index.html"), "utf8");
const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] ?? "";
const connect = /connect-src ([^;]+)/.exec(csp)?.[1]?.trim();
if (connect !== CONNECT.join(" ")) problems.push(`index.html: CSP connect-src must be exactly the AI services (found ${connect ?? "none"})`);
if ((/script-src ([^;]+)/.exec(csp)?.[1] ?? "").trim() !== "'self'") problems.push("index.html: script-src must be 'self' only");
if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html.replace(/<script[^>]*type="application\/ld\+json"[^>]*>/gi, ""))) problems.push("index.html: inline script found");
// The Cloudflare headers file must say the same as the page.
try {
  const headers = readFileSync(join(dir, "_headers"), "utf8"), hc = /connect-src ([^;\n]+)/.exec(headers)?.[1]?.trim();
  if (hc !== CONNECT.join(" ")) problems.push(`_headers: CSP connect-src must be exactly the AI services (found ${hc ?? "none"})`);
  if (!/frame-ancestors 'none'/.test(headers)) problems.push("_headers: CSP must forbid framing");
} catch { problems.push("_headers: missing"); }
const sw = readFileSync(join(dir, "sw.js"), "utf8");
if (!/url\.origin !== self\.location\.origin/.test(sw)) problems.push("sw.js: must ignore other origins");
if (seen.connector !== 1) problems.push(`expected one own key AI file, found ${seen.connector}`);
// The entry bundle must not contain the connector: it is loaded on demand only.
for (const f of files.filter(x => /index-[\w-]+\.js$/.test(x))) if (/api\.anthropic\.com|generativelanguage|openrouter\.ai\/api|x-api-key|x-goog-api-key/.test(readFileSync(f, "utf8"))) problems.push(`${f}: the AI connector must not be in the entry bundle`);
if (problems.length) { console.error("Release check FAILED:\n" + problems.join("\n")); process.exit(1); }
console.log(`Release check passed: ${files.length} files; no network code outside the offline worker and the on demand own key AI files; CSP connect-src limited to the ${CONNECT.length} AI service addresses.`);
