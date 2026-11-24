import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import * as audit from "../src/ops/audit.js";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appendSignedControlJournal, controlCheckpointDir, readSignedControlJournal } from "../src/lifecycle/signedControlJournal.js";
import { checkpointDirectory } from "../src/lifecycle/controlCheckpointStorage.js";
import { workspacePathSha256 } from "../src/lifecycle/signedControlJournalRecords.js";
import { openLedger } from "../src/ledger/ledger.js";
import * as storage from "../src/utils/fs.js";

let sandbox: string, ws: string, home: string;
const kind = "guardrail-control" as const;
const input = () => ({ workspace: ws, controlKind: kind, journalDir: join(ws, "journal"), parsePayload: String });
const append = () => appendSignedControlJournal({ ...input(), previous: readSignedControlJournal(input()), payload: "one" });
beforeEach(() => {
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), "amc-storage-")));
  ws = join(sandbox, "work");
  home = join(sandbox, "amc-home");
  mkdirSync(ws);
  vi.stubEnv("HOME", join(sandbox, "os-home"));
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(sandbox, { recursive: true, force: true });
});

it("publishes under the AMC_HOME selected after import and resolves each subsequent home anew", () => {
  const first = append();
  expect(first.checkpointPath?.startsWith(join(home, "control-checkpoints") + sep)).toBe(true);
  expect(existsSync(first.checkpointPath!)).toBe(true);
  const next = join(sandbox, "other-home");
  vi.stubEnv("AMC_HOME", next);
  expect(controlCheckpointDir(ws, kind).startsWith(join(next, "control-checkpoints") + sep)).toBe(true);
  expect(existsSync(join(sandbox, "os-home"))).toBe(false);
});

it("bounds each workspace shard even when many identities share a prefix", () => {
  const root = join(home, "control-checkpoints");
  const seen = new Set<string>(), prefixes = new Set<string>();
  for (let i = 0; seen.size < 40; i++) {
    const work = join(sandbox, "tenant-" + i);
    const digest = workspacePathSha256(work);
    const prefix = digest.slice(0, 3);
    if (!prefix.startsWith("a") || prefixes.has(prefix)) continue;
    prefixes.add(prefix);
    const leaf = checkpointDirectory(work, kind, 16); // one hex digit per component, at most 16 children
    mkdirSync(leaf, { recursive: true });
    seen.add(leaf);
  }
  function check(path: string): void {
    const children = readdirSync(path);
    expect(children.length, relative(root, path)).toBeLessThanOrEqual(16);
    for (const child of children) check(join(path, child));
  }
  check(root);
  expect(seen.size).toBe(40);
});

it("continues the verified flat legacy journal and refuses two workspace histories", () => {
  const first = append();
  const flat = join(home, "control-checkpoints", workspacePathSha256(ws));
  const sharded = dirname(dirname(first.checkpointPath!));
  renameSync(sharded, flat);
  expect(readSignedControlJournal(input()).checkpointSha256).toBe(first.checkpointSha256);
  expect(append().checkpointPath).toBe(join(flat, kind, "000000000002.json"));
  mkdirSync(sharded);
  expect(() => readSignedControlJournal(input())).toThrow(/both legacy and sharded/i);
});

it("refuses a derived shard symlink into the governed workspace", () => {
  const shard = dirname(controlCheckpointDir(ws, kind));
  mkdirSync(dirname(shard), { recursive: true });
  symlinkSync(ws, shard);
  expect(() => append()).toThrow(/outside|symlink/i);
  expect(existsSync(join(ws, kind))).toBe(false);
});

it.each(["EMLINK", "ENOSPC"])("throws and records %s when the pending checkpoint cannot be written", code => {
  const original = storage.writeFileAtomic;
  vi.spyOn(storage, "writeFileAtomic").mockImplementation((file, bytes, mode) => {
    if (file.endsWith("/pending.json")) throw Object.assign(new Error("fixture disk failure"), { code });
    return original(file, bytes, mode);
  });
  expect(append).toThrow(expect.objectContaining({ code, message: expect.stringContaining(code) }));
  const ledger = openLedger(ws);
  try {
    const events = ledger.getAllEvents().filter(row => row.payload_inline?.includes("CONTROL_CHECKPOINT_WRITE_FAILED"));
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0]!.payload_inline!)).toMatchObject({ controlKind: kind, code, operation: "pending.json" });
  } finally { ledger.close(); }
  expect(readSignedControlJournal(input()).integrity).toBe("uninitialized");
});

it("keeps the legacy default for a blank AMC_HOME and honours explicit volumes with both homes set", () => {
  vi.stubEnv("AMC_HOME", "  ");
  const legacy = join(sandbox, "os-home", ".amc", "control-checkpoints");
  expect(controlCheckpointDir(ws, kind).startsWith(legacy + sep)).toBe(true);
  vi.stubEnv("AMC_HOME", home);
  const volume = join(sandbox, "volume");
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", volume);
  expect(controlCheckpointDir(ws, kind).startsWith(volume + sep)).toBe(true);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", " ");
  expect(controlCheckpointDir(ws, kind).startsWith(join(home, "control-checkpoints") + sep)).toBe(true);
});

it.each(["root", "shard"])("refuses a non-directory %s instead of reading it as an empty history", obstruction => {
  const root = join(home, "control-checkpoints");
  const path = obstruction === "root" ? root : join(root, "shards");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "fixture");
  expect(() => readSignedControlJournal(input())).toThrow(/directory/);
});

it("records a failed pending-marker removal and recovers the already committed revision", () => {
  const pending = join(controlCheckpointDir(ws, kind), "pending.json");
  const saved = join(sandbox, "signed-pending");
  expect(() => appendSignedControlJournal({ ...input(), previous: readSignedControlJournal(input()), payload: "one",
    afterCheckpointCommit() {
      renameSync(pending, saved);
      mkdirSync(pending);
    }
  })).toThrow(/EISDIR|EPERM/);
  rmSync(pending, { recursive: true });
  renameSync(saved, pending);
  expect(() => readSignedControlJournal(input())).toThrow(/pending authenticated recovery/i);
  const ledger = openLedger(ws);
  try {
    const event = ledger.getAllEvents().find(row => row.payload_inline?.includes("CONTROL_CHECKPOINT_WRITE_FAILED"));
    expect(JSON.parse(event?.payload_inline ?? "{}")).toMatchObject({ code: expect.stringMatching(/^(?:EISDIR|EPERM)$/), operation: "remove pending.json" });
  } finally { ledger.close(); }
  expect(readSignedControlJournal({ ...input(), recoverPendingPublication: true })).toMatchObject({ revision: 1, integrity: "trusted" });
});

it("preserves both failures when the checkpoint and the workspace audit are unavailable", () => {
  const original = storage.writeFileAtomic;
  const cause = Object.assign(new Error("fixture checkpoint full"), { code: "ENOSPC" });
  const auditFailure = new Error("fixture audit full");
  vi.spyOn(storage, "writeFileAtomic").mockImplementation((file, bytes, mode) => {
    if (file.endsWith("/pending.json")) throw cause;
    return original(file, bytes, mode);
  });
  vi.spyOn(audit, "appendOpsAuditEvent").mockImplementation(() => { throw auditFailure; });
  const output = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  expect(append).toThrow(expect.objectContaining({ cause, errors: [cause, auditFailure] }));
  expect(output).toHaveBeenCalledWith(expect.stringContaining("CONTROL_CHECKPOINT_AUDIT_FAILED"));
});

it("refuses an empty fallback HOME instead of resolving checkpoints relative to the current directory", () => {
  vi.stubEnv("HOME", "");
  vi.stubEnv("AMC_HOME", " ");
  expect(() => controlCheckpointDir(ws, kind)).toThrow(/set AMC_HOME/i);
  vi.stubEnv("AMC_HOME", home);
  expect(controlCheckpointDir(ws, kind).startsWith(home + sep)).toBe(true);
  vi.stubEnv("AMC_HOME", "");
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(sandbox, "volume"));
  expect(controlCheckpointDir(ws, kind).startsWith(join(sandbox, "volume") + sep)).toBe(true);
});

it("requires a migration or explicit pin before an implicit home change hides flat external history", () => {
  const legacy = join(sandbox, "os-home", ".amc", "control-checkpoints");
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", legacy);
  const first = append();
  const flat = join(legacy, workspacePathSha256(ws));
  renameSync(dirname(dirname(first.checkpointPath!)), flat);
  rmSync(input().journalDir, { recursive: true });
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", undefined);
  expect(() => readSignedControlJournal(input())).toThrow(/checkpoint history.*AMC_CONTROL_CHECKPOINT_DIR/i);
  expect(existsSync(join(home, "control-checkpoints"))).toBe(false);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", legacy);
  expect(() => readSignedControlJournal(input())).toThrow(/truncated behind checkpoint revision 1/i);
});

it("refuses an explicit checkpoint root inside an alternate-cased workspace path", () => {
  const alias = join(sandbox, "WORK");
  const governed = existsSync(alias) ? alias : ws;
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(governed, "checkpoint"));
  expect(() => controlCheckpointDir(governed, kind)).toThrow(/outside the governed workspace/i);
});
