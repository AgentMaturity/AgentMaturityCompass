import { FULL_REPORT_EXPORT } from "../audit/disclosureTools.js";
import chalk from "chalk";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import type { Command } from "commander";
import { deliverApprovalLifecycle } from "./approvalDelivery.js";
import { approvalRequestBindingDigest } from "./approvalChainStore.js";
import { decideApprovalForIntent } from "./approvalEngine.js";
import { approvalOutcome, approvalOutcomeFields } from "./approvalOutcome.js";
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

/** The reviewer options `approvals approve` and `approvals deny` share; `--mode` (approve only) keeps its place after `--agent`. */
function reviewerOptions(command: Command, withMode: boolean): Command {
  command.requiredOption("--agent <agentId>", "agent ID");
  if (withMode) command.requiredOption("--mode <simulate|execute>", "approved mode");
  return command
    .requiredOption("--reason <text>", "decision reason")
    .requiredOption("--username <username>", "reviewer username")
    .requiredOption("--roles <roles>", "reviewer roles (comma-separated)")
    .option("--user-id <userId>", "stable reviewer user ID; defaults to username")
    .option("--session-token-file <path>", "existing private tracked-session token; verifies all reviewer fields")
    .option("--expect-request-digest <sha256>", "bind this decision to the exact request reviewed in a native prompt")
    .option("--sign <meaning>", "electronically sign this decision; asks for your password on this terminal");
}

/** Record one reviewer decision and deliver its lifecycle event. `rawMode` null is a denial (recorded as SIMULATE). */
async function recordReviewerDecision(approvalId: string, opts: ApprovalReviewerOptions, rawMode: string | null) {
  const reviewer = reviewerFor(process.cwd(), approvalId, opts);
  const mode = rawMode === null ? "SIMULATE" : parseApprovalMode(rawMode);
  const out = decideApprovalForIntent({
    workspace: process.cwd(),
    agentId: opts.agent,
    approvalId,
    decision: rawMode === null ? "DENIED" : "APPROVED",
    mode,
    reason: opts.reason,
    username: reviewer.username,
    userId: reviewer.userId,
    userRoles: reviewer.roles,
    reviewerAuthentication: reviewer.authentication,
    ...await approvalEsignFields({ workspace: process.cwd(), agentId: opts.agent, approvalId, sign: opts.sign, sessionTokenFile: opts.sessionTokenFile,
      decision: rawMode === null ? "DENY" : mode === "EXECUTE" ? "APPROVE_EXECUTE" : "APPROVE_SIMULATE", reason: opts.reason, reviewer }),
    ...(reviewer.boundDigest === undefined ? {} : { expectedRequestDigestSha256: reviewer.boundDigest })
  });
  const delivery = await deliverApprovalLifecycle({
    workspace: process.cwd(),
    agentId: opts.agent,
    approvalRequestId: approvalId,
    trigger: "DECISION_RECORDED"
  });
  return { out, lines: [approvalOutcomeFields(process.cwd(), opts.agent, approvalId).sentence ?? [],
    `Notification: ${delivery.status}${delivery.eventName ? ` (${delivery.eventName})` : ""}`].flat() };
}

/** The title and the plain words of each waiting step by its id, or null when none waits. A step that AMC cannot show is named by its kind. */
async function waitingWords(workspace: string, agentId: string, rows: readonly { status: string; approvalRequestId: string }[]) {
  const waiting = rows.filter(({ status }) => status === "PENDING");
  if (waiting.length === 0) return null;
  const { askedWords } = await import("../acp/acpAsk.js");
  return Object.fromEntries(waiting.flatMap(({ approvalRequestId }) => {
    // The words are an extra: a question that ended or cannot be read since the list was made has none, and the list stays.
    try { return [[approvalRequestId, askedWords(workspace, getApprovalInboxItem({ workspace, agentId, approvalRequestId }).request, "PENDING")]]; }
    catch { return []; }
  }));
}

export function registerApprovalCliCommands(program: Command): void {
  const approvals = program.command("approvals").description("Answer what an agent asks, one question after the other.")
    .option("--watch", "stay open and show the next question when it comes").allowExcessArguments()
    .action(async (opts: { watch?: boolean }, command: Command) => {
      if (command.args.length > 0) command.error(`error: unknown command '${escapeTerminalControls(command.args[0]!)}'. See: amc approvals --help`);
      await (await import("./answerCommand.js")).answerHere(process.cwd(), opts.watch === true);
    });

  // The ASKING side of the same group. Registered here rather than from cli.ts
  // because src/cli.ts sits at its line-ratchet baseline, and because a question
  // and its answer belong under one command group.
  registerApprovalAskCommand(approvals);
  registerNativeApprovalLoginCommands(approvals);
  registerEsignCommands(program); // HP-40: `amc esign`, a sibling group registered here so src/cli.ts gains no line

  const allowed = approvals.command("allowed").description("See what runs without a question in this folder, and end it.")
    .action(async () => { await (await import("./allowedCommand.js")).showAllowed(process.cwd()); });
  allowed.command("end").description("Ask again before one line of that list.").argument("<number>", "the number in front of the line")
    .action(async (number: string) => { await (await import("./allowedCommand.js")).showAllowed(process.cwd(), number); });

  approvals
    .command("list").description("See requests for one agent.")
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
    .action(async (opts: {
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
        // For editors that draw their own list: what each waiting step does. The rows stay the projection that Studio reads.
        const words = await waitingWords(process.cwd(), opts.agent, result.requests);
        console.log(JSON.stringify(words === null ? result : { ...result, words }, null, 2));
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
        process.stdout.write("No requests match.\nNext: amc status\n");
        return;
      }
      for (const summary of result.requests) {
        const state = summary.status === "PENDING" ? "Waiting for a decision" : summary.status.toLowerCase().replaceAll("_", " ");
        process.stdout.write(escapeTerminalControls(`${state}  ${summary.approvalRequestId}\n  ${summary.actionClass}  Risk: ${summary.riskTier}  Approvals: ${summary.quorum.received} of ${summary.quorum.required}\n`));
      }
      if (result.truncated) {
        console.log(`Showing ${result.returned} of ${result.totalMatched} matching approvals.`);
      }
      const first = result.requests[0]!;
      if ([first.approvalRequestId, opts.agent].every(value => /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(value)))
        process.stdout.write(`Read the request: amc approvals show ${first.approvalRequestId} --agent ${opts.agent}\n`);
      else process.stdout.write("Next: amc approvals show --help\n");
    });

  approvals
    .command("show").description("Read a request before deciding.")
    .requiredOption("--agent <agentId>", "agent ID")
    .option("--session-token-file <file>", "private reviewer session to see the report scope and destination")
    .argument("<approvalId>")
    .action(async (approvalId: string, opts: { agent: string; sessionTokenFile?: string }) => {
      const approval = getApprovalInboxItem({
        workspace: process.cwd(),
        agentId: opts.agent,
        approvalRequestId: approvalId
      });
      const signatures = approvalSignatureLines(process.cwd(), approval.decisions); // HP-40: empty unless a decision was signed
      const actor = approval.request.toolName === FULL_REPORT_EXPORT && opts.sessionTokenFile
        ? readNativeApprovalActor(process.cwd(), opts.sessionTokenFile) : undefined;
      const call = actor ? (await import("../evidence/sessionAudit.js")).approvalCallField(
        process.cwd(), approval.request, approval.status, { ...actor, isAdmin: false }).call : undefined;
      console.log(JSON.stringify({ ...approval, call, ...approvalOutcome(process.cwd(), approval), ...(signatures.length > 0 ? { signatures } : {}) }, null, 2));
      if (process.stdout.isTTY) process.stderr.write("To say yes: amc approvals approve --help\nTo say no: amc approvals deny --help\n");
      for (const line of signatures) console.error(line);
      // HP-37: an evolve landing leads the reviewer to the persona (on stderr, so stdout stays one JSON document).
      const { evolveLanding } = await import("../cli-update-policy-commands.js");
      for (const line of (await evolveLanding(process.cwd(), opts.agent, approvalId))?.lines ?? []) console.error(escapeTerminalControls(line));
    });

  reviewerOptions(approvals.command("approve").description("Say yes and record your reason."), true)
    .argument("<approvalId>")
    .action(async (approvalId: string, opts: ApprovalReviewerOptions & { mode: string }) => {
      const { out, lines } = await recordReviewerDecision(approvalId, opts, opts.mode);
      process.stdout.write(`AMC recorded your yes: ${out.approval.approvalId}\n${lines.join("\n")}\nNext: amc verify\n`);
    });

  reviewerOptions(approvals.command("deny").description("Say no and record your reason."), false)
    .argument("<approvalId>")
    .action(async (approvalId: string, opts: ApprovalReviewerOptions) => {
      const { out, lines } = await recordReviewerDecision(approvalId, opts, null);
      process.stdout.write(`AMC recorded your no: ${out.approval.approvalId}\n${lines.join("\n")}\nNext: amc verify\n`);
    });
}
