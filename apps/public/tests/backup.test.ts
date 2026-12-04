import { describe, it, expect } from "vitest";
import { makeBackup, readBackup, isEncrypted } from "../src/backup";
import { sampleSnapshot } from "../src/sample";
const today = "2027-03-10";
function withDoc() {
  const s = sampleSnapshot(today);
  s.documents.push({ id: "doc1", agreementId: "home", name: "schedule.txt", mime: "text/plain", size: 11, addedOn: today });
  return { s, files: new Map([["doc1", new Blob(["hello world"], { type: "text/plain" })]]) };
}
describe("backups", () => {
  it("round trips records and documents", async () => {
    const { s, files } = withDoc();
    const text = await makeBackup(s, files, today);
    expect(isEncrypted(text)).toBe(false);
    const back = await readBackup(text);
    expect(back.snapshot).toEqual(s);
    expect(await back.files.get("doc1")!.text()).toBe("hello world");
  });
  it("encrypts with a passphrase and refuses the wrong one", async () => {
    const { s, files } = withDoc();
    const text = await makeBackup(s, files, today, "correct horse battery");
    expect(isEncrypted(text)).toBe(true);
    expect(text.includes("Home insurance")).toBe(false);
    await expect(readBackup(text, "wrong passphrase!!")).rejects.toThrow("Wrong passphrase");
    await expect(readBackup(text)).rejects.toThrow("protected");
    expect((await readBackup(text, "correct horse battery")).snapshot.agreements.length).toBe(s.agreements.length);
  });
  it("rejects short passphrases, foreign files and tampered documents", async () => {
    const { s, files } = withDoc();
    await expect(makeBackup(s, files, today, "short")).rejects.toThrow("10 characters");
    await expect(readBackup("{\"hello\":1}")).rejects.toThrow("not a CoverLens backup");
    await expect(readBackup("not json")).rejects.toThrow("not a CoverLens backup");
    const plain = JSON.parse(await makeBackup(s, files, today));
    plain.files[0].data = btoa("tampered!!!!x");
    await expect(readBackup(JSON.stringify(plain))).rejects.toThrow("does not match");
  });
  it("refuses to back up when a listed document is missing", async () => { const { s } = withDoc(); await expect(makeBackup(s, new Map(), today)).rejects.toThrow("missing"); });
});
