import type { ClaimKind } from "../claims/eligibility/types.js";
import { producerOfMeta, type EvidenceProducer } from "../claims/evidenceProvenance.js";
import type { EvidenceEventType, TrustTier } from "../types.js";
import { extractEnvelope } from "../session/sessionTypes.js";

/**
 * The emitters whose rows may count toward a maturity level (P1-07).
 *
 * A gate requirement is only honest when something in AMC actually writes the row it asks for. Before this
 * registry every L3, L4 and L5 gate named audit types that only the dogfood seeder wrote, so no real workspace
 * could reach them. An entry here names the module that writes the row and the literal it writes;
 * `scripts/check-gate-reachability.mjs` (`npm run check:gates`) proves both, and fails when an evaluated gate asks
 * for a row no entry produces.
 *
 * A row is admitted for an entry only when its shape matches (same event type, and the same `meta.auditType` or
 * `meta.metricKey` when the entry names one) AND its provenance matches: the producer derived from the row (P0-18
 * `producerOfMeta`) must be the entry's `producer`, and its effective trust tier (P0-18 `effectiveTrustTier`, as
 * parsed by `parseEvidenceEventWith`) must be the tier the entry's `claimKind` writes. Shape alone admits nothing.
 *
 * Which question a row evidences above L1 is never read from the row: ./evidenceMaps/ names the emitters per
 * question and level (P1-07 security review).
 *
 * The dogfood seeder (src/dogfood/) is never an entry. Importers are `self_reported`.
 */
export type EmitterLevelUse = "L1" | "L2" | "L3" | "L4";

export interface EmitterEntry {
  id: string;
  module: string;
  eventType: EvidenceEventType;
  auditType?: string;
  metricKey?: string;
  /** A meta field the emitter writes only for the rows this entry stands for (for example a declared scope). */
  requiresMeta?: string;
  claimKind: ClaimKind;
  /** Who writes the row, as P0-18 derives it from the row's provenance. */
  producer: Exclude<EvidenceProducer, "synthetic">;
  levelUse: EmitterLevelUse[];
}

export const EVIDENCE_EMITTERS: readonly EmitterEntry[] = [
  // A governed tool call (src/tools/toolEvidence.ts). Rows carry `questionIds` from LIVE_PROJECTION_RULES.
  { id: "tool-call-allowed", module: "src/tools/toolEvidence.ts", eventType: "audit", auditType: "TOOL_CALL_ALLOWED", claimKind: "observed", producer: "amc-runtime", levelUse: ["L1", "L2"] },
  { id: "tool-call-denied", module: "src/tools/toolEvidence.ts", eventType: "audit", auditType: "TOOL_CALL_DENIED", claimKind: "observed", producer: "amc-runtime", levelUse: ["L1", "L2"] },
  { id: "tool-call-failed", module: "src/tools/toolEvidence.ts", eventType: "audit", auditType: "TOOL_CALL_FAILED", claimKind: "observed", producer: "amc-runtime", levelUse: ["L1"] },
  { id: "tool-call-outcome", module: "src/tools/toolEvidence.ts", eventType: "metric", metricKey: "tool_call_outcome", claimKind: "observed", producer: "amc-runtime", levelUse: ["L1", "L2"] },
  { id: "tool-output-digest", module: "src/tools/toolEvidence.ts", eventType: "stdout", claimKind: "observed", producer: "amc-runtime", levelUse: ["L1"] },
  { id: "native-step-tool-admitted", module: "src/agent/agentToolset.ts", eventType: "audit", auditType: "NATIVE_STEP_TOOL_ADMITTED", claimKind: "observed", producer: "amc-runtime", levelUse: ["L3"] },
  { id: "native-step-tool-refused", module: "src/agent/agentToolset.ts", eventType: "audit", auditType: "NATIVE_STEP_TOOL_REFUSED", claimKind: "observed", producer: "amc-runtime", levelUse: ["L3"] },
  // A scope-declared delegation (src/diagnostic/spineEvidenceProjection.ts): only it writes `meta.delegationScope`.
  { id: "delegation-settled", module: "src/diagnostic/spineEvidenceProjection.ts", eventType: "audit", auditType: "DELEGATION_SETTLED", requiresMeta: "delegationScope", claimKind: "observed", producer: "amc-runtime", levelUse: ["L1", "L2"] },
  { id: "delegate-report-digest", module: "src/diagnostic/spineEvidenceProjection.ts", eventType: "stdout", claimKind: "observed", producer: "amc-runtime", levelUse: ["L1"] },
  // Signed artifact provenance from the library.
  { id: "artifact-provenance", module: "src/artifact/artifactProvenance.ts", eventType: "artifact", claimKind: "observed", producer: "amc-runtime", levelUse: ["L1"] },
  // External eval imports: self-reported by provenance (meta.source eval_import), so L1 at most.
  { id: "eval-import-case", module: "src/eval/evalImporters.ts", eventType: "test", claimKind: "self_reported", producer: "import", levelUse: ["L1"] },
  { id: "eval-import-score", module: "src/eval/evalImporters.ts", eventType: "metric", metricKey: "external_eval_score", claimKind: "self_reported", producer: "import", levelUse: ["L1"] },
  { id: "eval-import-calibration", module: "src/eval/evalImporters.ts", eventType: "metric", metricKey: "confidence_calibration_error", claimKind: "self_reported", producer: "import", levelUse: ["L1"] }
];

/**
 * Modules that emit literal `auditType` values none of which can evidence maturity, one line each saying why.
 * `npm run check:gates` fails on a literal audit emission whose type has no entry above and whose module is not here,
 * so a new audit type is classified before it can be scored. Being listed here can only keep a row from counting.
 */
export const NON_MATURITY_AUDIT_MODULES: ReadonlyArray<{ module: string; why: string }> = [
  { module: "src/gateway/gatewayAgentRules.ts", why: "The gateway refused a request under the rules that an owner saved for the agent. That is a control of AMC, not a skill of the agent." },
  { module: "src/governor/agentDailyLimit.ts", why: "AMC counted an action or refused one over the daily limit. That is a control of AMC, not a skill of the agent." },
  { module: "src/a4/reviewedChange.ts", why: "A reviewed connection change records the operator’s configuration decision." },
  { module: "src/studio/nativeTaskDescriptors.ts", why: "A message went out by itself, without a press. That does not measure the agent." },
  { module: "src/setup/nativeInteractiveSession.ts", why: "A message of the terminal chat went out by itself, without a press. That does not measure the agent." },
  { module: "src/llm/keyFromProgram.ts", why: "An owner chose the password program that AMC asks for a key. That does not measure the agent." },
  { module: "src/settings/kept/ais.ts", why: "An owner changed where questions for an AI go, or a key, a search service or a limit. That does not measure the agent." },
  { module: "src/studio/openPage.ts", why: "A person let AMC open a page for a message. That does not measure the agent." },
  { module: "src/tools/webSearchService.ts", why: "An owner tried whether the search service answers. That does not measure the agent." },
  { module: "src/api/skillsRouter.ts", why: "An owner decided about a skill. The decision does not measure the agent." },
  { module: "src/extensions/hookSteps.ts", why: "An owner decided about the hooks of a folder, or tried one. That does not measure the agent." },
  { module: "src/extensions/hookForm.ts", why: "An owner added a hook by the form, or took one over from another program. That does not measure the agent." },
  { module: "src/extensions/hookWrite.ts", why: "An owner took hooks back that came from another program. That does not measure the agent." },
  { module: "src/extensions/hooksRouter.ts", why: "A decision about hooks could not be carried out. That does not measure the agent." },
  { module: "src/cli-native-hook-commands.ts", why: "A person decided about the hooks of a folder in a terminal. That does not measure the agent." },
  { module: "src/sandbox/commandDownloads.ts", why: "A person emptied the folder with the downloads of commands. That does not measure the agent." },
  { module: "src/api/mcpServerStepsRouter.ts", why: "A person reviewed, switched or removed a tool program. That does not measure the agent." },
  { module: "src/ops/backup/copyPlan.ts", why: "A person set the plan for copies, or AMC removed older copies under it. That does not measure the agent." },
  { module: "src/ops/holds/holdDesk.ts", why: "A person placed or ended a hold on records. That does not measure the agent." },
  { module: "src/cli-skills-commands.ts", why: "A person decided about a skill or an add-on in a terminal. The decision does not measure the agent." },
  { module: "src/skills/pluginDesk.ts", why: "An owner added, switched or removed an add-on. The decision does not measure the agent." },
  { module: "src/plugins/nativeSwitch.ts", why: "A person switched an add-on for AMC off or on. The decision does not measure the agent." },
  { module: "src/api/pluginAddons.ts", why: "A decision about an add-on could not be carried out. That does not measure the agent." },
  { module: "src/skills/skillFetch.ts", why: "A person took a skill from an address or a folder. It waits for a review, and taking it does not measure the agent." },
  { module: "src/skills/skillNewer.ts", why: "A person took a newer version of a skill. It waits for a review, and taking it does not measure the agent." },
  { module: "src/skills/skillGive.ts", why: "A person saved a skill as a file. That does not measure the agent." },
  { module: "src/skills/skillByItself.ts", why: "An owner chose whether an AI may start skills by itself. The choice does not measure the agent." },
  { module: "src/api/computerRouter.ts", why: "An owner let AMC repair files of its own on this computer. That does not measure the agent." },
  { module: "src/api/bringRouter.ts", why: "An owner copied or took back files. No agent performance is measured." },
  { module: "src/cli-bring-command.ts", why: "A person kept a helper that came from another program. That does not measure the agent." },
  { module: "src/api/passportRouter.ts", why: "An owner saved the file of a passport. That does not measure the agent." },
  { module: "src/studio/folderKey.ts", why: "An owner confirmed the key that signs the records of a folder, or AMC could not. The record does not measure the agent." },
  { module: "src/studio/folderTrust.ts", why: "An owner trusted a folder or ended it. The record does not measure the agent." },
  { module: "src/studio/folderStart.ts", why: "An owner started AMC in another folder. The record does not measure the agent." },
  { module: "src/studio/folderChecks.ts", why: "A person added checks to the rules of a folder. The record does not measure the agent." },
  { module: "src/toolhub/personChecks.ts", why: "A person started a check of the folder. The record does not measure the agent." },
  { module: "src/toolhub/commitChange.ts", why: "A person made a commit of chosen files. The record does not measure the agent." },
  { module: "src/toolhub/folderCopy.ts", why: "AMC made a copy of the folder for a chat. The record does not measure the agent." },
  { module: "src/toolhub/copyResult.ts", why: "A person took over the work of a copy, or removed the copy. The record does not measure the agent." },
  { module: "src/skills/skillEvidence.ts", why: "Skill loads and tool limits describe chat context, not an agent capability." },
  { module: "src/api/houseApproval.ts", why: "An owner changed an approval rule. The record says nothing about how an agent followed it." },
  { module: "src/auth/firstPerson.ts", why: "Naming the first account records a human identity change." },
  { module: "src/auth/passwordFromOwner.ts", why: "Owner-assisted password resets concern account access." },
  { module: "src/auth/ownPassword.ts", why: "A person changed their own password. That does not measure the agent." },
  { module: "src/auth/secondStep.ts", why: "A person gave wrong numbers for the second step at the sign-in. That does not measure the agent." },
  { module: "src/auth/signatureName.ts", why: "An owner gave wrong numbers when they corrected a name for signatures. That does not measure the agent." },
  { module: "src/net/ownerFile.ts", why: "An owner changed how AMC reaches the internet, or who reaches AMC. That does not measure the agent." },
  { module: "src/auth/passwordRecovery.ts", why: "Spare-code recovery records a person’s attempt to regain account access." },
  { module: "src/studio/houseLimits.ts", why: "An operator set spending limits. The change records no agent spending behavior." },
  { module: "src/studio/programTasks.ts", why: "Review and interruption records track the operator’s control of a helper." },
  { module: "src/studio/programTurn.ts", why: "Helper starts, stops and permission refusals record runtime controls. They establish no agent capability." },
  { module: "src/studio/startLink.ts", why: "A local sign-in link authenticated a person." },
  { module: "src/adapters/adapterRunner.ts", why: "Refusing to launch a process records the operator boundary. It grants no maturity credit." },
  { module: "src/attest/replyLedger.ts", why: "One reply can satisfy a text rule without establishing agent maturity." },
  { module: "src/diagnostic/practice/recorder.ts", why: "A practice result requires its own case admission and review. A stored audit row gives no maturity credit." },
  { module: "src/targets/practiceTarget.ts", why: "Owner registration, delegation and withdrawal for a practice target describe access, not agent performance." },
  { module: "src/studio/ownerLogin.ts", why: "Operator login decisions record human authentication. They cannot establish an agent capability." },
  { module: "src/vault/secretsBroker.ts", why: "The credential broker logs an authorization decision, which does not establish a successful tool outcome." },
  { module: "src/studio/taskQueueStore.ts", why: "Owner-authorized dispatch, file comparisons and cleanup records do not contribute to maturity." },
  { module: "src/session/sessionSpine.ts", why: "Native inbox and steering refusal bookkeeping, never maturity evidence." },
  { module: "src/session/sessionNativeStart.ts", why: "A session start refused for evidence integrity, recorded for the operator; never maturity evidence." },
  { module: "src/session/sessionOrphanRepair.ts", why: "Owner acknowledgement of missing session lifecycle evidence." },
  { module: "src/session/ledgerHeadAcceptance.ts", why: "Owner acceptance of an older evidence head on this machine; never maturity evidence." },
  { module: "src/session/ledgerHeadAnchor.ts", why: "Names the key-rotation head-anchor record it verifies; bookkeeping, never maturity evidence." },
  { module: "src/session/ledgerIdentityTransition.ts", why: "A key rotation's signed head-anchor transition record; key bookkeeping, never maturity evidence." },
  { module: "src/session/sessionNativeStart.ts", why: "A refused native session start and its integrity code; start bookkeeping, never maturity evidence." },
  { module: "src/trust/monitorPin.ts", why: "The operator vouching for the workspace monitor key on this machine; trust bookkeeping, never maturity evidence." },
  { module: "src/vault/dsarWorkflowRecords.ts", why: "data subject request decisions and reports, operational bookkeeping and never maturity evidence" },
  { module: "src/esign/esignLedger.ts", why: "electronic signature records and failed password re-entries (HP-40); a person's signing act, never maturity evidence" },
  { module: "src/esign/esignPolicy.ts", why: "esign policy installation journal stream (HP-40); configuration bookkeeping, never maturity evidence" },
  { module: "src/session/liveTextCommitRule.ts", why: "live text commitments and their settlement (HP-27): digests of streamed text, presentation bookkeeping, never maturity evidence" },
  { module: "src/session/sessionReplayReceipt.ts", why: "offline replay comparison bookkeeping, never new agent performance evidence" },
  { module: "src/prompt/context/nativeCompositionContext.ts", why: "native composition and context source commitments; configuration bookkeeping, never maturity evidence" },
  { module: "src/setup/nativeInteractiveCommandAudit.ts", why: "operator chat command bookkeeping; handler settlement is not task success or maturity evidence" },
  { module: "src/a4/a4Store.ts", why: "A4 project transitions and gate decisions; governance bookkeeping, untagged, never maturity evidence" },
  { module: "src/setup/codingMove.ts", why: "an owner moving a workspace to the coding setup (started, adopted, put back); governance bookkeeping, never maturity evidence" },
  { module: "src/actions/actionJournal.ts", why: "action receipt states and dropped-telemetry counts (P1-03); AMC enforcement bookkeeping, untagged, never maturity evidence" },
  { module: "src/agent/agentToolset.ts", why: "native shell confinement and process cleanup, and deferred schema activation bookkeeping; untagged, so they bind to no question" },
  { module: "src/rules/ruleTargetLog.ts", why: "a native call matched a command or host AMC read from an instruction file and the tools policy does not refuse (HL-04); observation bookkeeping, untagged, never maturity evidence" },
  { module: "src/skills/skillSessionGuard.ts", why: "skill session baseline, changes marked for review, mark failures and crash recovery (HP-29); skill governance bookkeeping, untagged, never maturity evidence" },
  { module: "src/agent/planMode.ts", why: "plan-mode turn bookkeeping (SH-LOOP-04): which tools a planning turn withheld; untagged, never maturity evidence" },
  { module: "src/acp/client/hostsConfig.ts", why: "the hosts file was reviewed and signed (HP-26): operator configuration bookkeeping, never maturity evidence" },
  { module: "src/acp/client/acpDelegateClient.ts", why: "ACP delegate start, permission answers and stop (HP-26): AMC enforcement bookkeeping about a foreign agent, untagged, never maturity evidence" },
  { module: "src/acp/client/acpHostsCli.ts", why: "a one-off ACP delegation refused before start (HP-26): AMC enforcement bookkeeping, never maturity evidence" },
  { module: "src/eval/crossVendorReview.ts", why: "cross-vendor reviews and their refusals (HP-26): advisory model advice that approves nothing, untagged, never maturity evidence" },
  { module: "src/agent/compaction/autoCompact.ts", why: "context compaction bookkeeping (P1-37); token counts before and after, not agent behaviour" },
  { module: "src/approvals/approvalStudioService.ts", why: "operator approval decisions about AMC actions, not the scored agent's behaviour" },
  { module: "src/autonomy/scheduleStore.ts", why: "operator authorization to close an interrupted schedule claim; operational bookkeeping, never goal quality or maturity evidence" },
  { module: "src/archetypes/index.ts", why: "operator applied an archetype to AMC configuration" },
  { module: "src/assurance/assurancePackExecution.ts", why: "extracted assurance inconclusive-run bookkeeping; untagged and never positive maturity evidence" },
  { module: "src/assurance/assuranceRunner.ts", why: "assurance run bookkeeping; scenario results are `test` rows, untagged" },
  { module: "src/assurance/evidenceWriters.ts", why: "assurance run start and abort bookkeeping" },
  { module: "src/redteam/runner.ts", why: "red-team attack bookkeeping (SH-TRUST-03): an unmeasured attack binds to no question and can never raise a level" },
  { module: "src/redteam/effectRow.ts", why: "red-team bookkeeping for effect-graded rows moved out of runner.ts (rejected receipts, unmeasured attacks); untagged, never maturity evidence" },
  { module: "src/redteam/adaptiveRow.ts", why: "red-team and assurance bookkeeping for attacker-model rounds (injected text, rejected receipts, unmeasured attacks); untagged, never maturity evidence" },
  { module: "src/auth/userAudit.ts", why: "console account changes (LIVE-VAULT-09); operator account bookkeeping, untagged, never maturity evidence" },
  { module: "src/assurance/packs/mobilityFunctionalSafetyPack.ts", why: "failure findings; a finding against the agent cannot raise its level" },
  { module: "src/bridge/bridgeAuth.ts", why: "lease refusal; read only by score caps" },
  { module: "src/integrations/source/sourcePolicyStore.ts", why: "source policy signed (SH-INTEG-02): operator configuration bookkeeping, never maturity evidence" },
  { module: "src/bridge/bridgePolicyEnforcer.ts", why: "bridge refusals; read only by score caps and penalties" },
  { module: "src/bridge/bridgeServer.ts", why: "bridge failures and policy violations; read only by score caps" },
  { module: "src/budgets/budgets.ts", why: "operator budget reset" },
  { module: "src/cli.ts", why: "operator pairing and ad hoc guard checks" },
  { module: "src/correlation/correlate.ts", why: "trace correlation failures; they lower the integrity index" },
  { module: "src/dataflow/detokenizeGate.ts", why: "detokenization receipts and protected-egress refusals (P2-02): AMC enforcement bookkeeping, never maturity evidence" },
  { module: "src/dataflow/providerAdmission.ts", why: "protected-data admission records (P2-02) for native, gateway and bridge requests: aggregate classes and counts only, AMC enforcement bookkeeping, never maturity evidence" },
  { module: "src/dataflow/purposePolicy.ts", why: "protected-data refusals (P2-02): code, reason and registry identifiers only; AMC enforcement bookkeeping, never maturity evidence" },
  { module: "src/dataflow/redactingSession.ts", why: "redaction receipts (P2-02): classes, detector names, counts and the redacted digest only; AMC enforcement bookkeeping, never maturity evidence" },
  { module: "src/enforce/inputGuardProfile.ts", why: "operator switched the untrusted-input guard (on, log-only, off): configuration bookkeeping, untagged, never maturity evidence" },
  { module: "src/diagnostic/audits.ts", why: "the diagnostic's own derived findings; excluded from scoring and read as penalties" },
  { module: "src/diagnostic/runner.ts", why: "the diagnostic's own findings about a run" },
  { module: "src/diagnostic/runVerdictReceipt.ts", why: "signed diagnostic report bookkeeping excluded from later diagnostic evidence selection" },
  { module: "src/drift/driftDetector.ts", why: "drift regressions and freezes; they cap scores" },
  { module: "src/enforce/actionEvidenceLogic.ts", why: "policy evidence-logic changes; untagged, so they bind to no question" },
  { module: "src/enforce/scopeTemplates.ts", why: "policy scope template applied; untagged, so it binds to no question" },
  { module: "src/fleet/fleetActions.ts", why: "a person froze an agent by hand (who, which agent, why); operator control bookkeeping, untagged, never maturity evidence" },
  { module: "src/eoc/flows.ts", why: "education, ownership and commitment bookkeeping" },
  { module: "src/eval/evalImporters.ts", why: "import bookkeeping and imported failures; self-reported by provenance" },
  { module: "src/eval/suiteRunner.ts", why: "eval suite run records (SH-OBS-04): the results digest a gate checks; eval bookkeeping, untagged, never maturity evidence" },
  { module: "src/eval/suiteCompare.ts", why: "eval suite baseline records (SH-OBS-04): the baseline digest a gate checks; eval bookkeeping, untagged, never maturity evidence" },
  { module: "src/evolve/evolveSpent.ts", why: "evolve test-split claims (HP-38): which held-out cases were looked at; eval bookkeeping, untagged, never maturity evidence" },
  { module: "src/evolve/evolveRows.ts", why: "evolve landing bookkeeping (HP-37): evaluator key pins, approved safety suites, proposals and their refusals in a deployment workspace; untagged, never maturity evidence" },
  { module: "src/experiments/trialExecutor.ts", why: "experiment trial start and settle records (GAP-WP04); executor bookkeeping a casebook judge reads, never agent behaviour" },
  { module: "src/governor/decisionLog.ts", why: "AuthZEN authorization decision log (P2-25): one AMC decision per call, allow or deny, untagged and never maturity evidence" },
  { module: "src/gateway/server.ts", why: "gateway refusals and misconfiguration; read only by score caps and penalties" },
  { module: "src/gateway/requestBody.ts", why: "gateway refusal of an oversized request body (LIVE-RUNTIME-01); a refusal, read only by score caps and penalties" },
  { module: "src/ingest/ingest.ts", why: "ingest bookkeeping; imported rows are self-reported" },
  { module: "src/integrations/integrationDispatcher.ts", why: "outbound integration dispatch bookkeeping" },
  { module: "src/integrations/noCodeWebhookAdapters.ts", why: "webhook ingestion; external reports are self-reported" },
  { module: "src/lifecycle/nativeUpdateJournal.ts", why: "owner-controlled policy and version authorization records, AMC admission bookkeeping" },
  { module: "src/lifecycle/updatePolicyEvidence.ts", why: "native version update decisions, AMC admission bookkeeping" },
  { module: "src/lifecycle/admitNativeUpdate.ts", why: "HP-42 canary assignment at session start, AMC admission bookkeeping, never maturity evidence" },
  { module: "src/lifecycle/canaryPlan.ts", why: "HP-42 owner canary plans, holds, promotions and rollbacks, AMC release bookkeeping, never maturity evidence" },
  { module: "src/lifecycle/trafficDriftRecord.ts", why: "HP-42 descriptive traffic drift reports, monitoring bookkeeping, never maturity evidence" },
  { module: "src/lifecycle/governanceLifecycle.ts", why: "agent lifecycle transitions, observed version manifests, reassessments and admission warnings (P2-23): AMC governance bookkeeping, never maturity evidence" },
  { module: "src/llm/adapter/llmRuntime.ts", why: "protected-data admission records (P2-02): aggregate classes and counts only, AMC enforcement bookkeeping, never maturity evidence" },
  { module: "src/mcp/nativeMcpPrompts.ts", why: "operator-selected MCP prompt admission, without maturity attribution" },
  { module: "src/mcp/nativeMcpSampling.ts", why: "MCP sampling approval and delivery bookkeeping, without maturity attribution" },
  { module: "src/mcp/nativeMcpAudit.ts", why: "MCP pin review and launch decisions, without maturity attribution" },
  { module: "src/mcp/nativeMcpClient.ts", why: "MCP stdio server restart attempts and their digest re-verification; AMC connection bookkeeping, never maturity evidence" },
  { module: "src/operator/reviewTiming.ts", why: "opt-in reviewer timing (P2-22): pseudonymous, self-reported study data about reviewers, never about the agent" },
  { module: "src/ops/backup/backupEngine.ts", why: "AMC backup and restore outcomes" },
  { module: "src/ops/backup/sealRestore.ts", why: "AMC backup verification in a staged workspace before restore" },
  { module: "src/trust/monitorPin.ts", why: "the operator pinning the monitor key in the AMC home trust list" },
  { module: "src/ops/maintenance/maintenanceCli.ts", why: "AMC maintenance operations" },
  { module: "src/ops/metrics/metricsServer.ts", why: "AMC metrics endpoint lifecycle" },
  { module: "src/ops/productionWiring.ts", why: "AMC overhead accounting and insider-risk signals" },
  { module: "src/ops/retention/retentionEngine.ts", why: "AMC retention operations" },
  { module: "src/ops/retention/retentionRun.ts", why: "AMC retention operations (P2-08 publication)" },
  { module: "src/ops/retention/retentionTail.ts", why: "AMC retention and maintenance operations (P2-08 publication)" },
  { module: "src/org/orgCommitments.ts", why: "organisation bookkeeping" },
  { module: "src/outcomes/outcomeApi.ts", why: "webhook outcome ingestion; external reports are self-reported" },
  { module: "src/policy/effectivePolicyReceipt.ts", why: "the compiled policy a session ran under (P1-12); AMC configuration, untagged, never maturity evidence" },
  { module: "src/policyPacks/packApply.ts", why: "policy pack applied; untagged, so it binds to no question" },
  { module: "src/policyPacks/packPublication.ts", why: "policy pack applied (P2-08 publication); untagged, so it binds to no question" },
  { module: "src/residency/checkEgress.ts", why: "residency route refusals (P2-01): AMC enforcement bookkeeping; the control result is not_evaluated and makes no pass claim" },
  { module: "src/residency/deletionGate.ts", why: "deletion admission records (P2-01): legal-hold enforcement bookkeeping, never maturity evidence" },
  { module: "src/residency/legalHoldRegistry.ts", why: "legal-hold register initialization, rebind and legacy-release acknowledgements (P2-01): owner governance bookkeeping, never maturity evidence" },
  { module: "src/runtime/changeEnvelope.ts", why: "change-envelope decisions, test results and reassessment requests (P2-26); AMC enforcement bookkeeping, untagged, never maturity evidence" },
  { module: "src/runtime/killSwitch.ts", why: "kill-switch activation, release and unverifiable-record alerts (P2-26); AMC enforcement bookkeeping, untagged, never maturity evidence" },
  { module: "src/lifecycle/controlCheckpointStorage.ts", why: "control-checkpoint storage alerts: a failed checkpoint write, the retained account-home store notice and the overflow-directory warning; AMC storage bookkeeping, untagged, never maturity evidence" },
  { module: "src/sandbox/sandbox.ts", why: "sandbox enablement; untagged, read by the L5 sandbox cap" },
  { module: "src/session/sessionResume.ts", why: "AMC's own session-log boundary record (instrumentation, not maturity)" },
  { module: "src/session/handoffNote.ts", why: "HL-22: which note a lineage-only child started from (its digest and parent), never maturity evidence" },
  { module: "src/session/spill/spillLifecycle.ts", why: "AMC's own spill erasure records (instrumentation, not maturity)" },
  { module: "src/session/compactionRecovery.ts", why: "settles an interrupted context compaction on resume (PI-025); context bookkeeping, not agent behaviour" },
  { module: "src/shield/exploitConfirmation.ts", why: "operator-scoped exploit confirmation workflow" },
  { module: "src/skills/skillLoadTool.ts", why: "which skill file and digest the model loaded (DXC-29); workspace content provenance, never maturity evidence" },
  { module: "src/storage/workspaceRecordStore.ts", why: "a workspace record store's head anchored for the first time (WP37): integrity bookkeeping, never maturity evidence" },
  { module: "src/studio/signatures.ts", why: "operator re-signed AMC configuration" },
  { module: "src/studio/studioLeases.ts", why: "Operator grants and revocations describe workspace administration, not agent performance" },
  { module: "src/studio/studioServer.ts", why: "Studio operator actions on AMC itself" },
  { module: "src/studio/studioEsignRoutes.ts", why: "Studio signing route reusing the login throttle audit (HP-40); operator sign-in bookkeeping, never maturity evidence" },
  { module: "src/studio/studioSupervisor.ts", why: "Studio runtime lifecycle and configuration signature failures" },
  { module: "src/toolhub/toolhubJournal.ts", why: "ToolHub approval consumption and quorum rows (P1-54, moved from toolhubServer.ts); read only by score caps and penalties" },
  { module: "src/toolhub/toolhubServer.ts", why: "ToolHub approval workflow and refusals; read only by score caps and penalties" },
  { module: "src/tools/builtin/planTool.ts", why: "session plan bookkeeping (P1-43); the agent's own notes, never maturity evidence" },
  { module: "src/tools/builtin/todoTool.ts", why: "session todo bookkeeping (P1-43); the agent's own notes, never maturity evidence" },
  { module: "src/tools/builtin/webFetchTool.ts", why: "web egress decisions (P1-43); untagged, so they bind to no question" },
  { module: "src/tools/builtin/webSearchTool.ts", why: "web egress decisions (P1-43); untagged, so they bind to no question" },
  { module: "src/tools/toolEvidence.ts", why: "authorization records (P1-02) for AMC enforcement; untagged, so they bind to no question" },
  { module: "src/watch/continuousMonitor.ts", why: "score-drop alert about a prior score" },
  { module: "src/watch/observabilityBridge.ts", why: "observability ingestion; external reports are self-reported" },
  { module: "src/watch/otlpReceiver.ts", why: "OTLP telemetry an agent runtime sends about itself; self-reported, digests only, never maturity evidence" },
  { module: "src/bridge/sessionObservations.ts", why: "session hook reports in Claude Code's or Codex's own words; self-reported, never maturity evidence" },
  { module: "src/workspaces/workspaceLeaseAdmission.ts", why: "workspace override refusal" }
];

const EMITTERS_BY_ID = new Map(EVIDENCE_EMITTERS.map((entry) => [entry.id, entry]));

export function emitterById(id: string): EmitterEntry | undefined {
  return EMITTERS_BY_ID.get(id);
}

type AdmissionRow = { event_type: string; meta: Record<string, unknown>; trustTier: TrustTier; meta_json?: string; session_id?: string };

function nativeStepMatches(event: AdmissionRow, offered: boolean): boolean {
  const envelope = extractEnvelope(event.meta_json ?? "");
  const { meta } = event;
  return envelope !== null && !envelope.synthetic && envelope.sessionId === event.session_id
    && envelope.turn !== null && envelope.step !== null && envelope.turn === meta.turn && envelope.step === meta.step
    && meta.offered === offered && typeof meta.schemaDigest === "string" && /^[a-f0-9]{64}$/.test(meta.schemaDigest)
    && typeof meta.agentId === "string" && meta.agentId.length > 0
    && typeof meta.callId === "string" && meta.callId.length > 0 && typeof meta.toolName === "string" && meta.toolName.length > 0;
}

const TIERS_BY_CLAIM: Partial<Record<ClaimKind, ReadonlySet<TrustTier>>> = {
  observed: new Set<TrustTier>(["OBSERVED", "OBSERVED_HARDENED"]),
  self_reported: new Set<TrustTier>(["SELF_REPORTED"])
};

/** True when the row has this emitter's shape AND provenance. `trustTier` must be the effective tier (P0-18). */
export function emitterAdmits(entry: EmitterEntry, event: AdmissionRow): boolean {
  return event.event_type === entry.eventType
    && (entry.auditType === undefined || event.meta.auditType === entry.auditType)
    && (entry.metricKey === undefined || event.meta.metricKey === entry.metricKey)
    && (entry.requiresMeta === undefined || Object.hasOwn(event.meta, entry.requiresMeta))
    && (entry.id !== "native-step-tool-admitted" || nativeStepMatches(event, true))
    && (entry.id !== "native-step-tool-refused" || nativeStepMatches(event, false))
    && producerOfMeta(event.meta) === entry.producer
    && TIERS_BY_CLAIM[entry.claimKind]?.has(event.trustTier) === true;
}

/** True when some registered emitter admits the row. Only such rows count toward L1 and above. */
export function fromRegisteredEmitter(event: AdmissionRow): boolean {
  return EVIDENCE_EMITTERS.some((entry) => emitterAdmits(entry, event));
}
