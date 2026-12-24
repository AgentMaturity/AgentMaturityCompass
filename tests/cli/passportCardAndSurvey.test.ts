import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Command } from "commander";
import { afterEach, expect, test, vi } from "vitest";
import { exportEvidenceBundle } from "../../src/bundles/bundle.js";
import { registerPassportCard } from "../../src/cli/passportCard.js";
import { printIncompleteSurvey } from "../../src/cli/questionApplicabilityCli.js";
import { runDiagnostic } from "../../src/diagnostic/runner.js";
import { createPassportArtifact } from "../../src/passport/passportArtifact.js";
import { defaultPassportPolicy } from "../../src/passport/passportPolicySchema.js";
import { savePassportPolicy } from "../../src/passport/passportStore.js";
import { openPassportCard } from "../../src/passport/agentCard.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";

const LOADED_MS = 180_000;

// The command leaves its listener open until Ctrl+C. Keep the real result, so that the test can close it.
const opened: Awaited<ReturnType<typeof openPassportCard>>[] = [];
vi.mock("../../src/passport/agentCard.js", async importOriginal => {
  const real = await importOriginal<typeof import("../../src/passport/agentCard.js")>();
  return { ...real, openPassportCard: async (...args: Parameters<typeof openPassportCard>) => {
    const result = await real.openPassportCard(...args);
    opened.push(result);
    return result;
  } };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

test("card review names no private file, and only the approved digest opens discovery", async () => {
  const root = mkdtempSync(join(tmpdir(), "passport-review-"));
  const workspace = join(root, "workspace"), bundle = join(root, "private.amcbundle"), file = join(root, "private.amcpass");
  vi.stubEnv("HOME", root);
  vi.stubEnv("AMC_HOME", join(root, "operator"));
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(root, "credentials.yaml"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("AMC_NO_SIGN", "0");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  try {
    pinWorkspaceMonitor(workspace);
    savePassportPolicy(workspace, defaultPassportPolicy());
    const run = await runDiagnostic({ workspace, targetName: "default", agentId: "default", window: "14d", claimMode: "auto" });
    exportEvidenceBundle({ workspace, runId: run.runId, outFile: bundle });
    createPassportArtifact({ workspace, scopeType: "AGENT", scopeId: "default", outFile: file });
    vi.spyOn(process, "cwd").mockReturnValue(workspace);
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => { lines.push(line); });
    async function card(...options: string[]) {
      lines.length = 0;
      const program = new Command().exitOverride();
      registerPassportCard(program);
      await program.parseAsync(["card", file, "--bundle", bundle, "--name", "Sample Desk", "--endpoint",
        "https://desk.example/a2a", "--replay-origin", "https://review.example", ...options], { from: "user" });
      return lines.join("\n");
    }
    await expect(card("--port", "12px")).rejects.toThrow("Choose a local port or 0.");
    const json = await card("--json");
    expect(lines).toHaveLength(1);
    const review = JSON.parse(json);
    expect(review).toMatchObject({ phase: "review", port: 0, card: { name: "Sample Desk" },
      evidence: { issuer: "self", tier: "UNMEASURED" }, reviewDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(review).not.toHaveProperty("url");
    const text = await card();
    expect(text).toContain("No listener is running");
    expect(text).toContain("They do not certify safety");
    expect(text).toContain("--approve " + review.reviewDigest);
    for (const hidden of [basename(root), basename(bundle), basename(file), run.runId]) expect(text + json).not.toContain(hidden);
    await expect(card("--approve", "0".repeat(64))).rejects.toThrow("Review the current public summary");
    expect(opened.map(result => result.phase)).toEqual(["review", "review"]);
    const shared = await card("--approve", review.reviewDigest);
    const serving = opened.at(-1)!;
    if (serving.phase !== "serving") throw new Error("Expected the approved listener");
    expect(shared).toContain("Local discovery is available at " + serving.url);
    expect(shared).toContain("Key ID " + review.keyId);
    expect(shared).toContain(review.publicKeyPem.trim());
    expect(shared).toContain("Stop with Ctrl+C. Discovery expires by " + new Date(serving.expires).toISOString());
    const response = await fetch(serving.url);
    expect(await response.json()).toMatchObject({ name: "Sample Desk", supportedInterfaces: [{ url: "https://desk.example/a2a" }] });
    const handshake = JSON.parse(await card("--approve", review.reviewDigest, "--json"));
    expect(lines).toHaveLength(1);
    expect(handshake).toMatchObject({ phase: "serving", url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\//), keyId: review.keyId });
  } finally {
    for (const result of opened.splice(0)) if (result.phase === "serving") await result.close();
    lockVault(workspace);
    rmSync(root, { recursive: true, force: true });
  }
}, LOADED_MS);

test("only an incomplete survey prints a refusal and withholds both grade and score", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const scope = { methodologyVersion: "test", excludedCount: 0 };
  expect(printIncompleteSurvey(scope, true)).toBe(false);
  expect(log).not.toHaveBeenCalled();
  const incomplete = { ...scope, incomplete: true, incompleteReason: "Too many excluded questions." };
  expect(printIncompleteSurvey(incomplete, false)).toBe(true);
  expect(log).toHaveBeenCalledWith(expect.stringContaining(incomplete.incompleteReason));
  expect(printIncompleteSurvey(incomplete, true)).toBe(true);
  expect(JSON.parse(log.mock.calls[1]![0])).toMatchObject({ overallGrade: null, overallScore: null,
    assessmentBasis: "self_reported", evidenceVerified: false, incompleteReason: incomplete.incompleteReason });
});
