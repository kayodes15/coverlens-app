// Backup files: a validated snapshot plus documents, optionally encrypted with a passphrase
// (PBKDF2 SHA-256 and AES-GCM in the browser). Nothing is sent anywhere.
import { z } from "zod";
import { APP_ID, FORMAT, MAX_FILE_BYTES, Snapshot as PublicSnapshot, type Snapshot as SnapshotT } from "./model";
type Schema = { parse(v: unknown): SnapshotT };

export const MAX_BACKUP_CHARS = 200_000_000;
const ITERATIONS = 310_000;
const Plain = z.strictObject({ app: z.literal(APP_ID), format: z.literal(FORMAT), kind: z.literal("backup"), createdOn: z.string(), snapshot: z.unknown(), files: z.array(z.strictObject({ id: z.string(), data: z.string() })) });
const Sealed = z.strictObject({ app: z.literal(APP_ID), format: z.literal(FORMAT), kind: z.literal("encrypted-backup"), kdf: z.strictObject({ name: z.literal("PBKDF2-SHA-256"), iterations: z.number().int().min(100_000).max(5_000_000), salt: z.string() }), iv: z.string(), data: z.string() });

export function toBase64(bytes: Uint8Array): string { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); }
export function fromBase64(text: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4) throw new Error("Backup contains damaged data");
  const s = atob(text), out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out;
}
async function key(passphrase: string, salt: Uint8Array, iterations: number) {
  if (passphrase.length < 10) throw new Error("Use a passphrase of at least 10 characters");
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function makeBackup(s: SnapshotT, files: ReadonlyMap<string, Blob>, createdOn: string, passphrase?: string, schema: Schema = PublicSnapshot): Promise<string> {
  const snapshot = schema.parse(s);
  const list: { id: string; data: string }[] = [];
  for (const d of snapshot.documents) { const b = files.get(d.id); if (!b) throw new Error(`Document "${d.name}" is missing from this browser`); list.push({ id: d.id, data: toBase64(new Uint8Array(await b.arrayBuffer())) }); }
  const plain = JSON.stringify({ app: APP_ID, format: FORMAT, kind: "backup", createdOn, snapshot, files: list });
  if (!passphrase) return plain;
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, await key(passphrase, salt, ITERATIONS), new TextEncoder().encode(plain)));
  return JSON.stringify({ app: APP_ID, format: FORMAT, kind: "encrypted-backup", kdf: { name: "PBKDF2-SHA-256", iterations: ITERATIONS, salt: toBase64(salt) }, iv: toBase64(iv), data: toBase64(data) });
}

export function isEncrypted(text: string): boolean { try { return (JSON.parse(text) as { kind?: string }).kind === "encrypted-backup"; } catch { return false; } }

export async function readBackup(text: string, passphrase?: string, schema: Schema = PublicSnapshot): Promise<{ snapshot: SnapshotT; files: Map<string, Blob> }> {
  if (text.length > MAX_BACKUP_CHARS) throw new Error("Backup file is too large");
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("This is not a CoverLens backup file"); }
  if ((raw as { kind?: string })?.kind === "encrypted-backup") {
    const sealed = Sealed.parse(raw);
    if (!passphrase) throw new Error("This backup is protected: enter its passphrase");
    let plain: ArrayBuffer;
    try { plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(sealed.iv) as BufferSource }, await key(passphrase, fromBase64(sealed.kdf.salt), sealed.kdf.iterations), fromBase64(sealed.data) as BufferSource); }
    catch (e) { if (e instanceof Error && e.message.startsWith("Use a passphrase")) throw e; throw new Error("Wrong passphrase, or the file is damaged"); }
    raw = JSON.parse(new TextDecoder().decode(plain));
  }
  const parsed = Plain.safeParse(raw);
  if (!parsed.success) throw new Error("This is not a CoverLens backup file, or it is from a different version");
  const snapshot = schema.parse(parsed.data.snapshot), files = new Map<string, Blob>();
  const listed = new Map(parsed.data.files.map(f => [f.id, f.data]));
  for (const d of snapshot.documents) {
    const data = listed.get(d.id);
    if (data === undefined) throw new Error(`Backup is missing the file for "${d.name}"`);
    const bytes = fromBase64(data);
    if (bytes.length !== d.size || bytes.length > MAX_FILE_BYTES) throw new Error(`File for "${d.name}" does not match its record`);
    files.set(d.id, new Blob([bytes as BlobPart], { type: d.mime }));
  }
  if (listed.size !== snapshot.documents.length) throw new Error("Backup contains files that no record lists");
  return { snapshot, files };
}
