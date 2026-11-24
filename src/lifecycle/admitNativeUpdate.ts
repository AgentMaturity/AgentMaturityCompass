import { publishNativeConnectorEvidence } from "../integrations/connectorPublication.js";
import { admitSessionAtOpen } from "../runtime/changeEnvelope.js";
import type { SessionService } from "../session/sessionService.js";
import type { AgentVersionManifest } from "./versionManifest.js";
import { evaluateNativeUpdate, readNativeUpdatePolicy } from "./nativeUpdatePolicy.js";
import { UPDATE_POLICY_DECISION_AUDIT, UPDATE_POLICY_REFUSED } from "./updatePolicyEvidence.js";

export class NativeUpdatePolicyRefused extends Error {
  readonly code = UPDATE_POLICY_REFUSED;
  constructor(missing: string) {
    super(`Update policy refused this session. ${missing}`);
    this.name = "NativeUpdatePolicyRefused";
  }
}

/** Update policy can add a refusal to native admission. Its evidence uses the session's own signed writer. */
export function admitNativeUpdate(input: { workspace: string; agentId: string; manifest: () => AgentVersionManifest; nowTs: number;
  record?: SessionService["recordProjectedEvidence"]; harnessDigest?: () => string | null; inheritedFromSessionId?: string }): void {
  const { workspace, agentId, nowTs } = input;
  const policy = readNativeUpdatePolicy(workspace);
  if (policy.state === "absent") return;
  if (process.env.AMC_NO_SIGN === "1" || input.record === undefined) {
    throw new NativeUpdatePolicyRefused("Start a session that can sign its update decision.");
  }
  let manifest: AgentVersionManifest | null;
  try {
    const live = input.manifest();
    manifest = live.agentId === agentId ? live : null;
  } catch {
    manifest = null; // The policy decision names the unavailable version or signature.
  }
  const decision = evaluateNativeUpdate({ workspace, agentId, policy, manifest, nowTs });
  const meta = { ...decision, auditType: UPDATE_POLICY_DECISION_AUDIT, agentId, manifest,
    harnessDigest: input.harnessDigest?.() ?? null,
    ...(input.inheritedFromSessionId === undefined ? {} : { inheritedFromSessionId: input.inheritedFromSessionId }) };
  let committed: ReturnType<SessionService["recordProjectedEvidence"]>;
  try { committed = input.record({ eventType: "audit", payload: JSON.stringify(meta), meta }); }
  catch { throw new NativeUpdatePolicyRefused("AMC could not record the signed update decision."); }
  if (decision.decision === "refuse") {
    publishNativeConnectorEvidence(workspace, agentId, "UPDATE_POLICY_REFUSED", committed, { status: "REFUSED" });
    throw new NativeUpdatePolicyRefused(decision.missing ?? "Review the update policy and the running version.");
  }
}

/** Apply the update policy before lifecycle admission, sharing one lazily resolved manifest and open time. */
export function admitNativeSessionAtOpen(input: Parameters<typeof admitSessionAtOpen>[0] & {
  recordUpdate: SessionService["recordProjectedEvidence"];
  harnessDigest: () => string | null;
}): ReturnType<typeof admitSessionAtOpen> {
  const { workspace, agentId, recordUpdate, harnessDigest } = input;
  const now = input.now ?? Date.now();
  let live: AgentVersionManifest | undefined;
  const manifest = () => (live ??= input.manifest());
  admitNativeUpdate({ workspace, agentId, manifest, nowTs: now, record: recordUpdate, harnessDigest });
  return admitSessionAtOpen({ workspace, agentId, manifest, now });
}
