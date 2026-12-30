import type { InboxSteeringMeta } from "./session/loopEventMeta.js";
/**
 * CLI surface for the turn-sealed session spine (P2.2): verify a workspace's
 * per-session lifecycle, inspect a single session's projected conversation and
 * event spine, and recover a crashed session by appending synthetic closers.
 *
 * Native sessions are operator-visible. Compaction extends the existing signed
 * spine and never delegates execution or storage to another harness.
 */
import type { Command } from "commander";
import { registerSessionNoteDraftCommand } from "./cli-session-note-draft-command.js";
import { hostname } from "node:os";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import chalk from "chalk";
import { toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls, oneLineText } from "./utils/terminalEscape.js";
import { artifactClaim, printClaimResult, withClaimFields } from "./cli/claimOutput.js";
import { registerSessionCompactionCommands } from "./cli-session-compaction-commands.js";
import { registerSessionContinuityCommands } from "./cli-session-continuity-commands.js";
import { registerSessionSpillReadCommand } from "./cli-session-spill-read-command.js";
import { registerSessionExportCommands } from "./cli-session-export-commands.js";
import { registerSessionCheckCommand } from "./cli-session-check-command.js";
import { openVaultForChats, registerSessionListCommands } from "./cli-session-list-commands.js";
import { registerSessionRewindCommand } from "./cli-session-rewind-command.js";
import { registerSessionSearchCommand } from "./cli-subject-rights-commands.js"; import { registerSessionHeadCommand } from "./cli-session-head-command.js";
import type { ReplayRequestOptions } from "./cli-session-replay-run.js";
import { finishVerify, ledgerExitCode, sealCheckVerdict, sealVerificationNotes, trustFromFlags, withTrustFlags, type TrustFlags } from "./cli-trust-flags.js";
import type { SessionStoreBackendId } from "./persistence/sessionEventStore.js";
import { admitKey, buildVerifierReport, withPins } from "./trust/index.js";
import { fileSha256 } from "./trust/signatureCheck.js";
import { interactiveOperator, unlockBeforeQuestions } from "./vault/operatorContext.js";
import { QUARANTINE_ROLLBACK_UNCHECKED, type SessionOrphanFinding } from "./session/sessionOrphanDisposition.js";

interface VerifySessionOptions extends TrustFlags {
  orphans?: boolean;
  quarantine?: string;
  unquarantine?: string;
  sessionTokenFile?: string;
}

type OrphanReason = SessionOrphanFinding["reasonCode"];

const ORPHAN_ACKNOWLEDGEMENTS: Record<OrphanReason, string> = {
  "empty-start": "The start record has no signed events. AMC cannot tell whether any events were signed.",
  "legacy-empty-seal": "AMC cannot tell an always-empty session from one whose rows were deleted before this version.",
  "missing-lifecycle": "AMC cannot tell whether a missing lifecycle record was lost, removed, or already damaged before removal.",
  "missing-open": "The signed history starts with a different event. AMC cannot tell why the signed session opening is missing.",
  "missing-seal": "The signed close is present. AMC cannot tell whether the closing seal was never saved, was lost, or was removed."
};

function orphanAcknowledgment(reason: OrphanReason, backend: SessionStoreBackendId): string {
  if (reason === "empty-start" && backend === "jsonl") {
    return "AMC cannot tell a start with no signed events from an unsealed JSONL session whose signed events were deleted. "
      + "The rollbackChecked field covers only the quarantine journal.";
  }
  return ORPHAN_ACKNOWLEDGEMENTS[reason];
}

async function runOrphanCommand(workspace: string, opts: VerifySessionOptions): Promise<void> {
  try {
    const actions = [opts.orphans, opts.quarantine, opts.unquarantine].filter(value => value !== undefined);
    if (actions.length !== 1) throw new Error("Choose one of --orphans, --quarantine, or --unquarantine.");
    const { readSessionOrphans, publishSessionQuarantine } = await import("./session/sessionOrphanRepair.js");
    const trustOptions = {
      trust: trustFromFlags(opts, ["ledger-row"]),
      ...(opts.expectMonitor === undefined ? {} : { expectedMonitorFingerprint: opts.expectMonitor })
    };
    if (opts.orphans) {
      const result = readSessionOrphans(workspace, trustOptions);
      const acknowledgment = [...new Set(result.findings.map(finding => orphanAcknowledgment(finding.reasonCode, result.backend)))].join(" ");
      const claim = artifactClaim("ledger:sessions", { recordCount: result.findings.length });
      if (opts.json) {
        const data = { ...result, ...(acknowledgment ? { acknowledgment } : {}) };
        console.log(escapeTerminalControls(JSON.stringify(withClaimFields(data, claim), null, 2)));
      } else {
        console.log(result.findings.length === 0 ? "No orphan sessions found." : "Sessions with incomplete records");
        printClaimResult(claim, {});
        for (const finding of result.findings) {
          const status = finding.disposition === "quarantined" ? "quarantined" : "failed its checks";
          console.log(`  ${oneLineText(finding.sessionId)} · ${status} · ${oneLineText(finding.reason, 1024)}`);
        }
        for (const warning of result.warnings) console.log(`  Warning: ${oneLineText(warning, 1024)}`);
        if (!result.rollbackChecked && result.findings.some(finding => finding.disposition === "quarantined")) console.log(QUARANTINE_ROLLBACK_UNCHECKED);
        if (acknowledgment) console.log(acknowledgment);
      }
      return;
    }
    const action = opts.quarantine !== undefined ? "quarantine" : "unquarantine";
    const sessionId = (opts.quarantine ?? opts.unquarantine)!;
    const { promptPassphrase } = await import("./vault/vaultCli.js");
    const receipt = await publishSessionQuarantine(workspace, sessionId, action, trustOptions,
      opts.sessionTokenFile === undefined ? { ask: promptPassphrase } : { sessionTokenFile: opts.sessionTokenFile });
    const acknowledgment = action === "quarantine" ? orphanAcknowledgment(receipt.reasonCode, receipt.backend) : undefined;
    const claim = artifactClaim("ledger:sessions", { recordCount: 1 });
    if (opts.json) {
      const data = { ok: true, sessionId, action, acknowledgment };
      console.log(escapeTerminalControls(JSON.stringify(withClaimFields(data, claim), null, 2)));
    } else {
      console.log(acknowledgment !== undefined
        ? `Session ${oneLineText(sessionId)} is quarantined. Its verification still fails. ${acknowledgment}`
        : `Quarantine lifted for session ${oneLineText(sessionId)}. Workspace verification will report any remaining failure.`);
      printClaimResult(claim, {});
    }
  } catch (error) {
    console.error(chalk.red(`Session repair refused: ${oneLineText(toErrorMessage(error), 1024)}`));
    process.exitCode = 1;
  }
}

function describeSteering({ surface, principalRef, targetTurn, disposition }: InboxSteeringMeta): string {
  const label = `Steering from ${surface} (${principalRef})${targetTurn === null ? "" : `, turn ${targetTurn}`}.`;
  if (!disposition) return `${label} Queued.`;
  if (disposition.status === "consumed") return `${label} Included in request ${disposition.requestEventId} in turn ${disposition.turn}. `
    + (disposition.repeatGuardReset === true ? "Repeat-tool counters reset." : "Repeat-tool counter reset was not established after recovery.");
  if (disposition.status === "carried") return `${label} Carried to turn ${disposition.turn}.`;
  const status = disposition.status === "not-consumed" ? "Not consumed" : disposition.status === "refused" ? "Refused" : "Dropped";
  return `${label} ${status} (${oneLineText(disposition.reason, 512)}).`;
}

/** They read the words of a chat, which the keys of the folder lock. What a commit, a check or a rewind signs comes after the person's own yes. */
const READS_WORDS: ReadonlySet<string> = new Set(["changes", "checks", "commit", "rewind", "replay-request", "spill-read"]);
/** They sign without another question, so a person says yes to the keys first. `compact --list` only reads. The rest of the group opens the keys by itself or does without. */
const SIGNS: ReadonlySet<string> = new Set(["recover", "compact", "note-draft", "anchor"]);

export function registerSessionCommands(program: Command): void {
  const session = program
    .command("session")
    .description("Native signed sessions: inspect, compact, verify, replay and recover; open, name and sort your chats (list them with amc sessions list)")
    .hook("preAction", async (_session, command) => {
      const name = command.name(), { decryptContent, json, list, workspace = process.cwd() } = command.opts<{ decryptContent?: boolean; json?: boolean; list?: boolean; workspace?: string }>();
      if (READS_WORDS.has(name) || decryptContent || (name === "compact" && list)) await openVaultForChats(workspace, !json && process.stdout.isTTY === true);
      else if (SIGNS.has(name) && interactiveOperator({ workspace }).ok) await unlockBeforeQuestions(workspace, `session ${name}`, "Nothing changed.");
    });

  registerSessionCompactionCommands(session);
  registerSessionNoteDraftCommand(session); // HL-22
  registerSessionContinuityCommands(session);
  registerSessionSpillReadCommand(session);
  registerSessionExportCommands(session);
  registerSessionRewindCommand(session);
  registerSessionSearchCommand(session); registerSessionHeadCommand(session);
  registerSessionListCommands(session); registerSessionCheckCommand(session);

  withTrustFlags(session
    .command("verify")
    .description("Verify the ledger and report open, released, interrupted, closed, and quarantined sessions")
    .option("--orphans", "List sessions whose recorded events or lifecycle are incomplete")
    .option("--quarantine <id>", "Sign an acknowledgment of one session's missing records (interactive terminal, vault passphrase typed)")
    .option("--unquarantine <id>", "Lift one session's quarantine with a second signed record")
    .option("--session-token-file <file>", "with --quarantine or --unquarantine: owner sign-in from amc approvals login, instead of typing the vault passphrase")
    .option("--json", "Output as JSON"), { expectMonitor: true, ledgerOnly: true, quarantine: true, sealCheck: true, headAnchor: true })
    .action(async (opts: VerifySessionOptions) => {
      if (opts.orphans || opts.quarantine !== undefined || opts.unquarantine !== undefined) return runOrphanCommand(process.cwd(), opts);
      const { verifyLedgerIntegrity } = await import("./ledger/ledger.js");
      const { renderLedgerVerdict } = await import("./cli-evidence-store-commands.js");
      const trust = trustFromFlags(opts, ["ledger-row"]);
      await openVaultForChats(process.cwd(), !opts.json && process.stdout.isTTY === true);
      // B1: payloads a locked vault keeps closed are NOT EVALUATED (renderLedgerVerdict, exit 1), never tampering.
      const checked = await verifyLedgerIntegrity(process.cwd(), {
        trust, blobKeyOptional: true, sessionQuarantine: true, headAnchor: true, ...(opts.expectMonitor ? { expectedMonitorFingerprint: opts.expectMonitor } : {})
      });
      await (await import("./incidents/checkIncidents.js")).noteVerification(process.cwd(), checked, opts);
      const result = { ...checked, ...sealCheckVerdict(checked, opts) };
      // An intact ledger proves its rows are unchanged, not that what they record is true: self-reported.
      const { open: openIds, released: releasedIds, interrupted: interruptedIds, closed: closedIds } = result.sessions;
      const claim = artifactClaim("ledger:sessions", { recordCount: openIds.length + releasedIds.length + interruptedIds.length + closedIds.length });
      // exitCode, not exit(): the claim-label hook runs after the action (src/cli/claimLabelHooks.ts).
      if (opts.json) {
        console.log(escapeTerminalControls(JSON.stringify(withClaimFields({ ...result,
          ...(interruptedIds.length ? { interruptedShellProcessState: "unknown" } : {})
        }, claim), null, 2)));
        process.exitCode = ledgerExitCode(result, trust, opts);
        return;
      }
      console.log(renderLedgerVerdict({ ...result, sealDowngradeChecked: undefined, headAnchor: undefined, checkpointNotes: undefined }, trust.allowUnanchored));
      // Say why, as amc verify does: a bare FAILED left the cause untraced (HP-51).
      const displayedErrors = result.errors.slice(0, 10);
      if (result.errors.length > 0) {
        for (const error of displayedErrors) console.log(`- ${oneLineText(error, 1024)}`);
        if (result.errors.length > 10) console.log(chalk.gray(`  ... and ${result.errors.length - 10} more`));
      }
      for (const note of sealVerificationNotes(result)) console.log(note);
      printClaimResult(claim, {});
      const { open, released, interrupted, closed } = result.sessions;
      const quarantined = result.sessions.orphans?.filter(finding => finding.disposition === "quarantined") ?? [];
      console.log("");
      console.log(chalk.bold("Agent sessions"));
      console.log(`  ${chalk.green("closed")}      ${closed.length}`);
      console.log(`  ${chalk.cyan("open")}        ${open.length}`);
      console.log(`  ${chalk.cyan("released")}    ${released.length} (handed off; resumable)`);
      console.log(`  ${chalk.yellow("interrupted")} ${interrupted.length}`);
      for (const id of interrupted) {
        // Surfaced, never laundered: an interrupted session is reported distinctly
        // so an operator can decide whether to `session recover` it.
        console.log(chalk.yellow(`    interrupted: ${oneLineText(id)}`));
      }
      if (interrupted.length) console.log("  Close an interrupted session with: amc session recover <id> --close");
      if (quarantined.length) console.log(`  ${chalk.yellow("quarantined")} ${quarantined.length} (each still fails its own verification)`);
      for (const finding of quarantined) {
        console.log(chalk.yellow(`    quarantined: ${oneLineText(finding.sessionId)} · ${oneLineText(finding.reason, 1024)}`));
      }
      for (const warning of result.sessions.orphanWarnings ?? []) console.log(chalk.yellow(`  Warning: ${oneLineText(warning, 1024)}`));
      if (interrupted.length) console.log("Shell process state after an interruption is unknown. Verification checks signed records.");
      process.exitCode = ledgerExitCode(result, trust, opts);
    });

  session
    .command("show")
    .description("Show a session's projected conversation and its event spine")
    .argument("<id>", "the number of the chat, or its first letters as in amc session list")
    .option("--json", "Output as JSON")
    .option("--spine", "Also list every recorded event (the event spine)")
    .option("--limit <rows>", "Read one verified committed page of 1-256 rows (requires --json)")
    .option("--cursor <cursor>", "Continue a verified committed page or reconnect position (requires --json)")
    .action(async (typed: string, opts: { json?: boolean; spine?: boolean; limit?: string; cursor?: string }) => {
      const id = (await import("./cli-session-list-commands.js")).recordNamed(process.cwd(), typed);
      const { readNativeSessionEvents } = await import("./session/readNativeSessionEvents.js");
      const { projectNativeRunUsage, renderNativeRunUsage } = await import("./agent/nativeRunUsage.js");
      const { projectNativeRunDiagnostics, renderNativeRunDiagnostics } = await import("./agent/nativeFailureGuidance.js");
      const { projectTurnStops } = await import("./agent/turnGuards.js");
      const { describeCompactionFollowUps } = await import("./agent/compaction/compactionFollowUp.js");
      const { describeTurnCheck, projectTurnChecks } = await import("./agent/turnVerification.js");
      const { describeToolCallReadings } = await import("./tools/toolEvidence.js");
      const { describeHookRuns, projectHookRuns } = await import("./extensions/nativeCommandHookEvidence.js");
      const { describeSkillRows } = await import("./skills/skillEvidence.js");
      const { describeHarnessRows, harnessRowsOf } = await import("./harness/harnessRows.js");
      const { describeLiveTextMismatches } = await import("./session/liveTextCommitRule.js");
      const { INBOX_TARGET_REFUSAL } = await import("./agent/inbox.js");
      const { INBOX_TARGET_REFUSED_AUDIT, STEERING_REFUSED_AUDIT, readLoopInboxMeta, suppressedInboxTargetRefusals } = await import("./session/loopEventMeta.js");
      const { describeNativeMcpEvidence, projectNativeMcpEvidence } = await import("./mcp/nativeMcpAudit.js");
      const { metaOf } = await import("./session/sessionRewind.js");
      const { projectSurface } = await import("./session/surfaceProjection.js");
      const { extractEnvelope } = await import("./session/sessionTypes.js");
      try {
        if (opts.limit !== undefined || opts.cursor !== undefined) {
          if (!opts.json) throw new Error("Paged session inspection requires --json.");
          if (opts.limit !== undefined && (!/^[1-9][0-9]{0,2}$/.test(opts.limit) || Number(opts.limit) > 256)) {
            throw new Error("Choose a page limit from 1 to 256.");
          }
          const { readAcpSessionUpdatePage } = await import("./acp/acpSessionUpdatePage.js");
          const page = readAcpSessionUpdatePage({ workspace: process.cwd(), sessionId: id,
            ...(opts.limit === undefined ? {} : { limit: Number(opts.limit) }),
            ...(opts.cursor === undefined ? {} : { cursor: opts.cursor }) });
          console.log(JSON.stringify(page, null, 2));
          return;
        }
        const events = readNativeSessionEvents(process.cwd(), id);
        if (events.length === 0) {
          console.error(chalk.red(`No events found for session ${id}.`));
          process.exitCode = 1;
          return;
        }
        const { describeUpdatePolicyRows, updatePolicyRowsOf } = await import("./lifecycle/updatePolicyEvidence.js");
        const updateDecisions = updatePolicyRowsOf(events);
        const history = projectSurface(events);
        const mcpEvidence = projectNativeMcpEvidence(events);
        const usage = projectNativeRunUsage(events, id);
        const diagnostics = projectNativeRunDiagnostics(events, id);
        const turnStops = projectTurnStops(events, id);
        const turnChecks = projectTurnChecks(events);
        const spine = events.map((event) => {
          const envelope = extractEnvelope(event.meta_json);
          const meta = event.event_type === "audit" || event.event_type === "session/close" ? metaOf(event) : {};
          const refusal = event.event_type === "audit" && meta.auditType === INBOX_TARGET_REFUSED_AUDIT
            ? (meta.furtherRefusalsNotRecordedIndividually === true ? "Inbox target refusals reached the recording limit. Further refusals not recorded individually." : INBOX_TARGET_REFUSAL)
            : null;
          const suppressed = event.event_type === "session/close" ? suppressedInboxTargetRefusals(meta) : 0;
          const steeringRefusal = meta.auditType === STEERING_REFUSED_AUDIT
            ? { surface: meta.surface, reasonClass: meta.reasonClass, overflow: meta.furtherRefusalsNotRecordedIndividually === true } : null;
          const steeringSuppressed = event.event_type === "session/close" && typeof meta.steeringRefusalsSuppressed === "number"
            && Number.isSafeInteger(meta.steeringRefusalsSuppressed) ? meta.steeringRefusalsSuppressed : 0;
          const steering = event.event_type === "loop/inbox" ? readLoopInboxMeta(event.meta_json)?.steering : undefined;
          const shellCleanup = meta.auditType === "NATIVE_SHELL_PROCESS_CLEANUP" ? {
            groupExitProven: meta.groupExitProven === true, stopRequested: meta.stopRequested === true,
            count: typeof meta.count === "number" && Number.isSafeInteger(meta.count) && meta.count > 0 ? meta.count : null,
            phase: meta.phase === "turn" || meta.phase === "session-close" ? meta.phase : "call",
            outsideGroupUndetected: meta.boundary !== "linux-pid-namespace"
          } : null;
          return {
            seq: envelope?.seq ?? null,
            turn: envelope?.turn ?? null,
            step: envelope?.step ?? null,
            eventType: event.event_type,
            eventId: event.id,
            ...(steering === undefined ? {} : { steering }),
            ...(steeringRefusal === null ? {} : { steeringRefusal }),
            ...(steeringSuppressed <= 0 ? {} : { steeringRefusalsSuppressed: steeringSuppressed }),
            ...(refusal === null ? {} : { refusal }),
            ...(suppressed === 0 ? {} : { inboxTargetRefusalsSuppressed: suppressed }),
            ...(shellCleanup === null ? {} : { shellCleanup }),
            surface: envelope?.surface.op ?? "n/a"
          };
        });
        const { sessionContextAccounting, renderSessionContextAccounting } = await import("./session/sessionContextAccounting.js");
        const context = sessionContextAccounting(events);
        const { readSessionReplayReceipt, renderSessionReplayReceipt } = await import("./session/sessionReplayReceipt.js");
        const replay = readSessionReplayReceipt(events);
        const liveTextMismatches = describeLiveTextMismatches(events);
        const { sessionRunFacts } = await import("./attest/runFacts.js");
        const runFacts = sessionRunFacts(process.cwd(), events);
        if (opts.json) {
          const { sessionTokenCounts } = await import("./session/sessionTokenCounts.js");
          const { describeRouteFailovers } = await import("./session/routeFailoverRule.js");
          const { describeUntrustedContent } = await import("./prompt/context/untrustedContentEvidence.js");
          const { describeRuleTargetRows } = await import("./rules/ruleTargetLog.js");
          const json = JSON.stringify({ sessionId: id, runFacts, spine, history, usage, tokenCounts: sessionTokenCounts(events), context, diagnostics, turnStops, turnChecks,
            routeFailovers: describeRouteFailovers(events), untrustedContent: describeUntrustedContent(process.cwd(), events, id), ruleTargetMatches: describeRuleTargetRows(process.cwd(), events, id).json,
            ...(mcpEvidence.length === 0 ? {} : { mcpEvidence }), ...(liveTextMismatches.length === 0 ? {} : { liveTextMismatches }), toolCallReadings: describeToolCallReadings(events), hookRuns: projectHookRuns(events), skills: describeSkillRows(events),
            ...(updateDecisions.length === 0 ? {} : { updateDecisions: updateDecisions.map(row => ({ ...row, verification: "not-checked" })) }),
            harness: harnessRowsOf(events).map(({ eventId, harnessDigest, workspaceDigest, problem }) => ({ eventId, harnessDigest, workspaceDigest, problem })),
            ...(replay.receipt === null ? {} : { replay: replay.receipt, replayVerifiedHere: false }), ...(replay.problem === null ? {} : { replayProblem: replay.problem }) }, null, 2);
          console.log(updateDecisions.length || spine.some(row => row.steering || row.steeringRefusal) ? escapeTerminalControls(json) : json);
          return;
        }
        const { LOCKED_CHAT } = await import("./session/chatRows.js"), { vaultExists, vaultStatus } = await import("./vault/vault.js");
        await openVaultForChats(process.cwd()); // Only a person at a terminal is asked, or has a passphrase that this computer remembers.
        const locked = vaultExists(process.cwd()) && !vaultStatus(process.cwd()).unlocked;
        console.log(chalk.bold(`Session ${id}`) + chalk.gray(` · ${events.length} events`));
        const routes = runFacts.models.map(m => `${m.providerId}/${m.model}`).join(", ");
        const who = runFacts.trigger;
        const delegate = runFacts.delegateSha256 ? ` · Delegate ${runFacts.delegateSha256}` : "";
        const source = who ? `${who.kind} ${who.provider} ${who.subjectSha256}` : "not recorded here";
        console.log(escapeTerminalControls(`Recorded details (unchecked) · Agent ${runFacts.agentId ?? "unknown"}${delegate} · Requested ${routes || "unknown"} · Trigger ${source}`));
        const parentSession = (events[0]?.event_type === "session/open" ? JSON.parse(events[0].meta_json) as { parentSession?: { sessionId?: unknown } } : {}).parentSession?.sessionId;
        if (typeof parentSession === "string") console.log(escapeTerminalControls(`Parent session: ${parentSession}`)); // HL-22
        const { renderSessionTranscript } = await import("./session/sessionTranscript.js");
        const transcript = renderSessionTranscript(process.cwd(), events, process.stdout.columns ?? null);
        console.log(chalk.bold("Transcript (what the model saw)"));
        if (locked && transcript.unreadable > 0) console.log(chalk.yellow(LOCKED_CHAT));
        else {
          for (const line of transcript.lines) console.log(line);
          if (transcript.unreadable > 0) console.log(chalk.yellow(`\n${transcript.unreadable} part(s) could not be shown.`));
        }
        console.log("");
        console.log(renderNativeRunUsage(usage));
        for (const line of renderSessionContextAccounting(context)) console.log(line);
        console.log(renderNativeRunDiagnostics(diagnostics));
        for (const row of spine) {
          if (row.refusal) console.log(row.refusal);
          if (row.steering) console.log(escapeTerminalControls(describeSteering(row.steering)));
          if (row.steeringRefusal) {
            const { surface, reasonClass, overflow } = row.steeringRefusal;
            console.log(overflow ? "Steering refusals reached the recording limit."
              : escapeTerminalControls(`Steering refused on ${String(surface)} (${String(reasonClass)}).`));
          }
          if (row.steeringRefusalsSuppressed) console.log(`Further steering refusals not recorded individually: ${row.steeringRefusalsSuppressed}.`);
          if (row.inboxTargetRefusalsSuppressed) console.log(`Further inbox target refusals not recorded individually: ${row.inboxTargetRefusalsSuppressed}.`);
          if (row.shellCleanup) {
            const { phase, count, stopRequested, groupExitProven, outsideGroupUndetected } = row.shellCleanup;
            console.log(`Shell process cleanup (${phase}). ${count === null ? "Process count unknown." : `Found ${count} remaining process(es).`} ` +
              `${stopRequested ? "Stop requested. " : ""}${groupExitProven ? "Process group exit observed." : "Process group exit unconfirmed."}` +
              (outsideGroupUndetected ? " Processes outside the group could not be detected." : ""));
          }
        }
        for (const stop of turnStops) console.log(chalk.yellow(`Turn ${stop.turn} stopped at a limit: ${escapeTerminalControls(stop.text)}`));
        for (const line of describeCompactionFollowUps(process.cwd(), events)) console.log(escapeTerminalControls(line));
        for (const row of turnChecks) console.log(describeTurnCheck(row)); // HP-04: every turn's recorded check status
        for (const line of liveTextMismatches) console.log(chalk.yellow(line)); // HP-27
        const { describeUntrustedContent } = await import("./prompt/context/untrustedContentEvidence.js");
        for (const line of describeUntrustedContent(process.cwd(), events, id)) console.log(chalk.yellow(escapeTerminalControls(line))); // HP-20
        for (const line of (await import("./rules/ruleTargetLog.js")).describeRuleTargetRows(process.cwd(), events, id).lines) console.log(chalk.yellow(escapeTerminalControls(line))); // HL-04
        const { describeRouteFailovers } = await import("./session/routeFailoverRule.js");
        for (const line of describeRouteFailovers(events)) console.log(escapeTerminalControls(line)); // HP-09
        for (const line of describeToolCallReadings(events)) console.log(escapeTerminalControls(line)); // HP-13, HP-14
        for (const line of describeHookRuns(events)) console.log(escapeTerminalControls(line)); // HP-28
        for (const line of describeNativeMcpEvidence(mcpEvidence)) console.log(escapeTerminalControls(line));
        for (const line of describeSkillRows(events)) console.log(escapeTerminalControls(line)); // HP-29
        if (replay.receipt === null) for (const line of describeHarnessRows(events)) console.log(escapeTerminalControls(line)); // HP-35
        for (const line of describeUpdatePolicyRows(updateDecisions)) console.log(escapeTerminalControls(`${line} (signature not checked)`));
        for (const line of (await import("./lifecycle/canaryPlan.js")).describeCanaryRows(events)) console.log(escapeTerminalControls(`${line} (signature not checked)`)); // HP-42
        const { describeSessionRewinds } = await import("./session/sessionRewindEvidence.js");
        for (const line of describeSessionRewinds(process.cwd(), id, events)) console.log(line); // HP-06
        if (replay.problem !== null) console.log(replay.problem);
        if (replay.receipt !== null) {
          console.log("Replay receipt unverified here; run agent-loop verify.");
          for (const line of renderSessionReplayReceipt(replay.receipt)) console.log(escapeTerminalControls(line));
        }
        console.log("");
        if (!opts.spine) { console.log(chalk.gray(`Event spine: ${spine.length} recorded events; add --spine to list them.`)); return; }
        console.log(chalk.bold("Event spine"));
        for (const row of spine) {
          const label = `seq ${String(row.seq).padStart(3)} · turn ${row.turn ?? "-"} · step ${row.step ?? "-"}`;
          console.log(`  ${chalk.gray(label)}  ${row.eventType}  ${chalk.gray(row.surface)}`);
        }
      } catch (error) {
        console.error(chalk.red(`Session inspection unavailable: ${error instanceof Error ? error.message : "could not read recorded history"}`));
        process.exitCode = 1;
      }
    });

  session
    .command("recover")
    .description("Recover a crashed session by appending synthetic closers under a fenced claim (append-only)")
    .argument("<id>", "session id")
    .option("--force", "Bypass the liveness gate (recover even a session that is not yet stale)")
    .option("--close", "Also append session/close and seal the row (a synthetic, clearly-marked close)")
    .option("--stale-after <ms>", "Staleness window in milliseconds before a session is deemed crashed")
    .option("--json", "Output as JSON")
    .action(async (id: string, opts: { force?: boolean; close?: boolean; staleAfter?: string; json?: boolean }) => {
      const { recoverSession } = await import("./session/sessionRecovery.js");
      const staleAfterMs = opts.staleAfter === undefined ? undefined : Number.parseInt(opts.staleAfter, 10);
      if (staleAfterMs !== undefined && (!Number.isFinite(staleAfterMs) || staleAfterMs < 0)) {
        console.error(chalk.red(`Invalid --stale-after value: ${opts.staleAfter}`));
        process.exit(1);
        return;
      }
      const report = recoverSession({
        workspace: process.cwd(),
        sessionId: id,
        claimant: {
          pid: process.pid,
          hostId: hostname(),
          bootId: process.env.AMC_BOOT_ID ?? randomUUID(),
          startedAt: Math.round(Date.now() - process.uptime() * 1000)
        },
        force: Boolean(opts.force),
        close: Boolean(opts.close),
        ...(staleAfterMs !== undefined ? { staleAfterMs } : {})
      });
      if (opts.json) {
        console.log(JSON.stringify(report, null, 2));
        process.exit(report.verdict === "TAMPERED" ? 1 : 0);
        return;
      }
      const verdictColor =
        report.verdict === "RECOVERED"
          ? chalk.green
          : report.verdict === "TAMPERED"
            ? chalk.red
            : chalk.yellow;
      console.log(verdictColor(`Recovery ${report.verdict}`));
      if (report.reason) {
        console.log(chalk.gray(`  ${report.reason}`));
      }
      console.log(`  won claim:            ${report.wonClaim ? "yes" : "no"}`);
      console.log(`  synthetic turn ends:  ${report.syntheticTurnEnds}`);
      console.log(`  synthetic step ends:  ${report.syntheticStepEnds}`);
      console.log(`  unknown tool results: ${report.unknownToolOutcomes}`);
      console.log(`  unsealed tail before: ${report.unsealedTailCountBefore}`);
      console.log(`  closed:               ${report.closed ? "yes" : "no"}`);
      // A broken per-session chain is a tamper finding, never a crash; make it a
      // non-zero exit so an operator or CI treats it as the alarm it is.
      process.exit(report.verdict === "TAMPERED" ? 1 : 0);
    });

  // ── Anchoring: the operator-reachable half of P2.4 ──────────────────────
  //
  // Without these, anchorSessionRoot / exportSessionAnchorProof /
  // verifySessionAnchorProofFile had no non-test caller, so "sessions are
  // externally verifiable" was true of the library and of nobody's workflow.
  // A guarantee nobody can invoke is not a guarantee.
  session
    .command("anchor")
    .description("Anchor a closed session's root into the transparency log")
    .argument("<id>", "session id")
    .option("--json", "Output as JSON")
    .action(async (id: string, opts: { json?: boolean }) => {
      const { anchorSessionRoot } = await import("./transparency/sessionAnchor.js");
      try {
        const result = anchorSessionRoot({ workspace: process.cwd(), sessionId: id });
        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        console.log(chalk.green(`Anchored session ${id}`));
        console.log(chalk.gray("  descriptor sha256: "), result.descriptorSha256);
      } catch (error) {
        console.error(chalk.red(error instanceof Error ? error.message : String(error)));
        process.exit(1);
      }
    });

  session
    .command("proof")
    .description("Export a session's inclusion proof (checkable offline, without this workspace)")
    .argument("<id>", "session id")
    .requiredOption("--out <path>", "file to write the proof bundle to")
    .action(async (id: string, opts: { out: string }) => {
      const { exportSessionAnchorProof } = await import("./transparency/sessionAnchorProof.js");
      try {
        const exported = exportSessionAnchorProof({
          workspace: process.cwd(),
          sessionId: id,
          outFile: opts.out
        });
        console.log(chalk.green(`Wrote ${exported.outFile}`));
        // The fingerprint must travel out of band, not inside the bundle it
        // authenticates — a proof that carries its own trust anchor proves only
        // that it is self-consistent.
        console.log(chalk.gray("  auditor key fingerprint (share out of band):"));
        console.log(`    ${exported.auditorKeyFingerprint}`);
      } catch (error) {
        console.error(chalk.red(error instanceof Error ? error.message : String(error)));
        process.exit(1);
      }
    });

  // The operator-facing half of "requests are reconstructable": rebuild every
  // request this session sent, from the log alone, and say whether the bytes
  // still hash to what the signed row committed to. A digest nobody can check is
  // not evidence, and until this command there was no way to check one.
  session
    .command("replay-request")
    .description("Rebuild each request this session sent from its signed rows and check it against the recorded digest")
    .argument("<id>", "session id")
    .option("--json", "Output as JSON")
    .option("--out <path>", "Write the reconstructed bytes of the first request to a file")
    .option("--run", "Re-run the native loop using recorded model and tool results")
    .option("--source-workspace <path>", "Read the original session from this workspace and record the replay here (requires --run)")
    .option("--expect-monitor <sha256>", "Pin the source session's monitor key by its independently saved fingerprint (requires --run)")
    .option("--trust-list <paths...>", "Verify the source using these signed trust lists (requires --run)")
    .option("--trust-root <fingerprints...>", "Pin the trust-list signing authorities (requires --run)")
    .option("--allow-self-reported", "Check source consistency using the source workspace's own key (requires --run)")
    .option("--live-model", "Not offered: a live model call is not a replay and costs money; always refuses")
    .action(async (id: string, opts: ReplayRequestOptions) => {
      if (opts.run || opts.sourceWorkspace !== undefined || opts.expectMonitor !== undefined || opts.trustList || opts.trustRoot || opts.allowSelfReported || opts.liveModel) {
        const { runSessionReplayRequest } = await import("./cli-session-replay-run.js");
        return runSessionReplayRequest(id, opts);
      }
      const { deriveSessionRequests } = await import("./llm/request/deriveRequest.js");
      const { verifyLedgerIntegrity } = await import("./ledger/ledgerVerification.js");
      const { writeFileSync } = await import("node:fs");
      const workspace = process.cwd();

      // Verify the log BEFORE pronouncing anything reconstructed. Derivation
      // folds rows without checking them — deliberately, since integrity is
      // verifyLedgerIntegrity's job — but this command speaks to an operator,
      // and "reconstructed" over a log whose rows fail event_hash would tell
      // them the bytes are trustworthy when nothing established that. Reporting
      // success over evidence whose integrity was never checked is the same
      // false green this project has now had to close three times.
      const integrity = await verifyLedgerIntegrity(workspace);
      if (!integrity.chain.ok) {
        console.error(chalk.red("Refusing to replay: this workspace's evidence chain does not verify."));
        for (const problem of integrity.chain.errors.slice(0, 5)) console.error(`  - ${problem}`);
        console.error(chalk.gray("  A reconstructed request proves nothing over a log that does not verify."));
        process.exit(1);
        return;
      }
      if (!integrity.trustRoot.anchored) {
        // Not fatal — unanchored verification is the documented default — but
        // the operator must not read the verdict below as proof of authorship.
        console.error(
          chalk.yellow(
            "Note: verification is unanchored (no expected monitor key pinned), so this confirms\n" +
              "internal consistency, not authorship. Pin AMC_EXPECTED_MONITOR_FINGERPRINT to anchor it."
          )
        );
      }

      // P1-38: pi-ai requests re-derive only through the pinned library, loaded only when this session used it.
      const piEncoders = await (await import("./llm/providers/piAi/piAiAdapter.js")).piAiDerivationEncoders(workspace, id);
      const derivations = deriveSessionRequests({ workspace, sessionId: id, ...(piEncoders === null ? {} : { encoders: piEncoders }) });
      if (derivations.length === 0) {
        console.error(chalk.red(`Session ${id} recorded no request/header events.`));
        process.exit(1);
        return;
      }
      // A pruned payload is a LAWFUL deletion, so it must not set the failure
      // exit code — conflating retention with tampering is its own defect.
      const alarms = derivations.filter(
        (entry) => entry.status !== "reconstructed" && entry.status !== "payload-pruned"
      );
      if (opts.out !== undefined) {
        const first = derivations.find((entry) => entry.bytes !== null);
        if (first?.bytes != null) {
          writeFileSync(opts.out, first.bytes);
        }
      }
      if (opts.json) {
        console.log(
          JSON.stringify(
            {
              sessionId: id,
              requests: derivations.map((entry) => ({ ...entry, bytes: entry.bytes === null ? null : entry.bytes.length }))
            },
            null,
            2
          )
        );
        process.exit(alarms.length === 0 ? 0 : 1);
        return;
      }
      console.log(chalk.bold(`Recorded requests in session ${id}`));
      for (const entry of derivations) {
        const colour =
          entry.status === "reconstructed" ? chalk.green : entry.status === "payload-pruned" ? chalk.yellow : chalk.red;
        console.log(`  ${colour(entry.status.padEnd(22))} ${chalk.gray(entry.headerEventId)}`);
        if (entry.detail !== null) console.log(`    ${chalk.gray(entry.detail)}`);
        for (const problem of entry.inconsistencies) console.log(`    ${chalk.yellow(problem)}`);
      }
      process.exit(alarms.length === 0 ? 0 : 1);
    });

  withTrustFlags(session
    .command("verify-proof")
    .description("Verify a session inclusion proof offline — needs only the bundle and a pinned fingerprint")
    .argument("<file>", "proof bundle path")
    .requiredOption("--expect-auditor-key <sha256>", "auditor public key fingerprint, obtained out of band")
    .option("--json", "Output as JSON"))
    .action(async (file: string, opts: { expectAuditorKey: string } & TrustFlags) => {
      const trust = trustFromFlags(opts, ["artifact-seal"]);
      const { verifySessionAnchorProofFile } = await import("./transparency/sessionAnchorVerify.js");
      const verdict = verifySessionAnchorProofFile({
        file,
        expectedAuditorKeyFingerprint: opts.expectAuditorKey
      });
      // The verifier checks the bundle's key against --expect-auditor-key; admitKey adds the operator's distrust and
      // trust lists, so a distrusted or revoked auditor key fails even when its fingerprint matches (P0-51).
      const pinned = /^[0-9a-f]{64}$/i.test(opts.expectAuditorKey) ? opts.expectAuditorKey.toLowerCase() : null;
      const context = pinned === null ? trust : withPins(trust, [{ keyId: pinned, purposes: ["artifact-seal"], origin: "--expect-auditor-key" }]);
      const report = buildVerifierReport({ artifact: { kind: "session-anchor-proof", path: resolve(file), sha256: fileSha256(resolve(file)) },
        context, integrityErrors: verdict.errors, anchoring: { status: "not-applicable", detail: null },
        signatures: [admitKey({ publicKeyPem: verdict.auditorPublicKeyPem, purpose: "artifact-seal", signature: "signed merkle root", context })] });
      finishVerify("Session inclusion proof", report, { json: opts.json, result: { ...verdict, ok: report.trusted, report } });
    });
}
