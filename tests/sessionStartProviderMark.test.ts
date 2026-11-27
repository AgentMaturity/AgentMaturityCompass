/**
 * A provider-bound (KMS) ledger-row workspace gets the incremental start too (src/session/sessionStartMark.ts): the
 * operational checks continue from a carried summary (delegation use sequences seen, stream positions), so a pass over
 * the rows after the mark refuses exactly what a full pass refuses, and an untampered store reaches the same summary by
 * one full pass or by a full pass and any number of incremental ones.
 */
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { afterEach, describe, expect, test, vi } from "vitest";
import { initWorkspace, signAmcConfig } from "../src/workspace.js";
import { openLedger } from "../src/ledger/ledger.js";
import { verifyNativeSessionStart } from "../src/ledger/ledgerVerification.js";
import { awsKmsProvider } from "../src/keys/providers/awsKms.js";
import { bindPurposeProviderKey } from "../src/keys/purposeProviders.js";
import { highWaterPath } from "../src/keys/highWater.js";
import { lastFullStartReason, lastStartVerification, verifySessionStartHistory } from "../src/session/sessionStartMark.js";
import { loadStartSummary, startSummaryOf } from "../src/session/sessionStartSummary.js";
import { workspaceSelfTrust } from "../src/trust/trustContext.js";
import { lockVault } from "../src/vault/vault.js";
import { sha256Hex } from "../src/utils/hash.js";
import { AWS_ARN, awsFake, fakeKey } from "./keys/providerFakes.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) { lockVault(join(root, "workspace")); rmSync(root, { recursive: true, force: true }); }
  vi.unstubAllEnvs(); vi.useRealTimers();
});

async function providerWorkspace(maxEvents = 10_000) {
  const root = mkdtempSync(join(tmpdir(), "amc-start-provider-")), home = join(root, "home"), workspace = join(root, "workspace");
  roots.push(root); mkdirSync(home, { mode: 0o700 });
  vi.stubEnv("HOME", home); vi.stubEnv("AMC_HOME", home); vi.stubEnv("AMC_VAULT_PASSPHRASE", `start-provider-${randomUUID()}`);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints")); vi.stubEnv("AMC_NO_SIGN", "0");
  vi.stubEnv("AMC_SESSION_STORE", "sqlite"); vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const id = AWS_ARN(`start-provider-${randomUUID()}`), nextId = AWS_ARN(`start-provider-next-${randomUUID()}`);
  const fake = awsFake({ [id]: fakeKey("p256"), [nextId]: fakeKey("p256") });
  const configure = (selected: string) => {
    const path = join(workspace, ".amc", "amc.config.yaml"), config = YAML.parse(readFileSync(path, "utf8"));
    config.keys = { ...(config.keys ?? {}), refs: { ...(config.keys?.refs ?? {}), "ledger-row": { provider: "aws-kms", id: selected } } };
    writeFileSync(path, YAML.stringify(config)); signAmcConfig(workspace);
  };
  configure(id);
  const bind = () => bindPurposeProviderKey(workspace, "ledger-row", { passphrase: process.env.AMC_VAULT_PASSPHRASE!, provider: awsKmsProvider(fake.call), delegation: { maxEvents } });
  await bind();
  /** Binds the workspace's ledger-row purpose to a different provider key. */
  const rebind = async () => { configure(nextId); await bind(); };
  return { workspace, bind, rebind };
}

/** Appends a sealed control session of `rows` audit rows through the ledger's own (delegated) writer, with receipts if asked. */
function control(workspace: string, rows = 3, receipts = false): string[] {
  const ledger = openLedger(workspace), name = `control-${randomUUID()}`, ids: string[] = [];
  try {
    ledger.startSession({ sessionId: name, runtime: "unknown", binaryPath: "start-provider", binarySha256: sha256Hex("start-provider") });
    for (let i = 0; i < rows; i++) {
      const entry = { sessionId: name, runtime: "unknown" as const, eventType: "audit" as const, payload: `row ${i}`, payloadExt: "txt" as const, inline: true, meta: { auditType: "START_PROVIDER_CONTROL" } };
      ids.push(receipts ? ledger.appendEvidenceWithReceipt({ ...entry, receipt: { kind: "guard_check", agentId: "default", providerId: "start-provider", model: null, bodySha256: sha256Hex(`row ${i}`) } }).id
        : ledger.appendEvidence(entry));
    }
    ledger.sealSession(name);
    return ids;
  } finally { ledger.close(); }
}

const rowCount = (workspace: string) => { const l = openLedger(workspace, { readonly: true }); try { return l.getAllEvents().length; } finally { l.close(); } };
const check = (workspace: string) => verifySessionStartHistory(workspace, workspaceSelfTrust(workspace));
const full = (workspace: string) => verifyNativeSessionStart(workspace, { trust: workspaceSelfTrust(workspace) }).chain;

/** Edits one stored evidence column with the immutability trigger lifted, as damage would. */
function edit(workspace: string, id: string, column: "meta_json" | "writer_sig", value: (current: string) => string): void {
  const ledger = openLedger(workspace);
  try {
    const trigger = ledger.db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = 'protect_evidence_immutable'").pluck().get() as string;
    const current = ledger.db.prepare(`SELECT ${column} FROM evidence_events WHERE id = ?`).pluck().get(id) as string;
    ledger.db.exec("DROP TRIGGER protect_evidence_immutable");
    try { ledger.db.prepare(`UPDATE evidence_events SET ${column} = ? WHERE id = ?`).run(value(current), id); } finally { ledger.db.exec(trigger); }
  } finally { ledger.close(); }
}
const marker = (meta: string) => (JSON.parse(meta) as { amcKeyDelegation: { sha256: string; useSequence: number } }).amcKeyDelegation;
const withMarker = (meta: string, change: Partial<{ sha256: string; useSequence: number }>) =>
  JSON.stringify({ ...JSON.parse(meta) as object, amcKeyDelegation: { ...marker(meta), ...change } });
const metaOf = (workspace: string, id: string) => {
  const ledger = openLedger(workspace, { readonly: true });
  try { return ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE id = ?").pluck().get(id) as string; } finally { ledger.close(); }
};

function currentSummary() {
  const state = JSON.parse(readFileSync(highWaterPath(), "utf8")) as { entries: Record<string, { sequence: number; sha256: string }> };
  const [, entry] = Object.entries(state.entries).filter(([key]) => key.startsWith("session-start-verified-v2:") && key.endsWith(":summary"))
    .sort(([, x], [, y]) => y.sequence - x.sequence)[0]!;
  return loadStartSummary(entry.sha256);
}

describe("provider-bound session start verified mark", () => {
  test("the start is incremental on a provider-bound store and reads only the rows after the mark", async () => {
    const { workspace } = await providerWorkspace();
    control(workspace);
    expect(check(workspace).chain.ok).toBe(true);
    expect(lastStartVerification().mode).toBe("full");
    const before = rowCount(workspace);
    control(workspace, 4);
    expect(check(workspace).chain.ok).toBe(true);
    expect(lastFullStartReason()).toBeUndefined();
    // The marked row again, then every row written since.
    expect(lastStartVerification()).toEqual({ mode: "incremental", rowsAuthenticated: 1 + rowCount(workspace) - before });
  });

  test.each([
    ["a forged delegation marker", (workspace: string, id: string) => edit(workspace, id, "meta_json", meta => withMarker(meta, { sha256: "e".repeat(64) }))],
    ["a quota overrun", (workspace: string, id: string) => edit(workspace, id, "meta_json", meta => withMarker(meta, { useSequence: 1_000_000 }))],
    ["a row signed by an unbound key", (workspace: string, id: string) => {
      const stranger = generateKeyPairSync("ed25519");
      edit(workspace, id, "writer_sig", () => sign(null, Buffer.from(sha256Hex(metaOf(workspace, id)), "hex"), stranger.privateKey).toString("base64"));
    }],
    ["a receipt mismatch", (workspace: string, id: string) => edit(workspace, id, "meta_json", meta => JSON.stringify({ ...JSON.parse(meta) as object, receipt_sha256: "0".repeat(64) }))],
    ["a use sequence reused from before the mark", (workspace: string, id: string, before: string) =>
      edit(workspace, id, "meta_json", meta => withMarker(meta, { useSequence: marker(metaOf(workspace, before)).useSequence }))]
  ])("%s after the mark is refused identically by the incremental and the full check", async (_name, tamper) => {
    const { workspace } = await providerWorkspace();
    const [before] = control(workspace);
    expect(check(workspace).chain.ok).toBe(true);
    const [, target] = control(workspace, 3, true);
    tamper(workspace, target!, before!);
    const incremental = check(workspace);
    expect(lastStartVerification().mode).toBe("incremental");
    expect(incremental.chain.ok).toBe(false);
    expect([...incremental.chain.errors].sort()).toEqual([...full(workspace).errors].sort());
  });

  test("a use sequence reused from before the mark is named by both checks", async () => {
    const { workspace } = await providerWorkspace();
    const [before] = control(workspace);
    check(workspace);
    const [, target] = control(workspace, 3);
    edit(workspace, target!, "meta_json", meta => withMarker(meta, { useSequence: marker(metaOf(workspace, before!)).useSequence }));
    const expected = `sqlite-evidence ${target}: delegation useSequence reused across the global prefixes`;
    expect(check(workspace).chain.errors).toContain(expected);
    expect(full(workspace).errors).toContain(expected);
  });

  test("an altered summary file takes the full check, which still names a reused use sequence", async () => {
    const { workspace } = await providerWorkspace();
    const [before] = control(workspace);
    check(workspace);
    const state = JSON.parse(readFileSync(highWaterPath(), "utf8")) as { entries: Record<string, { sequence: number; sha256: string }> };
    const [, entry] = Object.entries(state.entries).find(([key]) => key.startsWith("session-start-verified-v2:") && key.endsWith(":summary"))!;
    const file = join(highWaterPath(), "..", "session-start", `${entry.sha256}.json`);
    const summary = JSON.parse(readFileSync(file, "utf8")) as { operational: { carry: { used: Record<string, number[]> } } };
    writeFileSync(file, JSON.stringify({ ...summary, operational: { ...summary.operational, carry: { ...summary.operational.carry, used: {} } } }));
    const [, target] = control(workspace, 3);
    edit(workspace, target!, "meta_json", meta => withMarker(meta, { useSequence: marker(metaOf(workspace, before!)).useSequence }));
    expect(check(workspace).chain.errors).toContain(`sqlite-evidence ${target}: delegation useSequence reused across the global prefixes`);
    expect(lastStartVerification().mode).toBe("full");
    expect(lastFullStartReason()).toBe("no-summary");
  });

  test("a rebind of the provider key starts over with a full check", async () => {
    const { workspace, rebind } = await providerWorkspace();
    control(workspace); check(workspace);
    await rebind();
    control(workspace);
    expect(check(workspace).chain.ok).toBe(true);
    expect(lastStartVerification().mode).toBe("full");
  });

  test.each([11, 23, 37])("an untampered store reaches the same verdict and summary by one full pass or by full and incremental passes (seed %i)", async seed => {
    const { workspace } = await providerWorkspace();
    let state = seed;
    const random = () => { state = (state * 1_103_515_245 + 12_345) % 2_147_483_648; return state / 2_147_483_648; };
    control(workspace);
    expect(check(workspace).chain.ok).toBe(true);
    for (let batch = 0; batch < 8; batch++) {
      control(workspace, 1 + Math.floor(random() * 4));
      if (random() < 0.5) { expect(check(workspace).chain.ok).toBe(true); expect(lastStartVerification().mode).toBe("incremental"); }
    }
    expect(check(workspace).chain.ok).toBe(true);
    const carried = currentSummary();
    const ledger = openLedger(workspace, { readonly: true });
    let fresh: ReturnType<typeof startSummaryOf>;
    try { fresh = startSummaryOf(workspace, ledger, 0); } finally { ledger.close(); }
    expect(carried).toEqual(fresh);
    expect(fresh.operational?.carry.used).not.toEqual({});
    expect(full(workspace)).toEqual({ ok: true, errors: [] });
  });

  test("a renewed delegation (quota reached) keeps the incremental start and the same summary as a full pass", async () => {
    const { workspace, bind } = await providerWorkspace(40);
    control(workspace); check(workspace);
    control(workspace, 5);
    await bind();
    control(workspace, 5);
    expect(check(workspace).chain.ok).toBe(true);
    expect(lastStartVerification().mode).toBe("incremental");
    const ledger = openLedger(workspace, { readonly: true });
    try { expect(currentSummary()).toEqual(startSummaryOf(workspace, ledger, 0)); } finally { ledger.close(); }
    expect(Object.keys(currentSummary()!.operational!.carry.used)).toHaveLength(2);
  });
});
