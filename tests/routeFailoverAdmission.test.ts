/**
 * HP-09 security review: every fallback route is covered by the same session-open admission as the first route. The
 * version manifest carries the ordered list, so a lifecycle approval or change envelope bound to one model never admits
 * a list, and a workspace under an active compiled plan (which names no fallback routes) refuses a list outright.
 */
import { describe, expect, it, vi } from "vitest";
import { diffManifests, nativeSessionManifest, type AgentVersionManifest } from "../src/lifecycle/versionManifest.js";
import { evaluateChangeEnvelope, type ChangeEnvelope } from "../src/runtime/changeEnvelope.js";

vi.mock("../src/catalog/compiler/activate.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/catalog/compiler/activate.js")>();
  return { ...original, loadActiveCompiledPolicy: (workspace: string) => workspace === "/plan-active" ? ({} as never) : original.loadActiveCompiledPolicy(workspace),
    activeControlPlan: () => null };
});

const admitted: AgentVersionManifest[] = [];
vi.mock("../src/runtime/changeEnvelope.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/runtime/changeEnvelope.js")>();
  return { ...original, admitSessionAtOpen: (p: Parameters<typeof original.admitSessionAtOpen>[0]) => { admitted.push(p.manifest()); return original.admitSessionAtOpen(p); } };
});

const base: AgentVersionManifest = { v: 1, agentId: "default", deploymentId: "not_bound", model: { providerId: "anthropic", model: "claude-x", providerReportedVersion: "v1" },
  systemPromptSha256: "p", toolsDigest: "t", policyDigest: "none", compiledPlanDigest: "none", harnessVersion: "h", compositionDigest: "c", corpusDigests: [] };
const listed: AgentVersionManifest = { ...base, model: { ...base.model, fallbacks: [{ providerId: "openai", model: "gpt-x" }] } };

describe("fallback routes in session-open admission", () => {
  it("are part of the manifest's model, and adding or changing them is a model change", () => {
    const surface = { schemas: () => [] };
    const plain = nativeSessionManifest({ workspace: "/nowhere", agentId: "default", providerId: "anthropic", model: "claude-x", systemPrompt: "s",
      harnessVersion: "h", compositionDigest: "c", tools: "none", surface });
    expect(plain.model).toEqual({ providerId: "anthropic", model: "claude-x", providerReportedVersion: null });
    // MUTATION: drop `fallbacks` from nativeSessionManifest and only the first route is admitted.
    expect(nativeSessionManifest({ workspace: "/nowhere", agentId: "default", providerId: "anthropic", model: "claude-x", systemPrompt: "s",
      harnessVersion: "h", compositionDigest: "c", tools: "none", surface, fallbacks: [{ providerId: "openai", model: "gpt-x" }] }).model.fallbacks)
      .toEqual([{ providerId: "openai", model: "gpt-x" }]);
    expect(diffManifests(base, listed)).toEqual(["model"]);
    expect(diffManifests(listed, { ...listed, model: { ...listed.model, fallbacks: [{ providerId: "ollama", model: "llama" }] } })).toEqual(["model"]);
    expect(diffManifests(listed, listed)).toEqual([]);
  });

  it("a change envelope that admits the first route's versions does not admit a fallback list", () => {
    const envelope = { envelopeId: "env_1", agentId: "default", baseline: base, validUntil: Date.now() + 60_000, createdTs: Date.now(),
      allowed: [{ component: "model", rule: "provider_version_in_set", values: ["v1", "v2"], requiredTests: [] }] } as unknown as ChangeEnvelope;
    const decide = (live: AgentVersionManifest) => evaluateChangeEnvelope({ live, envelope, envelopeProblem: null, regulated: true, nowTs: Date.now(), testPassed: () => true });
    expect(decide({ ...base, model: { ...base.model, providerReportedVersion: "v2" } }).outcome).toBe("allow_in_envelope");
    const refused = decide({ ...listed, model: { ...listed.model, providerReportedVersion: "v2" } });
    expect(refused.outcome).toBe("block");
    expect(refused.reasons.join(" ")).toContain("fallbacks openai/gpt-x");
  });

  it("the composed run admits the session for its whole list, not the first route alone", async () => {
    // MUTATION: drop `fallbacks: options.fallbackRoutes` from the runner's nativeSessionManifest call and this goes red.
    const { mkdtempSync, realpathSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { initWorkspace } = await import("../src/workspace.js");
    const { runComposedTurn } = await import("../src/kernel/agentLoopRunner.js");
    const { stubProviderAdapter, stubProviderRoute, stubProviderTransport } = await import("../src/agent/stubProvider.js");
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp09-admit-"))), home = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp09-admit-home-")));
    try {
      initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
      const route = { providerId: "stub", model: "amc-stub-1", params: { max_tokens: 16, stream: true } };
      await runComposedTurn({ workspace, agentId: "default", systemPrompt: "s", prompt: "x", route, fallbackRoutes: [{ ...route, providerId: "backup" }],
        routes: [stubProviderRoute(), { providerId: "backup", adapter: stubProviderAdapter, baseUrl: "http://backup.invalid", credentialRef: null, models: ["amc-stub-1"] }],
        transport: stubProviderTransport(), credentials: { homeDir: home, env: {}, watch: false, projectDir: null, workspace: null } });
      expect(admitted.at(-1)?.model).toEqual({ providerId: "stub", model: "amc-stub-1", providerReportedVersion: null, fallbacks: [{ providerId: "backup", model: "amc-stub-1" }] });
    } finally { rmSync(workspace, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); }
  });

  it("is refused before any session row under an active compiled plan", async () => {
    const { runComposedTurn } = await import("../src/kernel/agentLoopRunner.js");
    const route = { providerId: "stub", model: "amc-stub-1", params: { max_tokens: 16, stream: true } };
    await expect(runComposedTurn({ workspace: "/plan-active", agentId: "default", prompt: "x", route, fallbackRoutes: [{ ...route, providerId: "backup" }], routes: [] }))
      .rejects.toThrow(/FALLBACK_ROUTES_REFUSED: this workspace runs under an active compiled plan/);
  });
});
