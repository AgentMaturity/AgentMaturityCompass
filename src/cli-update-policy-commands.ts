import type { Command } from "commander";
import { relative, sep } from "node:path";
import { resolveAgentId } from "./fleet/paths.js";
import { readContained } from "./utils/containedFs.js";
import { containedPath } from "./utils/pathSafety.js";
import { escapeTerminalControls, oneLineText } from "./utils/terminalEscape.js";

interface StatusOptions { agent?: string; json?: boolean; request?: boolean; sessionTokenFile?: string }

function fail(error: unknown): void {
  console.error(oneLineText(error instanceof Error ? error.message : String(error), 1024));
  process.exitCode = 1;
}

async function statusCommand(workspace: string, agentId: string, opts: StatusOptions): Promise<void> {
  if (opts.request && opts.sessionTokenFile === undefined) throw new Error("--request needs --session-token-file from amc approvals login.");
  const [{ readNativeUpdatePolicy, evaluateNativeUpdate, requestNativeUpdateApproval }, { readNativeUpdateObservation }] = await Promise.all([
    import("./lifecycle/nativeUpdatePolicy.js"), import("./lifecycle/updatePolicyEvidence.js"),
  ]);
  const policy = readNativeUpdatePolicy(workspace);
  const observed = await readNativeUpdateObservation(workspace, agentId);
  const decision = evaluateNativeUpdate({ workspace, agentId, policy, manifest: observed?.manifest ?? null });
  const required = policy.state === "absent" ? "No update policy is installed."
    : policy.state === "invalid" ? "A signed, readable update policy is required."
      : policy.outcome === "block" ? "A current approval for this exact version is required."
        : policy.outcome === "require-suite" ? `A verified passing result from suite ${policy.suite?.id ?? "(unavailable)"} is required.`
          : "AMC records a notice when a version opens without a current approval.";
  const observedAt = observed ? new Date(observed.ts).toISOString() : null;
  if (opts.request && opts.sessionTokenFile !== undefined) {
    if (policy.state !== "verified" || policy.outcome === "require-suite") throw new Error("Install a signed block or notify policy before requesting a version approval.");
    if (observed === null) throw new Error("No verified version was observed. Try opening a session with the version you want to approve.");
    if (observed.manifest.toolsDigest === null) throw new Error("The observed version has no verified tools digest. Check the tools policy and try another session before requesting approval.");
    const approval = await requestNativeUpdateApproval({ workspace, manifest: observed.manifest, sessionTokenFile: opts.sessionTokenFile });
    if (opts.json) console.log(escapeTerminalControls(JSON.stringify({ agentId, observedAt, versionDigest: decision.versionDigest, approval }, null, 2)));
    else console.log(escapeTerminalControls(`Requested approval ${approval.approvalRequestId} for version ${decision.versionDigest}.\n`
      + `Ask another authorised reviewer to decide in amc approvals with --expect-request-digest ${approval.requestBindingDigest}.`));
    return;
  }
  if (opts.json) {
    console.log(escapeTerminalControls(JSON.stringify({ agentId, observedAt, required, ...decision }, null, 2)));
    return;
  }
  const lines = [`Update policy for ${agentId}`,
    `Last observed version ${decision.versionDigest ?? "unknown"}${observedAt === null ? "" : ` at ${observedAt}`}`,
    `Last approved version ${decision.lastApprovedVersionDigest ?? "unknown"}${decision.approvedAt === null ? "" : ` at ${new Date(decision.approvedAt).toISOString()}`}`,
    oneLineText(required)];
  if (decision.missing !== null) lines.push(oneLineText(decision.missing));
  console.log(escapeTerminalControls(lines.join("\n")));
}

export function registerUpdatePolicyCommands(lifecycle: Command, defaultAgent: () => string | undefined): void {
  lifecycle.command("update-status")
    .description("Show the last observed version, the last approval, and what the signed update policy needs")
    .option("--agent <id>", "agent ID (overrides global --agent)")
    .option("--request", "request approval of the exact last observed version")
    .option("--session-token-file <file>", "owner session token from amc approvals login (required with --request)")
    .option("--json", "print JSON")
    .action(async (opts: StatusOptions) => {
      const workspace = process.cwd();
      try { await statusCommand(workspace, resolveAgentId(workspace, opts.agent ?? defaultAgent()), opts); }
      catch (error) { fail(error); }
    });
  lifecycle.command("update-policy")
    .description("Sign and install a workspace update policy written by an owner")
    .requiredOption("--file <yaml>", "policy YAML file inside the workspace")
    .requiredOption("--session-token-file <file>", "owner session token from amc approvals login")
    .action(async (opts: { file: string; sessionTokenFile: string }) => {
      const workspace = process.cwd();
      try {
        const path = relative(workspace, containedPath(workspace, "the workspace", opts.file)).split(sep).join("/");
        const bytes = readContained(workspace, path, 64 * 1024);
        const { installNativeUpdatePolicy } = await import("./lifecycle/nativeUpdatePolicy.js");
        const result = await installNativeUpdatePolicy({ workspace, bytes, sessionTokenFile: opts.sessionTokenFile });
        console.log(`Installed signed update policy ${result.policySha256}.`);
      } catch (error) { fail(error); }
    });
}
