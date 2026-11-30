import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ReadBeforeEditLedger } from "../src/tools/builtin/readBeforeEdit.js";

/**
 * Read-before-edit: an edit is allowed only over the bytes the agent read, checked against the file as it is now (or, for
 * a confined call, the digest its held read verified). Every refusal says what to do next.
 */
let dir: string;
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-read-before-edit-"))); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe("mayEdit against the file on disk", () => {
  it("refuses a file deleted since it was read", () => {
    const ledger = new ReadBeforeEditLedger();
    const path = join(dir, "a.txt");
    writeFileSync(path, "one");
    ledger.recordRead("agent", path, Buffer.from("one"));
    unlinkSync(path);
    expect(ledger.mayEdit("agent", path)).toEqual({ ok: false, reason: `"${path}" no longer exists — read it again, then retry` });
  });

  it("refuses with the reason when the path is no longer a regular file", () => {
    const ledger = new ReadBeforeEditLedger();
    const path = join(dir, "a.txt");
    writeFileSync(path, "one");
    ledger.recordRead("agent", path, Buffer.from("one"));
    unlinkSync(path);
    mkdirSync(path);
    const verdict = ledger.mayEdit("agent", path);
    expect(verdict).toEqual({ ok: false, reason: `"${path}" is not a regular file; refusing filesystem access` });
  });
});

describe("mayEdit with a held read's digest (a confined call)", () => {
  it("allows the bytes read, and refuses a changed or absent file without reading by path", () => {
    const ledger = new ReadBeforeEditLedger();
    const path = join(dir, "held.txt");
    ledger.recordReadDigest("agent", path, sha("one"));
    expect(ledger.mayEdit("agent", path, undefined, { current: sha("one") })).toEqual({ ok: true });
    expect(ledger.mayEdit("agent", path, undefined, { current: sha("two") })).toEqual({ ok: false, reason: `"${path}" changed since you read it — read it again, then retry` });
    expect(ledger.mayEdit("agent", path, undefined, { current: null })).toEqual({ ok: false, reason: `"${path}" no longer exists — read it again, then retry` });
  });
});

describe("touchedPaths", () => {
  it("lists every file any agent read, once, up to the limit", () => {
    const ledger = new ReadBeforeEditLedger();
    for (const name of ["a", "b", "c"]) writeFileSync(join(dir, name), name);
    ledger.recordRead("one", join(dir, "a"), Buffer.from("a"));
    ledger.recordRead("one", join(dir, "b"), Buffer.from("b"));
    ledger.recordRead("two", join(dir, "a"), Buffer.from("a"));
    ledger.recordRead("two", join(dir, "c"), Buffer.from("c"));
    expect(ledger.touchedPaths().sort()).toEqual([join(dir, "a"), join(dir, "b"), join(dir, "c")]);
    expect(ledger.touchedPaths(2)).toHaveLength(2);
  });
});
