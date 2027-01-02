import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { exportRunManifest, replyTextBlockOf } from "../src/attest/runManifest.js";
import { verifyRunManifest } from "../src/attest/runManifestVerification.js";
import { prepareFileSignatureWithAuditor } from "../src/org/orgSigner.js";
import { lockVault } from "../src/vault/vault.js";
import { runPlainStubSession, stubWorkspace } from "./observability/helpers/stubSessionWorkspace.js";
import { pinWorkspaceMonitor, workspaceKeyTrust } from "./helpers/trustContext.js";

const cliPath = resolve("dist/cli.js");
const opened: string[] = [];
afterEach(() => {
  for (const workspace of opened.splice(0)) lockVault(workspace);
  vi.unstubAllEnvs();
});

async function fixture() {
  const home = mkdtempSync(join(tmpdir(), "amc-evidence-manifest-"));
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(home, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "run-manifest-test-only");
  const workspace = stubWorkspace("amc-signed-run-", { defaultActionPolicy: true });
  opened.push(workspace);
  const monitor = pinWorkspaceMonitor(workspace);
  const directory = join(home, "mcp");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, "catalog.json");
  const write = async (digest: string, pinned = true) => {
    const catalog = { identitySha256: digest, resourcesSha256: digest, instructionsSha256: null, tools: [{ name: "look", sha256: digest }] };
    const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, server: { id: "catalog", transport: "streamable-http",
      url: "https://example.invalid/private-mcp", origin: "https://example.invalid" },
      expectedCatalogDigest: digest, grants: [{ name: "look", actionClass: "READ_ONLY" }], ...(pinned ? { pin: { catalog } } : {}) }));
    writeFileSync(path, bytes, { mode: 0o600 });
    writeFileSync(path + ".sig", (await prepareFileSignatureWithAuditor(workspace, path, bytes, "BUNDLE")).signatureBytes, { mode: 0o600 });
  };
  await write("a".repeat(64));
  const id = await runPlainStubSession(workspace, "Read the private fixture note", { tools: "workspace" });
  return { id, monitor, workspace, home, write };
}

test("only a sole, typed text block can stand for the reply without a whole-text proof", () => {
  expect(replyTextBlockOf(["text"])).toBe(0);
  expect(replyTextBlockOf(["thinking", "text"])).toBe(1);
  for (const kinds of [[], [undefined], ["thinking"], ["text", "text"], ["tool_use", "text"], ["text", null]])
    expect(replyTextBlockOf(kinds)).toBeUndefined();
});

test("a signed run keeps the compiled policy fingerprint from its recorded harness", async () => {
  const { workspace } = await fixture();
  const registry = await import("../src/residency/destinationRegistry.js");
  const { activateStorageFixturePlan } = await import("./helpers/activateStorageFixturePlan.js");
  const { activeControlPlan } = await import("../src/catalog/compiler/activate.js");
  activateStorageFixturePlan(workspace);
  const snapshot = registry.loadDestinationRegistrySnapshot(workspace);
  if (snapshot.state !== "verified") throw new Error("expected the signed fixture registry");
  registry.initDestinationRegistry(workspace, { ...snapshot.registry, destinations: [...snapshot.registry.destinations,
    { destinationId: "a4-offline-check", match: { hosts: ["stub.invalid"], pathPrefixes: ["/v1/messages"] },
      channels: ["provider"], region: { jurisdiction: "US", code: "in-process" }, transferBasis: null }] });
  const before = activeControlPlan(workspace)!;
  const id = await runPlainStubSession(workspace, "Fictional draft under the approved local rule");
  const { manifest, keyFingerprint } = exportRunManifest(workspace, id, workspaceKeyTrust(workspace));
  const run = verifyRunManifest(manifest, keyFingerprint);
  expect(run.harnesses[0]!.policy.compiled).toBe(before.runtimePolicy.policyDigest.replace(/^sha256:/, ""));
  // Simulate both ledger formats predating normalization of the compiled policy digest.
  const { generateKeyPairSync } = await import("node:crypto");
  const { default: jcs } = await import("canonicalize");
  const { sha256Hex } = await import("../src/utils/hash.js");
  const { getSigningKey } = await import("../src/crypto/keys.js");
  const { ed25519Signer, signDsse } = await import("../src/attest/dsse.js");
  const { MANIFEST_PAYLOAD, runCheckCode } = await import("../src/attest/runManifestVerification.js");
  const { replyProof, REPLY_TYPE } = await import("../src/attest/replyCheckSchema.js");
  const checker = ed25519Signer(generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString());
  const signer = ed25519Signer(getSigningKey(workspace, "artifact-seal"));
  const hash = sha256Hex("archived reviewed run");
  const setup = { schema: "amc.reply-reservation/v1" as const, reviewDigest: hash, checksDigest: hash, issuedAt: run.startedAt,
    artifactFingerprint: keyFingerprint, monitorFingerprint: run.monitorFingerprint, verifierKeyPem: checker.publicKeyPem,
    excluded: { monitor: run.monitorFingerprint, auditor: keyFingerprint, lease: hash, session: hash } };
  const studio = { principalId: "LOCAL_USER:reviewer", agentId: "default", model: run.requests[0]!.model,
    provider: run.requests[0]!.providerId, trial: { connection: "sample" as const, reviewDigest: hash, headDigest: hash,
      answersDigest: hash, packDigest: null, check: { setup } } };
  const issue = (info: typeof studio, recordedManifest?: unknown) =>
    exportRunManifest(workspace, id, workspaceKeyTrust(workspace), { studio: info, recordedManifest });
  const historical = verifyRunManifest(issue(studio).manifest, keyFingerprint);
  historical.harnesses[0]!.policy.compiled = null;
  const verdict = { schema: "amc.reply-verdict/v1", role: "verifier", scope: "reply-text", recordedAt: run.endedAt,
    runDigest: sha256Hex(jcs(historical)!), textDigest: run.replies[0]!, detector: "amc-claim/1", claimed: false,
    rules: [{ kind: "include", passed: true }], status: "passed" };
  const proof = replyProof.parse(signDsse(REPLY_TYPE, Buffer.from(jcs(verdict)!), checker));
  const confirmed = { ...studio, trial: { ...studio.trial, check: { setup, proof } } };
  historical.trial!.check!.proof = proof;
  const envelope = signDsse(MANIFEST_PAYLOAD, Buffer.from(jcs(historical)!), signer);
  const previous = { kind: "amc.signed-run/v2", publicKeyPem: signer.publicKeyPem, envelope };
  const expected = runCheckCode(keyFingerprint, envelope.payload);
  for (const saved of [previous, undefined]) {
    const reopened = issue(confirmed, saved);
    expect(reopened.runCode).toBe(expected);
    expect(verifyRunManifest(reopened.manifest, keyFingerprint)).toEqual(historical);
    expect(() => issue({ ...confirmed, trial: { ...confirmed.trial, headDigest: "0".repeat(64) } }, saved)).toThrow();
  }
}, 120_000);

test("the offline file reader distinguishes early summaries and rejects ambiguous encodings", async () => {
  const { readRunSummary } = await import("../src/attest/runManifestSchema.js");
  expect(() => readRunSummary(Buffer.from('{"kind":"amc.signed-run/v1"}'))).toThrow("early preview");
  expect(() => readRunSummary(Buffer.from('{"kind":1,"k\\u0069nd":1}'))).toThrow("duplicate");
  expect(() => readRunSummary(Uint8Array.of(34, 255, 34))).toThrow();
});

test("a sealed native manifest records offered tools and the MCP review at run time, omitting paths and prompts", async () => {
  const { id, workspace, write } = await fixture();
  const trust = workspaceKeyTrust(workspace);
  const exportIt = () => exportRunManifest(workspace, id, trust);
  const { manifest, keyFingerprint } = exportIt();
  const record = verifyRunManifest(manifest, keyFingerprint);
  expect(record.identity).toMatchObject({ agentId: "default", trigger: null, credential: "not-recorded" });
  expect(record.requests[0]).toMatchObject({ providerId: "stub", model: "amc-stub-1", maxTokens: 256 });
  expect(record.requests[0]!.offeredTools).toContainEqual({ name: "fs.read", sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(record.harnesses[0]!.tools).toContainEqual({ name: "fs.read", sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(record.harnesses[0]!.mcpServers).toEqual([
    { scope: "user", id: "catalog", sha256: expect.stringMatching(/^[a-f0-9]{64}$/), pinState: "catalog-pinned" }
  ]);
  expect(record.harnesses[0]!.policy).toMatchObject({ actions: expect.any(String), approvals: expect.any(String) });
  expect(JSON.stringify(record)).not.toMatch(/example\.invalid|private fixture note|private-mcp/);
  await write("b".repeat(64));
  const nextId = await runPlainStubSession(workspace, "A new example");
  const next = exportRunManifest(workspace, nextId, trust);
  expect(verifyRunManifest(next.manifest, keyFingerprint).harnesses[0]!.mcpServers).not.toEqual(record.harnesses[0]!.mcpServers);
  await write("b".repeat(64), false);
  async function nextHarness() {
    const sessionId = await runPlainStubSession(workspace, "Another example");
    return verifyRunManifest(exportRunManifest(workspace, sessionId, trust).manifest, keyFingerprint).harnesses[0]!;
  }
  const unpinned = await nextHarness();
  expect(unpinned.mcpServers).toMatchObject([{ id: "catalog", pinState: "not-recorded" }]);
  const { initToolsConfig } = await import("../src/toolhub/toolhubValidators.js");
  initToolsConfig(workspace, { tools: { version: 1, denyByDefault: true, allowedTools: [{ name: "fs.read", actionClass: "READ_ONLY" }] } });
  const restricted = await nextHarness();
  expect(restricted.policy.tools).toMatchObject({ signed: true, sha256: expect.any(String) });
  expect(restricted.policy.tools).not.toEqual(unpinned.policy.tools);
  expect(restricted.mcpServers).toEqual(unpinned.mcpServers);
  expect(exportIt().manifest).toEqual(manifest);
  expect(() => exportRunManifest(workspace, id, trust, { expectedMonitor: "e".repeat(64) })).toThrow();
  vi.stubEnv("AMC_NO_SIGN", "1");
  expect(exportIt).toThrow();
}, 90_000);

test("the session CLI issues an exclusive file and checks it with a separate code outside the workspace", async () => {
  const { workspace, home, monitor, id } = await fixture();
  const path = join(home, "portable.json");
  const session = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [cliPath, "session", ...args, "--json"], {
    cwd, encoding: "utf8", timeout: 40_000, env: cwd === workspace ? process.env :
      { PATH: process.env.PATH, HOME: home, AMC_HOME: join(home, "outside") }
  });
  const issue = (pin: string) => session(workspace, "export", id, "--manifest", "--out", path, "--expect-monitor", pin);
  const result = issue(monitor);
  expect(result.status, result.stderr).toBe(0);
  const { runCode } = JSON.parse(result.stdout);
  expect(runCode).toMatch(/^AMC1-[0-9a-f]{64}-[0-9a-f]{64}$/);
  const before = readFileSync(path);
  expect(issue(monitor).status).not.toBe(0);
  expect(readFileSync(path)).toEqual(before);
  const verify = (code: string, ...args: string[]) => session(home, "verify-export", path, "--run-code", code, ...args);
  const good = verify(runCode);
  expect(good.status, good.stderr).toBe(0);
  expect(JSON.parse(good.stdout)).toMatchObject({ ok: true, report: { trusted: true }, run: { schema: "amc.run-manifest/v2" } });
  expect(verify("AMC1-" + "0".repeat(64) + runCode.slice(69)).status).not.toBe(0);
  expect(verify(runCode.slice(0, 70) + "0".repeat(64)).status).not.toBe(0);
  const incomplete = verify(runCode, "--require-seal-check");
  expect(incomplete.status).toBe(3);
  expect(JSON.parse(incomplete.stdout)).toMatchObject({ ok: false, incomplete: expect.any(String), report: { integrity: { status: "pass" } } });
  writeFileSync(path, JSON.stringify({ kind: "amc.signed-run/v1" }));
  const early = verify(runCode);
  expect(early.status).toBe(1);
  expect(JSON.parse(early.stdout)).toMatchObject({ ok: false, code: "UNSUPPORTED_RUN_SUMMARY", report: { trusted: false } });
  expect(early.stdout).toContain("Export a new summary");
  const untrusted = JSON.parse(before.toString("utf8"));
  untrusted.envelope.signatures[0].sig = Buffer.alloc(64).toString("base64");
  writeFileSync(path, JSON.stringify(untrusted));
  for (const flags of [[], ["--require-seal-check"]]) {
    const damaged = verify(runCode, ...flags);
    expect(damaged.status).toBe(1);
    const report = JSON.parse(damaged.stdout);
    expect(report).toMatchObject({ ok: false, report: { trusted: false, integrity: { status: "fail" } } });
    expect(report).not.toHaveProperty("run");
  }
  const shown = session(workspace, "show", id);
  expect(shown.status, shown.stderr).toBe(0);
  expect(JSON.parse(shown.stdout).runFacts).toMatchObject({
    verification: "not-checked", agentId: "default", trigger: null,
    models: [{ providerId: "stub", model: "amc-stub-1" }]
  });
}, 180_000);
