import { execFileSync } from "node:child_process";
import { createPublicKey, verify } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import jcs from "canonicalize";
import { afterEach, expect, test, vi } from "vitest";
import { exportEvidenceBundle, verifyEvidenceBundle } from "../src/bundles/bundle.js";
import { runDiagnostic } from "../src/diagnostic/runner.js";
import { createPassportArtifact } from "../src/passport/passportArtifact.js";
import { defaultPassportPolicy } from "../src/passport/passportPolicySchema.js";
import { revokePassport, savePassportPolicy } from "../src/passport/passportStore.js";
import { publishPassportRevocation } from "../src/passport/passportRevocationList.js";
import { workspaceSelfTrust } from "../src/trust/trustContext.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

afterEach(() => { vi.unstubAllEnvs(); });

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "amc-agent-card-"));
  const workspace = join(root, "private");
  vi.stubEnv("AMC_HOME", join(root, "operator"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "local-discovery-test-only");
  vi.stubEnv("AMC_NO_SIGN", "0");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(workspace);
  savePassportPolicy(workspace, defaultPassportPolicy());
  const run = await runDiagnostic({ workspace, targetName: "default", agentId: "default", window: "14d", claimMode: "auto" });
  const bundle = join(root, "private.amcbundle"), file = join(root, "private.amcpass");
  exportEvidenceBundle({ workspace, runId: run.runId, outFile: bundle });
  const check = await verifyEvidenceBundle(bundle, workspaceSelfTrust(workspace));
  expect(check.ok, check.errors.join(" ")).toBe(true);
  expect(run).toHaveProperty("evidenceTierCounts");
  const { passport } = createPassportArtifact({ workspace, scopeType: "AGENT", scopeId: "default", outFile: file });
  return { root, workspace, run, passport, args: { file, bundle, name: "Oak desk", endpoint: "https://desk.example/a2a",
    replayOrigin: "https://review.example", port: 0 } };
}

test("only the approved summary is served, and both signatures bind a private verified replay", async () => {
  const { workspace, run, passport, args } = await fixture();
  const { openPassportCard } = await import("../src/passport/agentCard.js");
  const preview = await openPassportCard(workspace, args);
  expect(preview.phase).toBe("review");
  expect(preview).not.toHaveProperty("server");
  await expect(openPassportCard(workspace, { ...args, name: "Other", approve: preview.reviewDigest })).rejects.toThrow(/review/i);
  const result = await openPassportCard(workspace, { ...args, approve: preview.reviewDigest });
  if (result.phase !== "serving") throw new Error("Expected the approved card.");
  try {
    const url = result.url;
    expect((await fetch(new URL("/private.amcbundle", url))).status).toBe(404);
    expect((await fetch(url, { method: "POST" })).status).toBe(405);
    const response = await fetch(url);
    expect(response.status).toBe(200);
    const bytes = await response.text();
    for (const value of [passport.passportId, run.runId, workspace, args.file, "questionScores", "sourceRefs",
      "acceptedEvidence", "eventIds", "tools", "policyDigest", "private.amcbundle"]) expect(bytes).not.toContain(value);
    const { signatures, ...card } = JSON.parse(bytes);
    const pub = createPublicKey(result.publicKeyPem), signature = signatures[0];
    const valid = (claim: object) => verify(null, Buffer.from(signature.protected + "." + Buffer.from(jcs(claim)!).toString("base64url")),
      pub, Buffer.from(signature.signature, "base64url"));
    expect(valid(card)).toBe(true);
    expect(valid({ ...card, name: "Other" })).toBe(false);
    const { credential, ...summary } = card.capabilities.extensions[0].params;
    const [header, body, seal] = credential.split(".");
    expect(verify(null, Buffer.from(header + "." + body), pub, Buffer.from(seal, "base64url"))).toBe(true);
    expect(JSON.parse(Buffer.from(body, "base64url").toString())).toMatchObject({ evidence: summary, aud: args.endpoint });
    const bundleSha256 = sha256Hex(readFileSync(args.bundle));
    expect(summary).toMatchObject({ issuer: "self", passportSha256: sha256Hex(readFileSync(args.file)),
      tier: "UNMEASURED", reach: { scope: "AGENT", questions: run.questionScores.length, withEvidence: 0 },
      replay: { sha256: bundleSha256, url: args.replayOrigin + "/" + bundleSha256 + ".amcbundle" } });
    revokePassport({ workspace, passportId: passport.passportId, reason: "local first" });
    expect((await fetch(url)).status).toBe(404);
    publishPassportRevocation(workspace, { passportId: passport.passportId, reason: "fixture" });
    expect((await fetch(url)).status).toBe(404);
    await expect(openPassportCard(workspace, args)).rejects.toThrow(/passport/i);
  } finally { await result.close(); }
}, 180_000);

test("discovery refuses an old replay, unapproved endpoints, agent mode and substituted inputs", async () => {
  const { root, workspace, args } = await fixture();
  const { openPassportCard } = await import("../src/passport/agentCard.js");
  const { setMode } = await import("../src/mode/mode.js");
  const { symlinkSync } = await import("node:fs");
  const request = (change: Partial<typeof args> = {}) => openPassportCard(workspace, { ...args, ...change });
  for (const endpoint of ["http://desk.example", "https://user@desk.example", "https://desk.example/?token=private",
    "https://desk.example#secret", "https://127.0.0.1/call", "https://desk.internal/a2a"]) {
    await expect(request({ endpoint })).rejects.toThrow(/HTTPS/);
  }
  await expect(request({ replayOrigin: "https://review.example/token" })).rejects.toThrow(/domain/);
  const moved = join(root, "moved.amcpass");
  symlinkSync(args.file, moved);
  await expect(request({ file: moved })).rejects.toThrow();
  const changed = join(root, "changed.amcbundle");
  const bytes = readFileSync(args.bundle);
  bytes[Math.floor(bytes.length / 2)]! ^= 1;
  writeFileSync(changed, bytes);
  await expect(request({ bundle: changed })).rejects.toThrow();
  const wide = join(root, "workspace.amcpass");
  createPassportArtifact({ workspace, scopeType: "WORKSPACE", outFile: wide });
  await expect(request({ file: wide })).rejects.toThrow(/agent passport/i);
  const next = await runDiagnostic({ workspace, targetName: "default", agentId: "default", window: "7d", claimMode: "auto" });
  const newBundle = join(root, "current.amcbundle");
  exportEvidenceBundle({ workspace, runId: next.runId, outFile: newBundle });
  await expect(request()).rejects.toThrow(/latest diagnostic/);
  await expect(request({ bundle: newBundle })).rejects.toThrow(/same agent/);
  setMode(workspace, "agent");
  await expect(request()).rejects.toThrow(/owner mode/);
}, 180_000);

test("a mixed card states its weakest tier even when one event is smaller than the displayed precision", async () => {
  const { cardTier } = await import("../src/passport/cardEvidence.js");
  const { evidenceMix } = await import("../src/diagnostic/evidenceReadiness.js");
  const events = Array.from({ length: 20_000 }, () => ({ trustTier: "OBSERVED" as const }));
  const mixed = evidenceMix([...events, { trustTier: "SELF_REPORTED" }]);
  expect(mixed.evidenceTrustCoverage.selfReported).toBe(0);
  expect(cardTier(mixed.evidenceTierCounts, 1)).toBe("SELF_REPORTED");
  expect(cardTier({ observed: 1, attested: 1, selfReported: 0 }, 1)).toBe("ATTESTED");
  expect(cardTier({ observed: 3, attested: 0, selfReported: 0 }, 2)).toBe("OBSERVED");
  expect(cardTier(undefined, 1)).toBe("UNMEASURED");
  expect(cardTier({ observed: 1, attested: 1, selfReported: 0 }, 0)).toBe("UNMEASURED");
});

test("a publication requires the ordinary owner signing gate", async () => {
  const { GOVERNANCE_SIGNING_PATHS } = await import("../src/vault/operatorContext.js");
  const { OWNER_ONLY_COMMAND_PATHS } = await import("../src/mode/mode.js");
  expect(GOVERNANCE_SIGNING_PATHS).toContain("passport card");
  expect(OWNER_ONLY_COMMAND_PATHS).toContain("passport card");
});

test("card review prints the title, claim and preview before opening any listener", async () => {
  const { workspace, args } = await fixture();
  const output = execFileSync(process.execPath, [join(process.cwd(), "dist", "amc.js"), "passport", "card", args.file,
    "--name", args.name, "--bundle", args.bundle, "--endpoint", args.endpoint, "--replay-origin", args.replayOrigin],
    { cwd: workspace, encoding: "utf8", timeout: 90_000, env: { ...process.env, NO_COLOR: "1", AMC_CLAIM_LABELS_STRICT: "1" } });
  expect(output).toMatch(/^Agent Card review\nClaim: .+ · Evidence: .+\nNo listener is running\./m);
}, 150_000);
