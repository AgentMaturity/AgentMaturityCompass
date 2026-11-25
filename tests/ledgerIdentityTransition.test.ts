import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerVaultRotationCommand } from "../src/cli-vault-history-commands.js";
import { ledgerExitCode, sealCheckVerdict, trustFromFlags } from "../src/cli-trust-flags.js";
import { getPublicKeyPem, signHexDigest } from "../src/crypto/keys.js";
import { readHighWater, recordHighWater, workspaceScope } from "../src/keys/highWater.js";
import { rotateMonitorKeyInVault } from "../src/keys/purposeKeys.js";
import { getSigningKey } from "../src/keys/signingKeys.js";
import { openLedger } from "../src/ledger/ledger.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { acceptOlderLedgerHead } from "../src/session/ledgerHeadAcceptance.js";
import {
  LEDGER_IDENTITY_TRANSITION_AUDIT, readPathIdentity, readStoreHead, transitionChain, transitionKey, transitionSessionId, workspaceIdentity
} from "../src/session/ledgerHeadAnchor.js";
import { beginIdentityTransition, carryHeadAnchor, headAnchorCarryLines } from "../src/session/ledgerIdentityTransition.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { resolveAmcHome } from "../src/credentials/credentialsPaths.js";
import { controlCheckpointRoot } from "../src/lifecycle/controlCheckpointStorage.js";
import { MACHINE_STATE_ROOT_ENV, withPinnedMachineStateRoots } from "../src/utils/machineStateRoots.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";

/**
 * HP-56 follow-up: a person-run rotation of the ledger-row key carries this machine's head anchor forward with a
 * transition record signed by the OLD key. Verification accepts the change only with that record (signed by the key
 * this machine had recorded, naming heads still on the chain) and with every earlier mark still holding; anything
 * else is `head-anchor-identity-changed`, exit 3, cleared only by `amc session accept-head`.
 */
const PASS = "identity transition fixture";
let root: string;
let workspace: string;
const isTty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-identity-transition-"));
  workspace = join(root, "workspace");
  mkdirSync(workspace);
  vi.stubEnv("AMC_HOME", join(root, "owner"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", PASS);
  vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated", witnessing: false });
}, 60_000);

afterEach(() => {
  if (isTty) Object.defineProperty(process.stdin, "isTTY", isTty); else delete (process.stdin as { isTTY?: boolean }).isTTY;
  lockVault(workspace);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

function session(sessionId: string): void {
  const writer = openSessionEventStore(workspace, "sqlite");
  try {
    writer.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
    writer.appendSessionEvent({ sessionId, runtime: "unknown", eventType: "audit", meta: { sessionId } });
    writer.sealSession(sessionId);
  } finally { writer.close(); }
}

function deleteSession(sessionId: string): void {
  const db = new Database(join(workspace, ".amc/evidence.sqlite"));
  try {
    for (const trigger of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").pluck().all() as string[]) db.exec(`DROP TRIGGER "${trigger}"`);
    db.prepare("DELETE FROM evidence_events WHERE session_id = ?").run(sessionId);
    db.prepare("DELETE FROM sessions WHERE session_id = ?").run(sessionId);
  } finally { db.close(); }
}

function verify(flags: { requireHeadAnchor?: boolean } = {}) {
  const expectMonitor = sha256Hex(getPublicKeyPem(workspace, "monitor"));
  const trust = trustFromFlags({ expectMonitor }, ["ledger-row"]);
  const report = verifyLedgerIntegrity(workspace, { sessionQuarantine: true, headAnchor: true, trust, expectedMonitorFingerprint: expectMonitor, blobKeyOptional: true });
  const verdict = { ...report, ...sealCheckVerdict(report, flags) };
  return { report, code: ledgerExitCode(verdict, trust, flags) };
}

/** A transition record for `to`, as an attacker who holds `signerPem` would write it, and this machine pointed at it. */
function forgeTransition(from: string, signerPem: string, heads: Record<string, unknown>): string {
  const to = workspaceIdentity(workspace);
  const statement = { schema: "amc.ledger-identity-transition/v1", workspace: workspaceScope(workspace), from, to,
    fromPublicKeyPem: getPublicKeyFromPrivate(signerPem), heads, marks: {}, reason: "forged", at: Date.now() };
  const digest = sha256Hex(Buffer.from(canonicalize(statement)));
  const ledger = openLedger(workspace);
  try {
    ledger.startSession({ sessionId: transitionSessionId(digest), runtime: "unknown", binaryPath: "x", binarySha256: sha256Hex("x") });
    ledger.appendEvidenceDetailed({ sessionId: transitionSessionId(digest), runtime: "unknown", eventType: "audit",
      meta: { auditType: LEDGER_IDENTITY_TRANSITION_AUDIT, agentId: "@workspace", transition: statement, transitionSignature: signHexDigest(digest, signerPem) } });
    ledger.sealSession(transitionSessionId(digest));
  } finally { ledger.close(); }
  const key = transitionKey(workspace, to);
  expect(recordHighWater(key, readHighWater(key)!.sequence + 1, digest)).toBe(true);
  return digest;
}

function getPublicKeyFromPrivate(privatePem: string): string {
  return createPublicKey(privatePem).export({ format: "pem", type: "spki" }).toString();
}

describe("a person-run rotation carries the head anchor", () => {
  it("records a transition signed by the old key, moves the path record, and verification stays clean", () => {
    session("before");
    const from = workspaceIdentity(workspace);
    const rotated = rotateMonitorKeyInVault(workspace, PASS);
    expect(rotated.headAnchor).toEqual({ carried: true });
    const to = workspaceIdentity(workspace);
    expect(to).not.toBe(from);
    expect(readPathIdentity(workspace)?.sha256).toBe(to);
    expect(transitionChain(workspace, to).map(link => link.from)).toEqual([from]);
    session("after");
    const { report, code } = verify({ requireHeadAnchor: true });
    expect(report.errors).toEqual([]);
    expect(report.headAnchor).toMatchObject({ checked: true, status: "matched" });
    expect(code).toBe(0);
  });

  it("still reports a cut made with the rotation: every earlier mark must hold", () => {
    session("kept");
    session("newest");
    rotateMonitorKeyInVault(workspace, PASS);
    deleteSession("newest");
    // The rotation record follows it, so the old identity's mark now sees other evidence at its position.
    const { report, code } = verify();
    expect(report.headAnchor).toMatchObject({ checked: true, position: 2, status: "store-different" });
    expect(code).toBe(1);
  });

  it("follows two carried rotations back to the first identity's marks", () => {
    session("kept");
    session("newest");
    const first = workspaceIdentity(workspace);
    rotateMonitorKeyInVault(workspace, PASS);
    rotateMonitorKeyInVault(workspace, PASS);
    expect(transitionChain(workspace, workspaceIdentity(workspace)).map(link => link.from).at(-1)).toBe(first);
    expect(verify().code).toBe(0);
    deleteSession("newest");
    // The rotation records follow it, so removing it shifts the chain: the first identity's mark sees other evidence there.
    expect(verify()).toMatchObject({ code: 1, report: { headAnchor: { checked: true, status: "store-different" } } });
  });

  it("the rotate command says the anchor was carried", async () => {
    session("before");
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation(line => { lines.push(String(line)); });
    const vault = new Command().exitOverride();
    registerVaultRotationCommand(vault);
    const before = process.cwd();
    process.chdir(workspace);
    try { await vault.parseAsync(["rotate-keys"], { from: "user" }); } finally { process.chdir(before); }
    expect(lines).toContain("Head anchor: carried to the new key with a record signed by the old key; verification continues unchanged.");
  });
});

describe("an identity change that is not a proven carry stays identity-changed (exit 3)", () => {
  it("a crash after the record but before the path record moved reads as identity-changed", () => {
    session("before");
    const from = workspaceIdentity(workspace);
    rotateMonitorKeyInVault(workspace, PASS);
    const path = readHighWater(`ledger-head-path:${workspaceScope(workspace)}`)!;
    recordHighWater(`ledger-head-path:${workspaceScope(workspace)}`, path.sequence + 1, from);
    expect(verify()).toMatchObject({ code: 3, report: { headAnchor: { status: "identity-changed" } } });
  });

  it("a transition signed by the new key (a key the store supplies) is refused", () => {
    session("before");
    const from = workspaceIdentity(workspace);
    rotateMonitorKeyInVault(workspace, PASS);
    const head = readStoreHead(workspace, "sqlite");
    forgeTransition(from, getSigningKey(workspace, "ledger-row"), { sqlite: { position: head.count, eventHash: head.last }, jsonl: null });
    expect(verify()).toMatchObject({ code: 3, report: { headAnchor: { status: "identity-changed" } } });
  });

  it("a transition signed by the old key whose named head is not on the chain is refused", () => {
    session("before");
    const from = workspaceIdentity(workspace);
    const oldKey = getSigningKey(workspace, "ledger-row");
    const head = readStoreHead(workspace, "sqlite");
    rotateMonitorKeyInVault(workspace, PASS);
    forgeTransition(from, oldKey, { sqlite: { position: head.count, eventHash: sha256Hex("not on the chain") }, jsonl: null });
    expect(verify()).toMatchObject({ code: 3, report: { headAnchor: { status: "identity-changed" } } });
  });

  it("removing the transition record (the store's tail) is a cut", () => {
    session("before");
    rotateMonitorKeyInVault(workspace, PASS);
    deleteSession(transitionSessionId(transitionChain(workspace, workspaceIdentity(workspace))[0]!.transition));
    expect(verify()).toMatchObject({ code: 1, report: { headAnchor: { status: "store-shorter" } } });
  });

  it("a machine record naming no transition in the store is identity-changed, and accept-head by a person clears it", async () => {
    session("before");
    rotateMonitorKeyInVault(workspace, PASS);
    const key = transitionKey(workspace, workspaceIdentity(workspace));
    recordHighWater(key, readHighWater(key)!.sequence + 1, sha256Hex("no such record"));
    expect(verify()).toMatchObject({ code: 3, report: { headAnchor: { status: "identity-changed" } } });
    clearAgentMarkersForTest();
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    const shown: string[] = [];
    await acceptOlderLedgerHead(workspace, "the rotation record was lost; checked by hand", async lines => { shown.push(...lines); return true; });
    expect(shown[0]).toContain("Workspace identity: this machine anchored");
    expect(verify({ requireHeadAnchor: true }).code).toBe(0);
  });
});

describe("when the old key cannot sign", () => {
  it("no record is written, the rotation is not blocked, and the next step is named", () => {
    expect(beginIdentityTransition(workspace, null)).toBe("the old ledger key does not sign a key-compromise rotation.");
    const carry = carryHeadAnchor(workspace, "the old ledger key does not sign a key-compromise rotation.", "key-compromise");
    expect(headAnchorCarryLines(carry)).toEqual([
      "Head anchor: not carried, because the old ledger key does not sign a key-compromise rotation.",
      "Verification on this machine will report a changed workspace identity (exit 3) until a person runs amc session accept-head --reason \"<why>\"."
    ]);
    expect(headAnchorCarryLines(undefined)).toEqual([]);
  });

  it("a key this machine never anchored at the path is not carried", () => {
    vi.stubEnv("AMC_HOME", join(root, "other-machine"));
    expect(beginIdentityTransition(workspace, getSigningKey(workspace, "ledger-row"))).toBe("this machine has not anchored this identity at this path.");
  });
});

describe("a store replaced wholesale after a carried rotation", () => {
  it("putting back the whole pre-rotation folder does not verify clean", () => {
    session("before");
    const copy = join(root, "copy");
    lockVault(workspace);
    cpSync(join(workspace, ".amc"), copy, { recursive: true });
    rotateMonitorKeyInVault(workspace, PASS);
    session("after");
    lockVault(workspace);
    rmSync(join(workspace, ".amc"), { recursive: true, force: true });
    cpSync(copy, join(workspace, ".amc"), { recursive: true });
    const report = verifyLedgerIntegrity(workspace, { sessionQuarantine: true, headAnchor: true, blobKeyOptional: true });
    // The key set behind the old folder is a rollback on this machine, and the store this machine anchored is not verified.
    expect(report).toMatchObject({ ok: false, headAnchor: { checked: true, status: "store-missing" } });
    expect(report.errors).toContain("Operational ledger delegation invalid: .amc/keys (ROLLBACK_DETECTED)");
  });
});

describe("workspace-supplied environment cannot move this machine's state roots", () => {
  it("while pinned, setting any root variable changes no root and an anchored store still reads matched", async () => {
    session("before");
    const home = resolveAmcHome(), checkpoints = controlCheckpointRoot(process.env, workspace);
    await withPinnedMachineStateRoots(async () => {
      for (const name of MACHINE_STATE_ROOT_ENV) vi.stubEnv(name, join(root, `moved-${name}`));
      expect(resolveAmcHome()).toBe(home);
      expect(controlCheckpointRoot(process.env, workspace)).toBe(checkpoints);
      expect(readPathIdentity(workspace)?.sha256).toBe(workspaceIdentity(workspace));
      expect(verify({ requireHeadAnchor: true })).toMatchObject({ code: 0, report: { headAnchor: { checked: true, status: "matched" } } });
    });
    // Outside the pin, a moved AMC home is another machine as far as the anchor knows (unchanged behaviour).
    vi.stubEnv("AMC_HOME", join(root, "moved-after"));
    expect(verify({ requireHeadAnchor: true }).code).toBe(3);
  });
});

describe("carry edge cases", () => {
  it("a key that is not the workspace identity is not carried, and an unchanged identity needs nothing", () => {
    const stranger = generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    expect(beginIdentityTransition(workspace, stranger)).toBe("the workspace identity is not the key being replaced (a provider holds it).");
    const begun = beginIdentityTransition(workspace, getSigningKey(workspace, "ledger-row"));
    expect(carryHeadAnchor(workspace, begun, "no change")).toEqual({ carried: true });
    expect(transitionChain(workspace, workspaceIdentity(workspace))).toEqual([]);
  });

  it("a workspace whose identity cannot be read is not carried, with the reason", () => {
    expect(beginIdentityTransition(join(root, "no-such-workspace"), getSigningKey(workspace, "ledger-row")))
      .toMatch(/^the head anchor could not be read \(/);
  });

  it("nesting the pin keeps the outer values, and an explicit environment is read as given", async () => {
    const outer = resolveAmcHome();
    await withPinnedMachineStateRoots(async () => {
      vi.stubEnv("AMC_HOME", join(root, "inner"));
      await withPinnedMachineStateRoots(async () => { expect(resolveAmcHome()).toBe(outer); });
      expect(resolveAmcHome({ env: { AMC_HOME: join(root, "given") } })).toBe(join(root, "given"));
    });
  });
});
