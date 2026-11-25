import chalk from "chalk";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import type { Command } from "commander";
import { deliverApprovalLifecycle } from "./approvalDelivery.js";
import { approvalRequestBindingDigest } from "./approvalChainStore.js";
import { decideApprovalForIntent } from "./approvalEngine.js";
import {
  getApprovalInboxItem,
} from "./approvalInbox.js";
import { parseApprovalActivityQuery, searchApprovalActivity } from "./approvalActivity.js";
import { registerApprovalAskCommand } from "./approvalAskCommand.js";
import { readNativeApprovalActor } from "../setup/nativeApprovalIdentity.js";
import { registerNativeApprovalLoginCommands } from "./nativeApprovalLoginCli.js";
import { approvalSignatureLines, registerEsignCommands } from "../esign/esignCli.js";
import { approvalEsignFields } from "../esign/esignApproval.js";
import {
  parseApprovalMode,
  parseApprovalReviewerRoles
} from "./approvalCli.js";

interface ApprovalReviewerOptions {
  agent: string;
  reason: string;
  username: string;
  roles: string;
  userId?: string;
  sessionTokenFile?: string;
  expectRequestDigest?: string;
  sign?: string;
}

function reviewerFor(workspace: string, approvalId: string, opts: ApprovalReviewerOptions) {
  const roles = parseApprovalReviewerRoles(opts.roles);
  // Without a session token the reviewer fields are self-asserted: the engine refuses them an EXECUTE approval (H-1).
  const supplied = { userId: opts.userId ?? opts.username, username: opts.username, roles, boundDigest: undefined as string | undefined,
    authentication: "self-asserted" as "self-asserted" | "authenticated" };
  if (opts.sessionTokenFile === undefined && opts.expectRequestDigest === undefined) return supplied;
  if (!opts.sessionTokenFile || !opts.expectRequestDigest) throw new Error("Authenticated native decisions require both --session-token-file and --expect-request-digest");
  const actor = readNativeApprovalActor(workspace, opts.sessionTokenFile);
  if (actor.userId !== supplied.userId || actor.username !== supplied.username || [...actor.roles].sort().join(",") !== [...roles].sort().join(",")) throw new Error("Reviewer fields do not match the authenticated workspace session");
  const inbox = getApprovalInboxItem({ workspace, agentId: opts.agent, approvalRequestId: approvalId });
  if (!inbox.requestIntegrity.valid || !inbox.chainIntegrity.valid || !inbox.contextIntegrity.valid || inbox.status !== "PENDING"
    || inbox.request.approvalRequestId !== approvalId || inbox.request.agentId !== opts.agent) throw new Error("Approval changed or is no longer trusted and pending; review it again");
  // The reviewed digest is the inbox digest (over the whole request) or the engine's binding digest, which leaves the
  // request's initiator out (P1-78); either names this pending request, and the decision binds the engine's digest.
  const boundDigest = approvalRequestBindingDigest(inbox.request);
  if (opts.expectRequestDigest !== inbox.requestDigestSha256 && opts.expectRequestDigest !== boundDigest) throw new Error("Approval changed or is no longer trusted and pending; review it again");
  if (!actor.roles.some(role => inbox.request.rolesAllowed.includes(role))) throw new Error("Authenticated reviewer has no role allowed for this request");
  return { ...actor, boundDigest, authentication: "authenticated" as const };
}

export function registerApprovalCliCommands(program: Command): void {
  const approvals = program.command("approvals").description("Signed approval inbox operations");

  // The ASKING side of the same group. Registered here rather than from cli.ts
  // because src/cli.ts sits at its line-ratchet baseline, and because a question
  // and its answer belong under one command group.
  registerApprovalAskCommand(approvals);
  registerNativeApprovalLoginCommands(approvals);
  registerEsignCommands(program); // HP-40: `amc esign`, a sibling group registered here so src/cli.ts gains no line

  approvals
    .command("list")
    .requiredOption("--agent <agentId>", "agent ID")
    .option("--status <status>", "pending|quorum-met|approved|denied|consumed|expired|cancelled")
    .option("--query <requestId>", "case-insensitive approval request ID substring")
    .option("--action-class <class>", "approval action class")
    .option("--risk-tier <tier>", "low|medium|high|critical")
    .option("--effective-mode <mode>", "simulate|execute")
    .option("--created-after <timestamp>", "inclusive RFC3339 or epoch-ms lower bound")
    .option("--created-before <timestamp>", "inclusive RFC3339 or epoch-ms upper bound")
    .option("--order <order>", "newest|oldest", "newest")
    .option("--limit <count>", "maximum rows (1-200)", "50")
    .option("--json", "emit the shared machine-readable activity projection")
    .action((opts: {
      agent: string;
      status?: string;
      query?: string;
      actionClass?: string;
      riskTier?: string;
      effectiveMode?: string;
      createdAfter?: string;
      createdBefore?: string;
      order?: string;
      limit?: string;
      json?: boolean;
    }) => {
      const result = searchApprovalActivity({
        workspace: process.cwd(),
        agentId: opts.agent,
        filters: parseApprovalActivityQuery({
          query: opts.query,
          status: opts.status,
          actionClass: opts.actionClass,
          riskTier: opts.riskTier,
          effectiveMode: opts.effectiveMode,
          createdAfter: opts.createdAfter,
          createdBefore: opts.createdBefore,
          order: opts.order,
          limit: opts.limit
        })
      });
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
        if (!result.integrity.valid) {
          process.exitCode = 2;
        }
        return;
      }
      if (!result.integrity.valid) {
        console.error(`Approval activity unavailable: ${result.integrity.reasonCodes.join(", ")}`);
        process.exitCode = 2;
        return;
      }
      if (result.requests.length === 0) {
        console.log("No approvals found.");
        return;
      }
      for (const summary of result.requests) {
        console.log(
          `${summary.approvalRequestId} | ${summary.status} | ${summary.actionClass} | risk=${summary.riskTier} | quorum=${summary.quorum.received}/${summary.quorum.required}`
        );
      }
      if (result.truncated) {
        console.log(`Showing ${result.returned} of ${result.totalMatched} matching approvals.`);
      }
    });

  approvals
    .command("show")
    .requiredOption("--agent <agentId>", "agent ID")
    .argument("<approvalId>")
    .action(async (approvalId: string, opts: { agent: string }) => {
      const approval = getApprovalInboxItem({
        workspace: process.cwd(),
        agentId: opts.agent,
        approvalRequestId: approvalId
      });
      const signatures = approvalSignatureLines(process.cwd(), approval.decisions); // HP-40: empty unless a decision was signed
      console.log(JSON.stringify(signatures.length > 0 ? { ...approval, signatures } : approval, null, 2));
      for (const line of signatures) console.error(line);
      // HP-37: an evolve landing leads the reviewer to the persona (on stderr, so stdout stays one JSON document).
      const { evolveLanding } = await import("../cli-update-policy-commands.js");
      for (const line of (await evolveLanding(process.cwd(), opts.agent, approvalId))?.lines ?? []) console.error(escapeTerminalControls(line));
    });

  approvals
    .command("approve")
    .requiredOption("--agent <agentId>", "agent ID")
    .requiredOption("--mode <simulate|execute>", "approved mode")
    .requiredOption("--reason <text>", "decision reason")
    .requiredOption("--username <username>", "reviewer username")
    .requiredOption("--roles <roles>", "reviewer roles (comma-separated)")
    .option("--user-id <userId>", "stable reviewer user ID; defaults to username")
    .option("--session-token-file <path>", "existing private tracked-session token; verifies all reviewer fields")
    .option("--expect-request-digest <sha256>", "bind this decision to the exact request reviewed in a native prompt")
    .option("--sign <meaning>", "electronically sign this decision; asks for your password on this terminal")
    .argument("<approvalId>")
    .action(async (approvalId: string, opts: ApprovalReviewerOptions & { mode: string }) => {
      const reviewer = reviewerFor(process.cwd(), approvalId, opts);
      const out = decideApprovalForIntent({
        workspace: process.cwd(),
        agentId: opts.agent,
        approvalId,
        decision: "APPROVED",
        mode: parseApprovalMode(opts.mode),
        reason: opts.reason,
        username: reviewer.username,
        userId: reviewer.userId,
        userRoles: reviewer.roles,
        reviewerAuthentication: reviewer.authentication,
        ...await approvalEsignFields({ workspace: process.cwd(), agentId: opts.agent, approvalId, sign: opts.sign, sessionTokenFile: opts.sessionTokenFile,
          decision: parseApprovalMode(opts.mode) === "EXECUTE" ? "APPROVE_EXECUTE" : "APPROVE_SIMULATE", reason: opts.reason, reviewer }),
        ...(reviewer.boundDigest === undefined ? {} : { expectedRequestDigestSha256: reviewer.boundDigest })
      });
      const delivery = await deliverApprovalLifecycle({
        workspace: process.cwd(),
        agentId: opts.agent,
        approvalRequestId: approvalId,
        trigger: "DECISION_RECORDED"
      });
      console.log(chalk.green(`Approval decided: ${out.approval.approvalId}`));
      console.log(`Lifecycle delivery: ${delivery.status}${delivery.eventName ? ` (${delivery.eventName})` : ""}`);
    });

  approvals
    .command("deny")
    .requiredOption("--agent <agentId>", "agent ID")
    .requiredOption("--reason <text>", "decision reason")
    .requiredOption("--username <username>", "reviewer username")
    .requiredOption("--roles <roles>", "reviewer roles (comma-separated)")
    .option("--user-id <userId>", "stable reviewer user ID; defaults to username")
    .option("--session-token-file <path>", "existing private tracked-session token; verifies all reviewer fields")
    .option("--expect-request-digest <sha256>", "bind this decision to the exact request reviewed in a native prompt")
    .option("--sign <meaning>", "electronically sign this decision; asks for your password on this terminal")
    .argument("<approvalId>")
    .action(async (approvalId: string, opts: ApprovalReviewerOptions) => {
      const reviewer = reviewerFor(process.cwd(), approvalId, opts);
      const out = decideApprovalForIntent({
        workspace: process.cwd(),
        agentId: opts.agent,
        approvalId,
        decision: "DENIED",
        mode: "SIMULATE",
        reason: opts.reason,
        username: reviewer.username,
        userId: reviewer.userId,
        userRoles: reviewer.roles,
        reviewerAuthentication: reviewer.authentication,
        ...await approvalEsignFields({ workspace: process.cwd(), agentId: opts.agent, approvalId, sign: opts.sign, sessionTokenFile: opts.sessionTokenFile,
          decision: "DENY", reason: opts.reason, reviewer }),
        ...(reviewer.boundDigest === undefined ? {} : { expectedRequestDigestSha256: reviewer.boundDigest })
      });
      const delivery = await deliverApprovalLifecycle({
        workspace: process.cwd(),
        agentId: opts.agent,
        approvalRequestId: approvalId,
        trigger: "DECISION_RECORDED"
      });
      console.log(chalk.green(`Approval denied: ${out.approval.approvalId}`));
      console.log(`Lifecycle delivery: ${delivery.status}${delivery.eventName ? ` (${delivery.eventName})` : ""}`);
    });
}
