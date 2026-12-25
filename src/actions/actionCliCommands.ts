import type { Command } from "commander";
import { requestManualResolution, resolveManually } from "./reconcile.js";
import { readStatedSessionActor } from "../setup/nativeApprovalIdentity.js";

/** One word of a printed line that a person pastes into a terminal, so nothing in it runs there. */
const pasted = (text: string): string => /^[\w./@:+-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`;

interface ResolveOptions {
  effect: string;
  operator?: string;
  sessionTokenFile?: string;
  note: string;
  externalRef?: string;
  approval?: string;
  json?: boolean;
}

/**
 * `amc action resolve` (P1-04): an operator settles an `outcome_unknown` action, or one with incomplete evidence, that
 * blocks an agent. Without `--approval` it files the approval request (dual control); with it, it records the
 * resolution. The statement is self-reported: AMC did not observe the effect. The operator is the signed-in user of
 * `--session-token-file`, keyed by username, the identity every approval path records, so the separation rule refuses that user's approval.
 */
export function registerActionCliCommands(program: Command): void {
  const action = program.command("action").description("Journaled consequential actions");
  action
    .command("resolve")
    .description("Settle a blocking outcome_unknown action by an operator's statement under dual control (self-reported, not observed)")
    .argument("<executionId>", "the execution named by blocked_by_unreconciled")
    .requiredOption("--effect <effect>", "applied|not_applied, as the operator found it in the system of record")
    .option("--session-token-file <file>", "the operator's session from amc approvals login")
    .option("--operator <id>", "optional; must name the signed-in user (id or username)")
    .requiredOption("--note <text>", "what the operator checked")
    .option("--external-ref <ref>", "the system of record's reference for the effect")
    .option("--approval <approvalRequestId>", "the granted approval request; omit it to file one")
    .option("--json", "emit JSON")
    .action((executionId: string, opts: ResolveOptions) => {
      if (opts.effect !== "applied" && opts.effect !== "not_applied") throw new Error("--effect must be applied or not_applied");
      const actor = readStatedSessionActor(process.cwd(), { command: "action resolve", sessionTokenFile: opts.sessionTokenFile,
        flag: "--operator", typed: opts.operator }), operator = actor.username;
      const input = { workspace: process.cwd(), effect: opts.effect, externalRef: opts.externalRef ?? null, operatorId: operator, note: opts.note } as const;
      if (opts.approval === undefined) {
        const filed = requestManualResolution(executionId, input);
        if (opts.json) return console.log(JSON.stringify({ status: "approval_requested", executionId, ...filed }, null, 2));
        const restate = `--effect ${opts.effect} --session-token-file ${JSON.stringify(opts.sessionTokenFile)} --note ${pasted(opts.note)}`
          + (opts.externalRef === undefined ? "" : ` --external-ref ${pasted(opts.externalRef)}`);
        console.log(`Resolution requested: ${filed.approvalRequestId} (${filed.actionClass}, ${filed.requiredApprovals} approval(s)). Nothing is settled yet.`);
        const approve = `amc approvals approve ${filed.approvalRequestId} --agent ${filed.agentId} --mode execute`, bound = `--expect-request-digest ${filed.requestDigest}`;
        console.log(filed.requiredApprovals <= 1 && !filed.requireDistinctUsers
          ? `One yes is enough, and it may be yours: ${approve} --reason ${pasted(opts.note)} --user-id ${pasted(actor.userId)} --username ${pasted(operator)} --roles ${actor.roles.join(",")} --session-token-file ${JSON.stringify(opts.sessionTokenFile)} ${bound}`
          : `Someone other than ${operator} approves it: ${approve} --reason <why> --user-id <id> --username <name> --roles <roles> --session-token-file <file> ${bound} (signed in with amc approvals login)`);
        console.log(`Then record it: amc action resolve ${executionId} ${restate} --approval ${filed.approvalRequestId}`);
        return;
      }
      const receipt = resolveManually(executionId, { ...input, approvalRequestId: opts.approval });
      if (opts.json) return console.log(JSON.stringify({ status: "resolved", claimKind: "self_reported", receipt }, null, 2));
      console.log(`Resolved ${executionId}: ${receipt.state}/${receipt.effect ?? "no effect"} at seq ${receipt.seq}.`);
      console.log(`Claim kind: self_reported (stated by ${operator}, approved through ${opts.approval}); AMC did not observe the effect.`);
    });
}
