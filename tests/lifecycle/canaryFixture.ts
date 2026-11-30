/** HP-42 canary test fixture: an owner workspace with a signed update policy, a granted candidate, and a session opener. */
import { vi } from "vitest";
import YAML from "yaml";
import { admitNativeSessionAtOpen } from "../../src/lifecycle/admitNativeUpdate.js";
import { installNativeUpdatePolicy, requestNativeUpdateApproval } from "../../src/lifecycle/nativeUpdatePolicy.js";
import { manifestDigest, type AgentVersionManifest } from "../../src/lifecycle/versionManifest.js";
import { SessionService } from "../../src/session/sessionService.js";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";
import { AGENT, AUDITOR, decideBound, governanceFixture, loginAs, OWNER } from "../governor/governanceFixture.js";
import { manifest } from "./lifecycleFixture.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";

export const baseline = manifest();
export const candidate = manifest({ compositionDigest: "candidate-composition" });
const policy = (enforcement: string) => Buffer.from(YAML.stringify({ schema: "amc.a4-update-policy/v2", channel: "stable", versionPin: null,
  approvalRequired: true, windows: null, autoRollbackOn: [], enforcement,
  ...(enforcement === "require-suite" ? { suite: { id: "rollout", sha256: "a".repeat(64), result: "suite/result.json", resultSha256: "e".repeat(64) } } : {}) }));

export async function owner(enforcement: string | null = "notify", grant = true) {
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, undefined);
  const { workspace, ledger } = governanceFixture();
  pinWorkspaceMonitor(workspace); // drift counts only sessions verified on a pinned, clean ledger
  const { tokenFile } = loginAs(workspace, "canary-owner", ["OWNER"]);
  if (enforcement !== null) await installNativeUpdatePolicy({ workspace, sessionTokenFile: tokenFile, bytes: policy(enforcement) });
  if (grant && enforcement !== null) decideBound(workspace, await requestNativeUpdateApproval({ workspace, sessionTokenFile: tokenFile, manifest: candidate }), [OWNER, AUDITOR]);
  return { workspace, tokenFile, ledger };
}

export const planInput = (workspace: string, sessionTokenFile: string, overrides: Record<string, unknown> = {}) => ({
  workspace, agentId: AGENT, sessionTokenFile, candidateVersionDigest: manifestDigest(candidate), baselineVersionDigest: manifestDigest(baseline),
  percent: 100, startAt: Date.now() - 60_000, durationMs: 3_600_000, stopConditions: [], shadow: { enabled: false, maxRuns: 0, maxTokens: 0 }, ...overrides
});

/** Opens a session of `version`, runs canary admission, and returns the refusal text or "admitted" with the session's audit rows. */
export function start(workspace: string, version: AgentVersionManifest | null, options: { turns?: number; error?: boolean; record?: () => never; tools?: readonly { auditType: string; actionClass: string }[] } = {}) {
  const live = version ?? baseline;
  const writer = new SessionService(workspace);
  writer.open({ agentId: AGENT, harnessVersion: live.harnessVersion, compositionDigest: live.compositionDigest, policyDigest: live.policyDigest });
  let result = "admitted";
  try {
    admitNativeSessionAtOpen({ workspace, agentId: AGENT, manifest: () => { if (version === null) throw new Error("no manifest"); return live; },
      recordUpdate: options.record ?? (row => writer.recordProjectedEvidence(row)), harnessDigest: () => null, sessionId: writer.sessionId,
      priorRows: () => writer.readEvents() });
    for (let turn = 0; turn < (options.turns ?? 0); turn += 1) {
      writer.startTurn({ trigger: "user" }); writer.recordUserMessage("q"); writer.startStep();
      const tool = options.tools?.[turn];
      if (tool) writer.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(tool), meta: { ...tool } });
      writer.endStep({ stopReason: "end_turn", usage: null }); writer.endTurn({ reason: options.error ? "error" : "complete" } as never); writer.sealTurn();
    }
  } catch (error) { result = (error as Error).message; }
  const rows = writer.readEvents();
  writer.close({ reason: "complete" });
  return { result, rows, sessionId: writer.sessionId };
}

export const audits = (rows: readonly { event_type: string; meta_json: string }[], type: string) =>
  rows.filter(row => row.event_type === "audit").map(row => JSON.parse(row.meta_json) as Record<string, unknown>).filter(meta => meta.auditType === type);

/** Opens a session of `version` with these rows already in it (a resumed session), returning the refusal text or "admitted". */
export function resume(workspace: string, version: AgentVersionManifest, prior: readonly { event_type: string; meta_json: string }[]): string {
  const writer = new SessionService(workspace);
  writer.open({ agentId: AGENT, harnessVersion: version.harnessVersion, compositionDigest: version.compositionDigest, policyDigest: version.policyDigest });
  try {
    admitNativeSessionAtOpen({ workspace, agentId: AGENT, manifest: () => version, recordUpdate: row => writer.recordProjectedEvidence(row),
      harnessDigest: () => null, sessionId: writer.sessionId, priorRows: () => prior as never });
    return "admitted";
  } catch (error) { return (error as Error).message; } finally { writer.close({ reason: "complete" }); }
}
