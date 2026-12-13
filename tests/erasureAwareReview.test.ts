import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { NativeTaskDescriptors, nativeTaskId, taskBodyHash } from "../src/studio/nativeTaskDescriptors.js";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reviewAssemble } from "../src/a4/assembleBuild.js";
import type { A4ProducerContext } from "../src/a4/a4RouterStages.js";
import { composeNativeAgent } from "../src/agent/nativeAgentComposition.js";
import * as runReport from "../src/agent/runReport.js";
import { STUB_PROVIDER_ID, STUB_PROVIDER_MODEL, stubProviderRoute, stubProviderTransport } from "../src/agent/stubProvider.js";
import { EMPTY_TOOL_SEAM } from "../src/agent/toolSeam.js";
import { registerHarnessCommands } from "../src/cli-harness-commands.js";
import { resolveHarnessRef } from "../src/harness/harnessCli.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import { agentPromptProfile } from "../src/prompt/agentPromptProfile.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { SessionService } from "../src/session/sessionService.js";
import { loadTrustContext } from "../src/trust/trustContext.js";
import { initWorkspace } from "../src/workspace.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

/**
 * Assemble Review and `amc harness` verify a build session with the erasure lookup agent-loop verify uses. A session
 * with an erased input, a restored input, an unanchored erasure record or a request counted as erased is never a plain
 * pass in either place: Review marks it not verified with the status named, and the harness command stops with it.
 * The verifier is replaced only to present each finding over a real, otherwise verifying session (the findings are what
 * verifyAgentRun returns for them: tests/sessionAttachmentSpill.test.ts builds them for real), and the replacement also
 * claims `ok` and `integrityOk`, so each caller is shown to block on the finding itself.
 */
const dirs: string[] = [];
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); process.exitCode = undefined; for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function workspace(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-erasure-review-")));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-erasure-review-home-")));
  dirs.push(dir, home);
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(home, "checkpoints"));
  initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
  trustFolderForTest(dir);
  return dir;
}

/** One closed session on the stub route, with a harness record, as `agent-loop run` leaves it. */
function session(dir: string): string {
  const service = new SessionService(dir);
  const registry = new AdapterRegistry();
  registry.register(stubProviderRoute());
  composeNativeAgent({ session: service, open: { agentId: "default", harnessVersion: "test", compositionDigest: "c".repeat(64), policyDigest: "p".repeat(64) },
    prompt: { profile: agentPromptProfile({ workspace: dir, agentId: "default", persona: "Persona." }) },
    route: { providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL, params: {} }, tools: () => EMPTY_TOOL_SEAM,
    makeLlm: (bound: SessionService) => new LlmRuntime({ session: bound, registry, transport: stubProviderTransport(), credentials: {
      resolve: () => null, describe: () => ({ configured: false, source: null, writable: false }),
      set: async () => { throw new Error("fixture never writes credentials"); }, unset: async () => false } }) });
  service.close({ reason: "completed" });
  return service.sessionId;
}

const reference = { requestId: "erasure-request", erasedTs: 1, latest: true, carrierEventId: "carrier-row", commitmentEventId: "commitment-row" };
const FINDINGS = [
  { name: "erased input", status: "verified-with-erasure", findings: { status: "verified-with-erasure", erasedReferences: [reference] },
    reason: "A model input was erased under a signed request. AMC could not rebuild the recorded model request." },
  { name: "restored input", status: "restored-after-erasure", findings: { status: "restored-after-erasure", erasedReferences: [reference],
    restoredAfterErasure: [{ reference: reference.carrierEventId, requestId: reference.requestId, erasedAt: "1970-01-01T00:00:00.001Z" }] },
    reason: "A model input erased under a signed request is present again." },
  { name: "unanchored erasure record", status: "unanchored-erasure-record", findings: { unanchoredErasureRecords: [{ ...reference, presence: "present" }] },
    reason: "A signed erasure record names a model input. Its monitor key needs an independent pin." },
  { name: "request counted as erased", status: "erasure-finding", findings: { requests: [{ headerEventId: "h", status: "payload-erased", detail: "erased" }] },
    reason: "A model input was erased under a signed request. AMC could not rebuild the recorded model request." }
] as const;

async function presentFinding(dir: string, id: string, findings: Record<string, unknown>): Promise<void> {
  const real = await runReport.verifyAgentRun(dir, id, loadTrustContext(), { reportSubjectErasures: true });
  vi.spyOn(runReport, "verifyAgentRun").mockResolvedValue({ ...real, ok: true, integrityOk: true, ...findings } as Awaited<ReturnType<typeof runReport.verifyAgentRun>>);
}

async function harnessCli(dir: string, ...args: string[]): Promise<string> {
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  const out: string[] = [];
  vi.spyOn(console, "log").mockImplementation((text: string) => { out.push(text); });
  vi.spyOn(console, "error").mockImplementation((text: string) => { out.push(text); });
  const program = new Command().exitOverride();
  registerHarnessCommands(program);
  await program.parseAsync(["node", "amc", "harness", ...args]);
  return out.join("\n");
}

function reviewContext(dir: string, id: string): A4ProducerContext {
  const clientRequestId = randomUUID(), taskId = nativeTaskId("owner", clientRequestId);
  const start = { clientRequestId, agentId: "default", provider: "stub", prompt: "Check the example", tools: "none", maxSteps: 4, maxTokens: 256 };
  const descriptors = new NativeTaskDescriptors(dir);
  descriptors.lock(() => descriptors.write({ kind: "amc/studio-native-task/v1", taskId, principalId: "owner",
    agentId: "default", provider: "stub", demo: false, sessionId: id, model: null, tools: "none", toolsDigest: null,
    maxSteps: 4, maxTokens: 256, createdAt: 1, updatedAt: 2, revision: 1, pendingTurn: false, closed: true,
    submissions: [{ clientRequestId, revision: 1, bodyHash: taskBodyHash(start) }] }));
  const headEventHash = readNativeSessionEvents(dir, id).at(-1)!.event_hash;
  const view = { ...start, taskId, model: null, toolsDigest: null, sessionId: id, state: "closed", canResume: false, turnEndReason: "complete", validationSelection: null,
    history: { headEventHash }, validation: { status: "not-configured", checks: [] }, approvals: [] };
  const planned = { planTaskId: "plan-1", taskId, ownerKey: "owner", ownerUsername: "owner", start };
  const spec = { build: { sessions: [planned] }, unsupported: [], path: "native" };
  return {
    workspace: dir, now: Date.now(), principal: { key: "owner" },
    native: { service: { poll: () => ({ task: view }) }, principalId: "owner", demo: false },
    state: { project: { agent_id: "default", revision_no: 1 }, chain: [], revisions: [{ stage: "assemble", revision_no: 1, spec_json: JSON.stringify(spec) }] }
  } as unknown as A4ProducerContext;
}

type ReviewedSession = { integrity: { integrityOk: boolean | null; ok: boolean | null; erasure: { status: string; reason: string } | null;
  report: { integrity: { status: string; errors: string[] } } | null }; phases: Array<{ phase: string; status: string }> };
const reviewedSession = async (dir: string, id: string): Promise<ReviewedSession> =>
  ((await reviewAssemble(reviewContext(dir, id))).spec as { review: { sessions: ReviewedSession[] } }).review.sessions[0]!;

describe("a session without an erasure finding", () => {
  it("passes both callers as before", async () => {
    const dir = workspace();
    const id = session(dir);
    expect((await resolveHarnessRef(dir, id)).label).toBe(`session ${id}`);
    const reviewed = await reviewedSession(dir, id);
    expect(reviewed.integrity.erasure).toBeNull();
    expect(reviewed.integrity.integrityOk).toBe(true);
  });
});

describe.each(FINDINGS)("a session with an $name", ({ status, findings, reason }) => {
  it("amc harness stops with the named status and never uses the record", async () => {
    const dir = workspace();
    const id = session(dir);
    await presentFinding(dir, id, findings);
    const words = `Session ${id} reads as ${status}, not verified: ${reason} Its harness record is not used. Check it with: amc agent-loop verify ${id}`;
    await expect(resolveHarnessRef(dir, id)).rejects.toThrow(words);
    expect(await harnessCli(dir, "verify", id)).toContain(words);
    expect(process.exitCode).toBe(1);
  });

  it("Assemble Review records it as not verified with the named status, never a plain pass", async () => {
    const dir = workspace();
    const id = session(dir);
    await presentFinding(dir, id, findings);
    const reviewed = await reviewedSession(dir, id);
    expect(reviewed.integrity).toMatchObject({ integrityOk: false, ok: false, erasure: { status, reason } });
    expect(reviewed.integrity.report?.integrity).toEqual({ status: "fail", errors: expect.arrayContaining([`${status}: ${reason}`]) });
    expect(reviewed.phases.find(phase => phase.phase === "evidence-verification")?.status).not.toBe("verified");
  });
});

describe("a session under a changed workspace identity (HP-56)", () => {
  const note = "This machine anchored a different workspace identity at this path; the store was replaced or the workspace was re-created.";
  it("Assemble Review records it as not verified, named head-anchor-identity-changed", async () => {
    const dir = workspace();
    const id = session(dir);
    await presentFinding(dir, id, { headAnchor: { checked: true, position: null, status: "identity-changed" } });
    const reviewed = await reviewedSession(dir, id);
    expect(reviewed.integrity).toMatchObject({ integrityOk: false, ok: false, erasure: { status: "head-anchor-identity-changed", reason: expect.stringContaining(note) } });
    await expect(resolveHarnessRef(dir, id)).rejects.toThrow(note);
  });
});
