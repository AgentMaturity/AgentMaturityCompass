import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import * as audit from "../src/ops/audit.js";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  appendSignedControlJournal, controlCheckpointDir, readSignedControlJournal, signedControlPendingPath, signedControlTrustPinPath
} from "../src/lifecycle/signedControlJournal.js";
import { prepareCheckpointWriteDirectory } from "../src/lifecycle/controlCheckpointStorage.js";
import { workspacePathSha256 } from "../src/lifecycle/signedControlJournalRecords.js";
import { openLedger } from "../src/ledger/ledger.js";
import { activateKillSwitch, killSwitchDenial } from "../src/runtime/killSwitch.js";
import * as storage from "../src/utils/fs.js";

const mkdirFaults = vi.hoisted(() => new Map<string, string>());
const deviceOverrides = vi.hoisted(() => new Map<string, number>());
const simulatedWindowsHome = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("node:os", async importOriginal => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => simulatedWindowsHome.value ?? actual.homedir() };
});
vi.mock("node:fs", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    mkdirSync(path: Parameters<typeof actual.mkdirSync>[0], options?: Parameters<typeof actual.mkdirSync>[1]) {
      const code = mkdirFaults.get(String(path));
      if (code) throw Object.assign(new Error("fixture directory creation failure"), { code });
      return actual.mkdirSync(path, options);
    },
    lstatSync(...args: unknown[]) {
      const actualStat = Reflect.apply(actual.lstatSync, undefined, args) as import("node:fs").Stats | undefined;
      const dev = deviceOverrides.get(String(args[0]));
      return actualStat && dev !== undefined ? Object.create(actualStat, { dev: { value: dev } }) as import("node:fs").Stats : actualStat;
    }
  };
});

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
  vi.stubEnv("USERPROFILE", join(sandbox, "os-home"));
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", undefined);
});
afterEach(() => {
  mkdirFaults.clear();
  deviceOverrides.clear();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(sandbox, { recursive: true, force: true });
});

it("publishes under the AMC_HOME selected after import and resolves each subsequent home anew", () => {
  const first = append();
  expect(first.checkpointPath).toBe(join(home, "control-checkpoints", workspacePathSha256(ws), kind, "000000000001.json"));
  expect(existsSync(first.checkpointPath!)).toBe(true);
  const next = join(sandbox, "other-home");
  vi.stubEnv("AMC_HOME", next);
  expect(controlCheckpointDir(ws, kind).startsWith(join(next, "control-checkpoints") + sep)).toBe(true);
  expect(existsSync(join(sandbox, "os-home"))).toBe(false);
});

it.each(["EMLINK", "ENOSPC"])("falls back only when creating a new flat workspace address returns %s", code => {
  const root = join(home, "control-checkpoints");
  const digest = workspacePathSha256(ws);
  const shard = join(root + ".shards", ...digest.match(/.{1,3}/g)!, kind);
  mkdirFaults.set(join(root, digest), code);
  mkdirFaults.set(join(root, "shards"), code); // A completely saturated directory cannot even create its shard root.
  const output = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const first = append();
  expect(first.checkpointPath).toBe(join(shard, "000000000001.json"));
  expect(existsSync(join(root, digest))).toBe(false);
  expect(readSignedControlJournal(input()).checkpointSha256).toBe(first.checkpointSha256);
  mkdirFaults.clear();
  expect(append().checkpointPath).toBe(join(shard, "000000000002.json"));
  expect(output).toHaveBeenCalledWith(expect.stringContaining("Older AMC versions cannot read this workspace's checkpoints"));
  const ledger = openLedger(ws);
  try {
    const events = ledger.getAllEvents().filter(row => row.payload_inline?.includes("CONTROL_CHECKPOINT_SHARD_FALLBACK"));
    expect(events.map(row => JSON.parse(row.payload_inline!))).toEqual([
      expect.objectContaining({ code, phase: "attempt" }), expect.objectContaining({ code, phase: "published" }),
    ]);
  } finally { ledger.close(); }
});

it("fails loudly on other flat-directory creation errors without selecting a shard", () => {
  const root = join(home, "control-checkpoints");
  mkdirFaults.set(join(root, workspacePathSha256(ws)), "EACCES");
  expect(append).toThrow(expect.objectContaining({ code: "EACCES" }));
  expect(existsSync(root + ".shards")).toBe(false);
});

it("refuses ENOSPC fallback to a sibling on a different filesystem", () => {
  const root = join(home, "control-checkpoints");
  mkdirFaults.set(join(root, workspacePathSha256(ws)), "ENOSPC");
  deviceOverrides.set(root, 0x7fffffff);
  expect(append).toThrow(expect.objectContaining({ code: "ENOSPC", cause: expect.objectContaining({ message: expect.stringContaining("different filesystem") }) }));
  expect(existsSync(root + ".shards")).toBe(false);
});

it("keeps the checkpoint unpublished when a shard-fallback audit cannot be written", () => {
  const root = join(home, "control-checkpoints");
  mkdirFaults.set(join(root, workspacePathSha256(ws)), "EMLINK");
  vi.spyOn(audit, "appendOpsAuditEvent").mockImplementation(record => {
    throw new Error("fixture audit failure " + record.auditType);
  });
  expect(append).toThrow(expect.objectContaining({
    cause: expect.objectContaining({ message: expect.stringContaining("CONTROL_CHECKPOINT_SHARD_FALLBACK") })
  }));
  expect(existsSync(root + ".shards")).toBe(false);
  expect(readSignedControlJournal(input()).integrity).toBe("uninitialized");
});

it.each(["directory", "payload"])("records an attempted fallback and a loud failure when the overflow %s is full", fault => {
  const root = join(home, "control-checkpoints"), digest = workspacePathSha256(ws);
  const shard = join(root + ".shards", ...digest.match(/.{1,3}/g)!);
  const checkpoint = join(shard, kind, "000000000001.json");
  mkdirFaults.set(join(root, digest), "ENOSPC");
  const output = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  if (fault === "directory") mkdirFaults.set(shard, "ENOSPC");
  else {
    const write = storage.writeFileAtomic;
    vi.spyOn(storage, "writeFileAtomic").mockImplementation((file, bytes, mode) => {
      if (file === checkpoint) throw Object.assign(new Error("fixture full volume"), { code: "ENOSPC" });
      return write(file, bytes, mode);
    });
  }
  expect(append).toThrow(expect.objectContaining({ code: "ENOSPC" }));
  expect(existsSync(checkpoint)).toBe(false);
  expect(output).toHaveBeenCalledWith(expect.stringContaining("CONTROL_CHECKPOINT_WRITE_FAILED"));
  const ledger = openLedger(ws);
  try {
    const auditRows = ledger.getAllEvents().filter(row => row.payload_inline?.includes("CONTROL_CHECKPOINT_"));
    expect(auditRows.map(row => JSON.parse(row.payload_inline!))).toEqual([
      expect.objectContaining({ auditType: "CONTROL_CHECKPOINT_SHARD_FALLBACK", phase: "attempt", code: "ENOSPC",
        warning: expect.stringMatching(/trying.*overflow/i) }),
      expect.objectContaining({ auditType: "CONTROL_CHECKPOINT_WRITE_FAILED", code: "ENOSPC" }),
    ]);
  } finally { ledger.close(); }
});

it("uses the shard fallback for an emergency kill when the flat workspace address is full", async () => {
  vi.stubEnv("AMC_NO_SIGN", "1");
  const root = join(home, "control-checkpoints");
  const digest = workspacePathSha256(ws);
  mkdirFaults.set(join(root, digest), "EMLINK");
  const record = await activateKillSwitch({
    workspace: ws, issuedBy: "fixture", scope: { kind: "workspace", id: "workspace" },
    mode: "stop_all", reason: "fixture", incidentId: null,
  });
  const mirror = join(root + ".shards", ...digest.match(/.{1,3}/g)!, "kill-switch");
  expect(existsSync(join(mirror, `${record.killId}.json`))).toBe(true);
  rmSync(join(ws, ".amc", "runtime", "kill-switch"), { recursive: true });
  expect(killSwitchDenial(ws, { kind: "model", agentId: "default", providerId: null })).toContain(record.killId);
});

it("bounds each workspace shard even when many identities share a prefix", () => {
  const root = join(home, "control-checkpoints");
  vi.spyOn(audit, "appendOpsAuditEvent").mockReturnValue({ eventId: "fixture", eventHash: "fixture" });
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const seen = new Set<string>(), prefixes = new Set<string>();
  for (let i = 0; seen.size < 40; i++) {
    const work = join(sandbox, "tenant-" + i);
    const digest = workspacePathSha256(work);
    const prefix = digest.slice(0, 3);
    if (!prefix.startsWith("a") || prefixes.has(prefix)) continue;
    prefixes.add(prefix);
    mkdirFaults.set(join(root, digest), "EMLINK");
    const leaf = prepareCheckpointWriteDirectory(work, kind, 16); // one hex digit per component, at most 16 children
    mkdirSync(leaf, { recursive: true });
    seen.add(leaf);
  }
  function check(path: string): void {
    const children = readdirSync(path);
    expect(children.length, relative(root, path)).toBeLessThanOrEqual(16);
    for (const child of children) check(join(path, child));
  }
  check(root + ".shards");
  expect(seen.size).toBe(40);
});

it("continues the verified flat legacy journal and refuses two workspace histories", () => {
  const first = append();
  const root = join(home, "control-checkpoints");
  const digest = workspacePathSha256(ws);
  const flat = join(root, digest);
  const sharded = join(root, "shards", ...digest.match(/.{1,3}/g)!);
  const initial = dirname(dirname(first.checkpointPath!));
  if (initial !== flat) renameSync(initial, flat);
  expect(readSignedControlJournal(input()).checkpointSha256).toBe(first.checkpointSha256);
  expect(append().checkpointPath).toBe(join(flat, kind, "000000000002.json"));
  mkdirSync(sharded, { recursive: true });
  expect(() => readSignedControlJournal(input())).toThrow(/multiple control checkpoint histories/i);
});

it("keeps the existing in-root sharded journal with no flat replacement", () => {
  const root = join(home, "control-checkpoints");
  const digest = workspacePathSha256(ws);
  const priorShard = join(root, "shards", ...digest.match(/.{1,3}/g)!);
  const first = append();
  const initial = dirname(dirname(first.checkpointPath!));
  if (initial !== priorShard) {
    mkdirSync(dirname(priorShard), { recursive: true });
    renameSync(initial, priorShard);
  }
  expect(readSignedControlJournal(input()).checkpointSha256).toBe(first.checkpointSha256);
  expect(append().checkpointPath).toBe(join(priorShard, kind, "000000000002.json"));
  expect(existsSync(join(root, digest))).toBe(false);
});

it("refuses a derived shard symlink into the governed workspace", () => {
  const root = join(home, "control-checkpoints");
  const shard = join(root + ".shards", ...workspacePathSha256(ws).match(/.{1,3}/g)!);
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

it.runIf(process.platform !== "win32")("refuses an empty fallback HOME instead of resolving checkpoints relative to the current directory", () => {
  vi.stubEnv("HOME", "");
  vi.stubEnv("AMC_HOME", " ");
  expect(() => controlCheckpointDir(ws, kind)).toThrow(/set AMC_CONTROL_CHECKPOINT_DIR/i);
  vi.stubEnv("AMC_HOME", home);
  expect(() => controlCheckpointDir(ws, kind)).toThrow(/set AMC_CONTROL_CHECKPOINT_DIR/i);
  vi.stubEnv("AMC_HOME", "");
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(sandbox, "volume"));
  expect(controlCheckpointDir(ws, kind).startsWith(join(sandbox, "volume") + sep)).toBe(true);
});

it("uses the home returned by Node on Windows even when HOME differs", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  simulatedWindowsHome.value = join(sandbox, "windows-home");
  vi.stubEnv("AMC_HOME", undefined);
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  try {
    expect(controlCheckpointDir(ws, kind)).toBe(join(simulatedWindowsHome.value, ".amc", "control-checkpoints", workspacePathSha256(ws), kind));
  } finally {
    Object.defineProperty(process, "platform", platform);
    simulatedWindowsHome.value = undefined;
  }
});

it.runIf(process.platform !== "win32")("preserves valid spaces in the previous default HOME path", () => {
  const account = join(sandbox, "account home ");
  vi.stubEnv("HOME", account);
  vi.stubEnv("AMC_HOME", undefined);
  expect(append().checkpointPath).toBe(join(account, ".amc", "control-checkpoints", workspacePathSha256(ws), kind, "000000000001.json"));
});

it("refuses ambiguous histories across the old account root and an implicit new AMC_HOME", () => {
  const digest = workspacePathSha256(ws);
  const account = join(sandbox, "os-home", ".amc", "control-checkpoints");
  mkdirSync(join(account, digest), { recursive: true });
  const current = join(home, "control-checkpoints");
  mkdirSync(join(current, "shards", ...digest.match(/.{1,3}/g)!), { recursive: true });
  expect(() => controlCheckpointDir(ws, kind)).toThrow(/both.*account-home.*AMC_HOME.*histories/i);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", account);
  expect(controlCheckpointDir(ws, kind)).toBe(join(account, digest, kind));
});

it.each([false, true])("keeps flat account-home history across the AMC_HOME change and audits once (JSON %s)", json => {
  const legacy = join(sandbox, "os-home", ".amc", "control-checkpoints");
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", legacy);
  const first = append();
  const flat = join(legacy, workspacePathSha256(ws));
  const initial = dirname(dirname(first.checkpointPath!));
  if (initial !== flat) renameSync(initial, flat);
  const output = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", undefined);
  const argv = process.argv;
  try {
    process.argv = ["node", "amc", ...(json ? ["--json"] : []), "backup", "restore"];
    expect(readSignedControlJournal(input()).checkpointSha256).toBe(first.checkpointSha256);
  } finally { process.argv = argv; }
  expect(append().checkpointPath).toBe(join(flat, kind, "000000000002.json"));
  expect(existsSync(join(home, "control-checkpoints"))).toBe(false);
  vi.stubEnv("AMC_HOME", join(sandbox, "another-preferred-home"));
  expect(readSignedControlJournal(input()).checkpointPath).toBe(join(flat, kind, "000000000002.json"));
  const notices = output.mock.calls.map(([message]) => String(message));
  expect(notices.filter(message => message.includes("CONTROL_CHECKPOINT_LEGACY_HOME_RETAINED"))).toHaveLength(json ? 1 : 0);
  if (!json) {
    expect(notices).toContain("AMC still uses the saved checkpoints in your home folder for this workspace.\n");
    expect(notices.join("")).not.toContain("workspacePathSha256");
  }
  const ledger = openLedger(ws);
  try {
    const events = ledger.getAllEvents().filter(row => row.payload_inline?.includes("CONTROL_CHECKPOINT_LEGACY_HOME_RETAINED"));
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0]!.payload_inline!)).toMatchObject({
      accountRootSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      amcHomeRootSha256: expect.stringMatching(/^[a-f0-9]{64}$/)
    });
    expect(events[0]!.payload_inline).not.toContain(legacy);
    expect(events[0]!.payload_inline).not.toContain(home);
  } finally { ledger.close(); }
  rmSync(input().journalDir, { recursive: true });
  expect(() => readSignedControlJournal(input())).toThrow(/truncated behind checkpoint revision 2/i);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", legacy);
  expect(() => readSignedControlJournal(input())).toThrow(/truncated behind checkpoint revision 2/i);
});

it("refuses an explicit checkpoint root inside an alternate-cased workspace path", () => {
  const alias = join(sandbox, "WORK");
  const governed = existsSync(alias) ? alias : ws;
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(governed, "checkpoint"));
  expect(() => controlCheckpointDir(governed, kind)).toThrow(/outside the governed workspace/i);
});

it("refuses a shard path physically inside the governed workspace through an alternate case", () => {
  const root = join(sandbox, "external-root");
  mkdirSync(join(root, "SHARDS"), { recursive: true });
  const lower = join(root, "shards");
  if (!existsSync(lower)) renameSync(join(root, "SHARDS"), lower);
  const governed = realpathSync.native(lower);
  const shard = join(lower, ...workspacePathSha256(governed).match(/.{1,3}/g)!);
  mkdirSync(shard, { recursive: true });
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", root);
  expect(() => controlCheckpointDir(governed, kind)).toThrow(/outside the governed workspace/i);
});

function interruptPublication(stage: "afterPendingCommit" | "beforeCheckpointCommit" | "afterTrustPinCommit" | "afterCheckpointCommit"): string {
  const previous = readSignedControlJournal(input());
  expect(() => appendSignedControlJournal({
    ...input(), previous, payload: "interrupted", [stage]: () => { throw new Error("fixture interruption"); }
  })).toThrow("fixture interruption");
  return signedControlPendingPath(ws, kind);
}

it.each(["malformed", "wrong identity", "wrong committed bytes"])("authenticated recovery refuses a pending checkpoint with %s", fault => {
  const marker = interruptPublication(fault === "wrong committed bytes" ? "afterCheckpointCommit" : "afterPendingCommit");
  const contents = JSON.parse(readFileSync(marker, "utf8")) as Record<string, unknown>;
  if (fault === "malformed") contents.revision = "invalid";
  if (fault === "wrong identity") contents.workspacePathSha256 = "0".repeat(64);
  if (fault === "wrong committed bytes") contents.entrySha256 = "0".repeat(64);
  writeFileSync(marker, JSON.stringify(contents));
  const expected = { malformed: /pending publication is malformed/, "wrong identity": /pending publication identity mismatch/,
    "wrong committed bytes": /pending publication does not match its committed checkpoint/ }[fault]!;
  expect(() => readSignedControlJournal({ ...input(), recoverPendingPublication: true })).toThrow(expected);
  expect(existsSync(marker)).toBe(true);
});

it("refuses a pending follow-up revision behind a missing genesis signer pin", () => {
  const first = append();
  const marker = interruptPublication("beforeCheckpointCommit");
  rmSync(signedControlTrustPinPath(ws, kind));
  expect(() => readSignedControlJournal({ ...input(), recoverPendingPublication: true })).toThrow(/lacks its pinned genesis signer/);
  expect(existsSync(first.checkpointPath!)).toBe(true);
  expect(existsSync(marker)).toBe(true);
});

it("refuses a pending genesis with a committed signer pin and a missing local entry", () => {
  const marker = interruptPublication("afterTrustPinCommit");
  rmSync(input().journalDir, { recursive: true });
  expect(() => readSignedControlJournal({ ...input(), recoverPendingPublication: true })).toThrow(/genesis trust pin exists without its pending journal entry/);
  expect(existsSync(signedControlTrustPinPath(ws, kind))).toBe(true);
  expect(existsSync(marker)).toBe(true);
});

it("refuses an unexpected local tail when the journal entry matching authenticated pending genesis is missing", () => {
  const marker = interruptPublication("afterPendingCommit");
  writeFileSync(join(input().journalDir, "000000000002.json"), "{}");
  expect(() => readSignedControlJournal({ ...input(), recoverPendingPublication: true })).toThrow(/missing its planned journal entry/);
  expect(existsSync(marker)).toBe(true);
});

it.each([
  { file: "pin", patch: { workspacePathSha256: "0".repeat(64) }, expected: /trust pin identity mismatch/ },
  { file: "pin", patch: { signerType: "invalid" }, expected: /trust pin is malformed/ },
  { file: "checkpoint", patch: { previousCheckpointSha256: "0".repeat(64) }, expected: /checkpoint 1 chain mismatch/ },
  { file: "entry", patch: { payload: "changed" }, expected: /revision 1 payload digest mismatch/ },
  { file: "entry", patch: { previousEntrySha256: "0".repeat(64) }, expected: /revision 1 chain mismatch/ }
])("rejects mutations of the signed $file with $expected", ({ file, patch, expected }) => {
  const published = append();
  const path = file === "pin" ? signedControlTrustPinPath(ws, kind) : file === "entry" ? published.entryPath! : published.checkpointPath!;
  const record = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  writeFileSync(path, JSON.stringify({ ...record, ...patch }));
  expect(() => readSignedControlJournal(input())).toThrow(expected);
});

it("distinguishes a missing checkpoint chain from an uninitialized workspace when the pin survives", () => {
  const published = append();
  rmSync(published.checkpointPath!);
  rmSync(input().journalDir, { recursive: true });
  expect(() => readSignedControlJournal(input())).toThrow(/checkpoint chain is missing behind its trust pin/);
});

it("reports a failed payload parser even for the readback of a valid signature", () => {
  const published = append();
  const options = { ...input(), parsePayload: () => { throw new Error("unexpected payload shape"); } };
  expect(() => readSignedControlJournal(options)).toThrow(/payload is invalid: unexpected payload shape/);
  expect(readSignedControlJournal(input()).checkpointSha256).toBe(published.checkpointSha256);
});
