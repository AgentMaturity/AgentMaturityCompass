import type { Command } from "commander";
import { relative, sep } from "node:path";
import type { readNativeUpdateReview } from "./lifecycle/updatePolicyEvidence.js";
import { resolveAgentId } from "./fleet/paths.js";
import { readContained, readContainedOrNull } from "./utils/containedFs.js";
import { containedPath } from "./utils/pathSafety.js";
import { escapeTerminalControls, oneLineText } from "./utils/terminalEscape.js";

interface StatusOptions { agent?: string; json?: boolean; request?: string; revoke?: boolean; sessionTokenFile?: string }

function fail(error: unknown): void {
  console.error(oneLineText(error instanceof Error ? error.message : String(error), 1024));
  process.exitCode = 1;
}

async function requestVersion(workspace: string, observed: NonNullable<ReturnType<typeof readNativeUpdateReview>>, sessionTokenFile: string, json?: boolean): Promise<void> {
  if (observed.manifest.toolsDigest === null) throw new Error("The observed version has no verified tools digest. Check the tools policy and try another session before requesting approval.");
  const [{ nativeUpdateApprovals, requestNativeUpdateApproval }, { readNativeUpdateReview }, { diffManifests }] = await Promise.all([
    import("./lifecycle/nativeUpdateApproval.js"), import("./lifecycle/updatePolicyEvidence.js"), import("./lifecycle/versionManifest.js"),
  ]);
  const { manifest, agentId, ts, versionDigest, sessionId } = observed;
  const { latest } = nativeUpdateApprovals(workspace, agentId, versionDigest, Date.now());
  const changedParts = latest === null ? null : diffManifests(latest.manifest, manifest);
  const previous = latest?.sessionId ? readNativeUpdateReview(workspace, agentId, latest.sessionId, latest.versionDigest) : null;
  let harnessDiff: string[] | undefined;
  if (previous?.harness && observed.harness) {
    const [{ renderDiff }, { diffHarnessRecords }] = await Promise.all([import("./harness/harnessCli.js"), import("./harness/harnessRecord.js")]);
    harnessDiff = renderDiff(previous.harness, observed.harness, diffHarnessRecords(previous.harness.record, observed.harness.record));
  }
  const lastApprovedVersionDigest = latest?.versionDigest ?? null;
  const approval = await requestNativeUpdateApproval({ workspace, manifest, sessionTokenFile,
    review: { sessionId, observedAt: ts, lastApprovedVersionDigest, changedParts, ...(harnessDiff === undefined ? {} : { harnessDiff }) } });
  const observedAt = new Date(ts).toISOString();
  const landing = await evolveLanding(workspace, agentId, approval.approvalRequestId);
  const lines = [`Requested approval ${approval.approvalRequestId} for version ${versionDigest}.`,
    `Observed in session ${sessionId} at ${observedAt}.`,
    `Last approved version ${lastApprovedVersionDigest ?? "unavailable"}.`,
    changedParts === null ? "Changed parts unavailable without an approved version." : `Changed parts: ${changedParts.join(", ") || "none"}.`,
    ...(harnessDiff ?? []),
    ...(landing === null ? [`Review with amc approvals show --agent ${agentId} ${approval.approvalRequestId}.`] : landing.lines),
    `Ask another authorised reviewer to decide in amc approvals with --expect-request-digest ${approval.requestBindingDigest}.`];
  console.log(escapeTerminalControls(json ? JSON.stringify({ agentId, observedAt, versionDigest, sessionId, lastApprovedVersionDigest,
    changedParts, harnessDiff: harnessDiff ?? null, approval, evolveReview: landing?.json ?? null }, null, 2) : lines.join("\n")));
}

/** For an evolve landing (src/evolve/evolveReview.ts): the lines that lead reviewers to the persona they approve. */
export async function evolveLanding(workspace: string, agentId: string, approvalId: string): Promise<{ lines: string[]; json: Record<string, string> } | null> {
  const [{ getApprovalInboxItem }, { evolveLandingOf }] = await Promise.all([import("./approvals/approvalInbox.js"), import("./evolve/evolveReview.js")]);
  const landing = evolveLandingOf(workspace, getApprovalInboxItem({ workspace, agentId, approvalRequestId: approvalId }).request);
  if (landing === null) return null;
  const show = `amc evolve show ${landing.loopId} --approval ${approvalId}`;
  return { json: { ...landing, show }, lines: [`This request changes the agent's instructions: an evolved persona from loop ${landing.loopId}. Review content sha256 ${landing.contentDigest}.`,
    `Review exactly what is approved with ${show}.`] };
}

async function statusCommand(workspace: string, agentId: string, opts: StatusOptions): Promise<void> {
  if (opts.request !== undefined && opts.revoke) throw new Error("Choose either --request or --revoke.");
  if (opts.revoke) {
    if (opts.sessionTokenFile === undefined) throw new Error("--revoke needs --session-token-file from amc approvals login.");
    const { revokeNativeUpdateApproval } = await import("./lifecycle/nativeUpdateApproval.js");
    const { revoked } = revokeNativeUpdateApproval({ workspace, agentId, sessionTokenFile: opts.sessionTokenFile });
    console.log(escapeTerminalControls(opts.json ? JSON.stringify({ agentId, revoked })
      : revoked ? `Revoked the update approval for ${agentId}.` : `No current update approval for ${agentId}.`));
    return;
  }
  if (opts.request !== undefined && opts.sessionTokenFile === undefined) throw new Error("--request needs --session-token-file from amc approvals login.");
  const [{ readNativeUpdatePolicy, evaluateNativeUpdate }, { readNativeUpdateReview }] = await Promise.all([
    import("./lifecycle/nativeUpdatePolicy.js"), import("./lifecycle/updatePolicyEvidence.js"),
  ]);
  const policy = readNativeUpdatePolicy(workspace);
  if (opts.request !== undefined && opts.sessionTokenFile !== undefined) {
    if (policy.state !== "verified" || policy.outcome === "require-suite") throw new Error("Install a signed block or notify policy before requesting a version approval.");
    const observed = readNativeUpdateReview(workspace, agentId, opts.request);
    if (observed === null) throw new Error("No verified version matches the named digest or session for this agent.");
    await requestVersion(workspace, observed, opts.sessionTokenFile, opts.json);
    return;
  }
  const observed = readNativeUpdateReview(workspace, agentId);
  const decision = evaluateNativeUpdate({ workspace, agentId, policy, manifest: observed?.manifest ?? null });
  const required = policy.state === "absent" ? "No update policy is installed."
    : policy.state === "invalid" ? "A signed, readable update policy is required."
      : policy.outcome === "block" ? "A current approval for this exact version is required."
        : policy.outcome === "require-suite" ? `A verified passing result from suite ${policy.suite?.id ?? "(unavailable)"} run with the deployed agent's composition is required.`
          : "AMC records a notice when a version opens without a current approval.";
  const observedAt = observed ? new Date(observed.ts).toISOString() : null;
  if (opts.json) {
    console.log(escapeTerminalControls(JSON.stringify({ agentId, observedAt, ...(observed === null ? {} : { sessionId: observed.sessionId }), required, ...decision }, null, 2)));
    return;
  }
  const lines = [`Update policy for ${agentId}`,
    `Last observed version ${decision.versionDigest ?? "unknown"}${observed === null ? "" : ` in session ${observed.sessionId} at ${observedAt}`}`,
    `Last approved version ${decision.lastApprovedVersionDigest ?? "unknown"}${decision.approvedAt === null ? "" : ` at ${new Date(decision.approvedAt).toISOString()}`}`,
    oneLineText(required)];
  if (decision.missing !== null) lines.push(oneLineText(decision.missing));
  console.log(escapeTerminalControls(lines.join("\n")));
}

export function registerUpdatePolicyCommands(lifecycle: Command, defaultAgent: () => string | undefined): void {
  lifecycle.command("update-status")
    .description("Show the last observed version, the last approval, and what the signed update policy needs")
    .option("--agent <id>", "agent ID (overrides global --agent)")
    .option("--request <digest-or-session>", "request approval of the named version digest or verified session")
    .option("--revoke", "revoke the current version approval for this agent")
    .option("--session-token-file <file>", "owner session token from amc approvals login (required with --request or --revoke)")
    .option("--json", "print JSON")
    .action(async (opts: StatusOptions) => {
      const workspace = process.cwd();
      try { await statusCommand(workspace, resolveAgentId(workspace, opts.agent ?? defaultAgent()), opts); }
      catch (error) { fail(error); }
    });
  lifecycle.command("update-policy")
    .description("Sign and install or remove a workspace update policy")
    .option("--file <yaml>", "policy YAML file inside the workspace")
    .option("--remove", "record signed removal of the workspace update policy")
    .requiredOption("--session-token-file <file>", "owner session token from amc approvals login")
    .action(async (opts: { file?: string; remove?: boolean; sessionTokenFile: string }) => {
      const workspace = process.cwd();
      try {
        const { installNativeUpdatePolicy, removeNativeUpdatePolicy } = await import("./lifecycle/nativeUpdatePolicy.js");
        if (opts.remove) {
          if (opts.file !== undefined) throw new Error("Choose either --file or --remove.");
          const { removed } = removeNativeUpdatePolicy({ workspace, sessionTokenFile: opts.sessionTokenFile });
          console.log(removed ? "Removed the signed update policy." : "No signed update policy to remove.");
          return;
        }
        if (opts.file === undefined) throw new Error("Choose either --file or --remove.");
        const path = relative(workspace, containedPath(workspace, "the workspace", opts.file)).split(sep).join("/");
        const bytes = readContained(workspace, path, 64 * 1024);
        const { default: YAML } = await import("yaml");
        let parsed: { schema?: unknown } | null;
        try { parsed = YAML.parse(bytes.toString("utf8")) as typeof parsed; }
        catch { throw new Error("The update policy is not readable YAML."); }
        const legacySignature = parsed?.schema === "amc.a4-update-policy/v1" ? readContainedOrNull(workspace, `${path}.sig`, 64 * 1024) : null;
        const result = await installNativeUpdatePolicy({ workspace, bytes, sessionTokenFile: opts.sessionTokenFile,
          ...(legacySignature === null ? {} : { legacySignature }) });
        console.log(`Installed signed update policy ${result.policySha256}.`);
      } catch (error) { fail(error); }
    });
}
