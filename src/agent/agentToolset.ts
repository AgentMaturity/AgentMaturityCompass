import { callActionClass } from "../tools/builtin/applyPatchParse.js";
import { publishNativeConnectorEvidence } from "../integrations/connectorPublication.js";
import { composeNativeBackground, type PersonBackground } from "./nativeBackground.js";
import { UnverifiableToolEvidence } from "./unverifiableToolEvidence.js";
export { UnverifiableToolEvidence };
import type { NativeTerminalHostOptions } from "../terminal/nativeTerminal.js";
import { runCodeTool } from "../codemode/runCodeTool.js";
import { ruleTargetLog } from "../rules/ruleTargetLog.js"; import { chatCare } from "../enforce/ownChatInput.js";
import { loadVerifiedToolsConfigSnapshot, type VerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { createNativeSandboxBash } from "../sandbox/nativeSandboxBinding.js";
import type { CommandLimits } from "./commandLimits.js";
import type { ExplicitShellOptIn, NativeShellReadiness } from "../sandbox/nativeShellGate.js";
import { bashDescription, bashTool } from "../tools/builtin/bashTool.js";
import type { ShellProcessCleanup } from "../exec/processTypes.js";
import { applyPatchTool } from "../tools/builtin/applyPatchTool.js";
import { fsTools } from "../tools/builtin/fsTools.js";
import { lsTool } from "../tools/builtin/lsTool.js";
import { unreadEdit } from "../tools/builtin/fileApproval.js";
import { ReadBeforeEditLedger } from "../tools/builtin/readBeforeEdit.js";
import { searchTools } from "../tools/builtin/searchTools.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { providerToolWireName } from "../llm/request/providerToolNames.js";
import { toolSearchTool } from "../tools/builtin/toolSearchTool.js";
import { sessionSpillReadTool } from "../tools/builtin/sessionSpillReadTool.js";
import { sessionSpillQueryTools } from "../tools/builtin/sessionSpillQueryTools.js";
import { webFetchTool } from "../tools/builtin/webFetchTool.js";
import { acpDelegatePermissionTool, acpDelegateTool } from "../tools/builtin/acpDelegateTool.js";
import { searchForAgents } from "../tools/webSearchService.js";
import { webSearchTool, type WebSearchProvider } from "../tools/builtin/webSearchTool.js";
import { askUserTool, type AskUserAnswerer } from "../tools/builtin/askUserTool.js";
import { lookTool } from "../surfaces/lookTool.js";
import { todoTool } from "../tools/builtin/todoTool.js";
import { goalTool } from "../autonomy/goalTool.js";
import { memorySearchTool } from "../learning/nativeMemory.js";
import { folderTools } from "../tools/builtin/folderReadTool.js";
import { planTool } from "../tools/builtin/planTool.js";
import { fileCheckpoints, type FileCheckpointWriter } from "../tools/builtin/fileCheckpoint.js";
import { fullCaptures, type FullCaptureWriter } from "../tools/builtin/fullCapture.js";
import type { HandOver } from "./handOver.js";
import { planExitTool } from "../tools/builtin/planExitTool.js";
import { applySkillToolRestriction, workspaceSkillRoots } from "../skills/skillTurn.js";
import { composeToolsetSkills } from "./toolsetSkills.js";
import type { SkillSessionGuard } from "../skills/skillSessionGuard.js";
import type { GovernedSkill } from "../skills/skillTiers.js";
import type { NativeReceiptRecorder } from "../tools/builtin/nativeToolBreadth/nativeReceipt.js";
import type { ToolExecution, FileBoundary } from "../tools/toolTypes.js";
import {
  budgetGuard,
  governedToolArguments,
  networkEgressGuard,
  promptInjectionGuard,
  runtimeFirewallGuard,
  toolhubAllowlistGuard, writeContentGuard
} from "../tools/guards/policyGuards.js";
import { actionPolicyGuard, actionPolicyMode, executeOnApprovalClasses, simulationNotice } from "../tools/guards/actionPolicyGuard.js";
import { approvalModeGatedClasses, approvalModeNarrowing, type ApprovalMode } from "../approvals/approvalModes.js";
import { chatOutputFilter, hiddenInOutput } from "../shield/redaction/ownWords.js";
import { compiledApprovalClasses, compiledPolicyFacts, compiledPolicyGuard, compiledPolicyShows, planRequiresAgentLease } from "../tools/guards/compiledPolicyGuard.js";
import { agentRulesGuard, managedApprovalFor, managedFloorGuard } from "../tools/guards/managedFloorGuard.js";
import { managedFloorEvidence, managedUnconfinedShellRefusal } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { DEFAULT_AUTHORIZE_CLASSES, ToolPipeline } from "../tools/toolPipeline.js";
import type { ActionClass } from "../types.js";
import { applyPlanMode } from "./planMode.js";
import { ControlCheckpointRootInWorkspaceError, loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { ACTION_CLASSES } from "../governor/actionCatalog.js";
import { writeEffectivePolicyReceipt } from "../policy/effectivePolicyReceipt.js";
import { composeToolsetHarness } from "../harness/toolsetHarness.js";
import { ToolRegistry, ToolLoadoutError } from "../tools/toolRegistry.js";
import { openLedger } from "../ledger/ledger.js";
import { writerStore } from "../ledger/ledgerConnection.js";
import { openActionJournal, type ActionJournal } from "../actions/actionJournal.js";
import { checkLease } from "../actions/authorize.js";
import { toolEvidenceFor } from "../tools/toolEvidence.js";
import { delegateTool, type SubagentCapability } from "./delegateTool.js";
import { workflowTool } from "../workflow/workflowTool.js";
import { delegateContinueTool, openDelegates } from "./delegateContinuations.js";
import { pipelineToolSeam } from "./pipelineToolSeam.js";
import type { AgentToolSeam } from "./toolSeam.js";
import { managedSkippedWorkspaceHooks, workspaceNativeHooks, type NativeHookRuntime } from "../extensions/nativeHookRuntime.js";
import { hookedSubagentCapability, permissionHookDenial } from "./commandHookEvents.js";
import { NATIVE_BUILTIN_CAPABILITIES, NATIVE_DELEGATION_CAPABILITIES, selectSupportedNativeTools, toolsClosedWith, type NativeToolCapability } from "./nativeToolCapabilities.js";
import { listFits } from "../toolhub/listFits.js";
import { commandsOff } from "../rules/commandsWanted.js";
import { matchesToolSelection, toolNamesSchema } from "./nativeToolSelection.js";
import { checkToolsetReadiness, type ToolsetReadiness } from "./toolsetReadiness.js";
export { checkToolsetReadiness, toolsetConfinementNotice, type ToolsetReadiness } from "./toolsetReadiness.js";

/**
 * Everything Phase 4 built, composed for one agent (P4 wiring).
 *
 * One function, because the pieces are only safe TOGETHER. The built-in tools
 * without the guards are an ungoverned filesystem; the guards without the
 * signed configs deny everything; Code Mode without the sandbox is a program
 * that can bypass the tool binding entirely. Assembling them at each call site
 * is how one of them eventually gets left out.
 */

/** SIMULATE when either narrowing says so: a mode composes with the Action Policy and neither can widen the other. */
function composeNarrowing(policy: ReturnType<typeof actionPolicyMode>, mode: ReturnType<typeof approvalModeNarrowing> | null): ReturnType<typeof actionPolicyMode> {
  return call => {
    const narrowed = policy(call);
    return narrowed === "SIMULATE" || mode === null ? narrowed : mode({ actionClass: call.actionClass, requestedMode: narrowed });
  };
}

export interface AgentToolsetOptions {
  /** Explicit interactive authority; an argv-bound bash approval cannot supply this grant. */
  readonly nativeTerminal?: NativeTerminalHostOptions;
  /** Composed with the workspace's trusted `.amc/hooks.json` command hooks (SH-EXT-01) inside this function. */
  readonly extensionHooks?: NativeHookRuntime;
  readonly workspace: string;
  /** HP-36 third review: passed to the pipeline as the file tools' boundary (an eval attempt's folder). */
  readonly fileBoundary?: FileBoundary;
  readonly agentId: string;
  /** Immutable reviewed tool scope, enforced on the execution guard's exact signed snapshot. */
  readonly expectedToolsDigest?: string;
  /** Optional exact names within the reviewed signed scope, independent of the model's instructions. */
  readonly toolNames?: readonly string[];
  readonly journalAllCalls?: true;
  /** Reviewed implementations mounted by this caller after composition; never inferred from arbitrary policy names. */
  readonly additionalCapabilities?: readonly NativeToolCapability[];
  /** Tools that a person chose for this chat beside its fixed list. Each one must also stand in additionalCapabilities. */
  readonly chosenBesideList?: readonly string[];
  /** `code` collapses every direct call onto `run_code`. */
  readonly mode?: "native" | "code";
  /** Values scrubbed from tool output, e.g. a live lease. */
  readonly scrubValues?: readonly string[];
  /**
   * A signed lease the composer minted for this runtime (P1-67: a Studio native task). Under a compiled plan whose
   * `identity-binding` requires a lease (L0-IDN-01) every call binds it; otherwise it is unused. Scrubbed from output.
   */
  readonly leaseToken?: string;
  /** Explicit operator acceptance of an unconfined macOS shell (P0-06); ignored on Linux and refused elsewhere. */
  readonly unconfinedShell?: ExplicitShellOptIn;
  readonly commandLimits?: CommandLimits | undefined;
  /** Set only for a delegated child: the parent's decision (null when unknown), which the child can never widen. */
  readonly parentShell?: NativeShellReadiness | null;
  /**
   * The operator's approval mode (SH-SANDBOX-04). Only `plan` changes the toolset: every EXECUTE outside READ_ONLY
   * enters as SIMULATE, composed with the signed Action Policy's own narrowing (never wider than either). A delegated
   * child is composed under its parent's mode.
   */
  readonly approvalMode?: ApprovalMode;
  /** HP-25: a delegated child's definition names the only skills its `skill.load` offers. */
  readonly skillAllow?: readonly string[];
  /**
   * Enables the `delegate` tool (P6.1a).
   *
   * Absent means an agent that cannot delegate, which is the default: delegation
   * is a capability a caller grants, not one every toolset has. It carries the
   * caller's `DelegationIdentity` because depth cannot be read from `agentId` —
   * every run in a chain shares `governedAs` by design.
   */
  readonly subagents?: SubagentCapability;
  /**
   * Set only for a delegated child: its run id, its place in the chain and its scope, recorded in every authorization
   * record (P1-02) and rechecked there. A call outside `allowedActionClasses` is denied `scope_widened`.
   */
  readonly delegation?: {
    readonly runAs: string;
    readonly depth: number;
    /** The signed delegation packet that authorized this child. */
    readonly parentExecutionId: string | null;
    readonly allowedActionClasses?: readonly ActionClass[];
  };
  /** Human answerer for `ask_user` (P1-43). Absent: every ask_user call refuses. */
  readonly askUser?: AskUserAnswerer;
  /** The form of `ask_user` that ends the answer (./handOver.ts). */
  readonly questions?: HandOver["tool"];
  /** Current goal progress supplied by the owning scheduled run. Absent means unavailable. */
  readonly getGoal?: () => unknown;
  /** Search provider for `web_search` (P1-43). Absent: the service of the signed .amc/ais.yaml, and without one every call is denied. */
  readonly webSearchProvider?: WebSearchProvider;
  /** Skill roots `skill.load` advertises and loads from. Defaults to the workspace's own `.amc/skills`. */
  readonly skillRoots?: readonly string[];
  /** Plan mode (SH-LOOP-04): narrow the registry to READ_ONLY before any call. The names withheld are `planModeWithheld`. */
  readonly planMode?: boolean | "read";
  /**
   * The session tool evidence belongs to. REQUIRED, and deliberately so. This used to default to `toolset-${agentId}`, a session nothing ever
   * created -- so any run that actually called a tool wrote rows referencing a
   * session with no row of its own, and `verifyLedgerIntegrity` reported
   * "references missing session". The default looked reasonable at every call
   * site and was wrong at all of them, which is why there is no longer one: a
   * caller that cannot name the session its tools are running for does not know
   * what it is recording.
   */
  readonly sessionId: string;
  /**
   * The live session writer, when the caller has one.
   *
   * Supplied, tool evidence joins the session SPINE and the session stays
   * anchorable. It is required for an owned native session: the raw ledger
   * correctly refuses unfenced writes to that session. Without a native
   * session, legacy callers can still record through the raw ledger; those
   * rows do not establish an anchorable native session.
   *
   * Optional rather than required because a toolset is legitimately built
   * without a session in tests and in the code-mode confinement probes, and a
   * required parameter there would be a session invented to satisfy a signature.
   */
  readonly recorder?: {
    recordProjectedEvidence(row: {
      readonly eventType: "audit" | "metric" | "stdout";
      readonly payload: string;
      readonly meta: Record<string, unknown>;
    }): unknown;
    /** Throws when the writer can no longer append (e.g. closed); checked before every tool body (P1-78). */
    assertWritable?(): void;
    /** HP-06: keeps a file's prior bytes as an encrypted spill object; absent, the file tools keep none. */
    retainFileCheckpoint?: FileCheckpointWriter["retainFileCheckpoint"];
    readEvents?: FileCheckpointWriter["readEvents"];
    retainOversizeInput?: FullCaptureWriter["retainOversizeInput"]; // HL-20: bash keeps a call's whole output past the cap; absent, none
  };
}

export interface AgentToolset {
  readonly seam: AgentToolSeam;
  readonly registry: ToolRegistry;
  readonly pipeline: ToolPipeline;
  /** The commands that run on in the background, for the person of the chat. */
  readonly background: PersonBackground;
  readonly readiness: ToolsetReadiness;
  /** The tool names plan mode withheld at construction, or null when the toolset is not in plan mode. */
  readonly planModeWithheld: readonly string[] | null;
  /**
   * Release the evidence handle this toolset holds.
   *
   * Explicit rather than implicit: the recorder keeps one ledger open for the
   * run, and a caller that forgot to close would leak a SQLite handle per
   * agent. Safe to call more than once.
   */
  hasOwnedWork(): boolean;
  shutdown(): Promise<boolean>;
  close(): void | Promise<void>;
  /**
   * Define the delegation tools over a capability composed after construction (the CLI root gets its capability from
   * the kernel once the session exists). A child toolset passes `subagents` instead; both define the same tools.
   */
  grantSubagents(capability: SubagentCapability): void;
  /** Writes one audit row to this session's evidence; throws when it cannot. MCP stdio restarts record through it. */
  readonly recordAudit?: (receipt: Record<string, unknown>) => string | null;
  /** HP-29: the session's skill guard; every load path checks a skill against it at use. */
  readonly skillGuard?: SkillSessionGuard;
  /** HP-29: record a person's `/name` load (written with the next model request, or at once with `now`). */
  recordSkillLoad?(skill: GovernedSkill, now?: "now", nameAlone?: boolean): void;
  /** The composed `ask_user` answerer and the current session; absent when no human is reachable. MCP elicitation asks through it. */
  readonly humanQuestion?: { readonly answerer: AskUserAnswerer; sessionId(): string };
}

export function agentToolset(options: AgentToolsetOptions): AgentToolset {
  if (options.expectedToolsDigest !== undefined && !/^[a-f0-9]{64}$/.test(options.expectedToolsDigest)) throw new Error("Invalid native tool policy digest pin.");
  // `agentId` KEYS BUDGETS AND GUARD SCOPES. `budgetForAgent` falls back to the
  // `default` limits for an unknown id while usage is counted per id, and
  // `ToolRegistry` resolves guard scopes with `scopes.get(execution.agentId)` —
  // and scopes are where guards NARROW. So an unfamiliar id here means a full
  // unspent budget and none of the parent's restrictions.
  //
  // For a delegated child this must be `DelegationIdentity.governedAs` — the
  // ROOT's id — never the child's own `runAs`. See src/agent/subagentSpawn.ts
  // and src/agent/delegationIdentity.ts. Passing `runAs` reads more natural and
  // is the escape; tests/subagentSpawn.test.ts turns red if it happens.
  const { workspace, agentId } = options;
  const toolNames = options.toolNames === undefined ? undefined : toolNamesSchema.parse(options.toolNames);
  if (toolNames && !matchesToolSelection(workspace, loadVerifiedToolsConfigSnapshot(workspace), options.expectedToolsDigest, toolNames))
    throw new Error("Choose tools from the reviewed signed workspace policy before starting this task.");
  // The workspace's trusted command hooks ride every toolset built here: root, delegated child and ACP/SDK session alike.
  // HP-28: each command-hook run leaves a row in this session (recordAudit is declared below and read only when a hook runs).
  const extensionHooks = workspaceNativeHooks(workspace, () => options.sessionId, options.extensionHooks, { record: row => recordAudit(row), recordClosed: row => recorder?.recordProjectedEvidence(row), delegated: options.delegation !== undefined });
  // HP-22: a floor that turns the folder's hooks off says so once, on the terminal and in the session's first receipt pass.
  const hooksSkipped = managedSkippedWorkspaceHooks(workspace);
  if (hooksSkipped !== null) process.stderr.write(`${hooksSkipped}\n`);
  let hooksSkippedRecorded = hooksSkipped === null;
  // P1-12: an active compiled plan makes this a regulated profile. One that does not verify refuses the session.
  let compiled: ReturnType<typeof loadActiveCompiledPolicy>;
  try {
    compiled = loadActiveCompiledPolicy(workspace);
  } catch (error) {
    // P0-57: a misplaced checkpoint root is its own refusal; restoring .amc/control-plan/ would not fix it.
    if (error instanceof ControlCheckpointRootInWorkspaceError) throw error;
    throw new Error(`Refusing to start: the active compiled policy cannot be verified (${error instanceof Error ? error.message : String(error)}). Restore .amc/control-plan/ from backup, or recompile and reactivate with amc catalog compile --activate (docs/catalog/COMPILER.md)`);
  }
  // SH-SANDBOX-04: under a compiled policy every class in approvalRequiredFor needs a signed approval. A mode that leaves
  // such a class unasked (accept-edits with WRITE_LOW) could only deny every call in it as approval_missing; refuse by name.
  if (options.approvalMode !== undefined) {
    const gated = approvalModeGatedClasses(options.approvalMode);
    const unasked = gated === null ? [] : [...compiledApprovalClasses(compiled)].filter(actionClass => !gated.has(actionClass as ActionClass)).sort();
    if (unasked.length > 0) {
      throw new Error(`--approval-mode ${options.approvalMode} leaves ${unasked.join(", ")} unasked, but the active compiled policy requires a signed approval for `
        + `${unasked.length === 1 ? "it" : "them"}; use default or untrusted, or --approve-tools`);
    }
  }
  // P1-67: bound only when the pinned plan's identity-binding requires a lease (L0-IDN-01); otherwise records bind as before.
  const leaseToken = planRequiresAgentLease(compiled) ? options.leaseToken : undefined;
  const scrubValues = [...(options.scrubValues ?? []), ...(options.leaseToken ? [options.leaseToken] : [])];
  let ledgerHandle: ReturnType<typeof openLedger> | null = null;
  // Opened on the first journaled call (P1-03), which also recovers what crashed runs left. One that cannot open denies that call `journal_unavailable` and is tried again on the next.
  let journal: ActionJournal | null = null;
  const readiness = checkToolsetReadiness(workspace, { ...(toolNames ? { toolNames } : {}), additionalCapabilities: [
    ...(options.additionalCapabilities ?? []), ...(options.subagents ? NATIVE_DELEGATION_CAPABILITIES : [])
  ], ...(options.unconfinedShell === undefined ? {} : { unconfinedShell: options.unconfinedShell }),
  ...(options.parentShell === undefined ? {} : { parentShell: options.parentShell }) });
  const registry = new ToolRegistry();
  if (toolNames) registry.restrict({ allow: new Set([...toolNames, ...(options.chosenBesideList ?? []).filter(name => (options.additionalCapabilities ?? []).some(one => one.name === name))]) }); // for the registry's lifetime: late registrations must obey it too
  let pipeline!: ToolPipeline;
  const background = composeNativeBackground({ workspace, sessionId: () => options.sessionId,
    pipeline: () => pipeline, confinedShell: () => readiness.shell.decision === "confined",
    ...(options.nativeTerminal === undefined ? {} : { nativeTerminal: options.nativeTerminal }) });
  const nativeIdentities = new Map([...NATIVE_BUILTIN_CAPABILITIES, ...NATIVE_DELEGATION_CAPABILITIES]
    .map(capability => [capability.name, capability]));

  const ledger = new ReadBeforeEditLedger(), recorder = options.recorder, care = chatCare(workspace, () => recorder?.readEvents?.() ?? null);
  let stepScope: { turn: number; step: number; signal: AbortSignal;
    offer?: { canonicalNames: ReadonlySet<string>; wireNames: ReadonlySet<string>; digest: string } } | undefined;
  const stepEvidence = (owner: { sessionId: string; turn: number; step: number; callId: string }, toolName: string, offered: boolean) => {
    const scope = stepScope;
    if (!recorder || !scope?.offer || scope.signal.aborted || owner.sessionId !== options.sessionId
      || scope.turn !== owner.turn || scope.step !== owner.step
      || (offered ? !scope.offer.canonicalNames.has(toolName) : scope.offer.wireNames.has(toolName))) return null;
    return { auditType: offered ? "NATIVE_STEP_TOOL_ADMITTED" : "NATIVE_STEP_TOOL_REFUSED", agentId,
      turn: owner.turn, step: owner.step, callId: owner.callId, toolName, schemaDigest: scope.offer.digest, offered };
  };
  // HP-29: skill.load, the session's skill guard (baseline checked at use, after each step and at close) and the
  // file-tool write marks (a write under a skill root marks that skill for a person's review first).
  const skills = composeToolsetSkills({ workspace, sessionId: () => options.sessionId, skillRoots: options.skillRoots ?? workspaceSkillRoots(workspace),
    delegated: options.delegation !== undefined, record: (execution, receipt) => recordNative(execution, receipt), touched: { workspace, paths: () => ledger.touchedPaths() },
    narrow: skill => applySkillToolRestriction(registry, { ok: true, prompt: "", contextPlugins: [], loaded: skill, disallowedTools: skill.disallowedTools ?? [] }, agentId),
    ...(options.skillAllow === undefined ? {} : { allow: options.skillAllow }), events: () => options.recorder?.readEvents?.() ?? [] });
  // HP-35: the skill roots, offered skills and shell decision the harness record names, and its per-step re-check.
  const harness = composeToolsetHarness({ workspace, sessionId: () => options.sessionId, skillRoots: options.skillRoots ?? workspaceSkillRoots(workspace),
    offered: skills.offered, shell: { decision: readiness.shell.decision, optInSource: readiness.shell.optInSource },
    session: () => (recorder?.readEvents === undefined ? null : { readEvents: () => recorder.readEvents!(), recordProjectedEvidence: row => recordAudit(row.meta) }) });
  const checkpoint = skills.wrapCheckpoint(fileCheckpoints(() => recorder?.retainFileCheckpoint === undefined ? null : recorder as FileCheckpointWriter));
  for (const tool of fsTools({ ledger, checkpoint })) registry.define(tool);
  registry.define(applyPatchTool({ ledger, checkpoint }));
  registry.define(lsTool());
  for (const tool of searchTools()) registry.define(tool);
  const admittedCatalog = (scope: string, snapshot = loadVerifiedToolsConfigSnapshot(workspace), strict = true) => {
    if (scope !== agentId) throw new ToolLoadoutError("UNAUTHORIZED");
    if (!snapshot.signatureValid || !snapshot.config || (options.expectedToolsDigest !== undefined
      && !listFits(workspace, options.expectedToolsDigest, snapshot))) {
      registry.synchronizeLoadout(scope, `unavailable:${options.sessionId}`);
      if (strict) throw new ToolLoadoutError("CATALOG_UNAVAILABLE");
      return [];
    }
    const selected = new Map(selectSupportedNativeTools(snapshot, [
      ...NATIVE_DELEGATION_CAPABILITIES, ...(options.additionalCapabilities ?? [])
    ]).map(tool => [tool.name, tool]));
    const visible = registry.visible(scope);
    // Discovery and activation obey the same signed identity and compiled visibility as native schema admission.
    const catalog = registry.catalog(scope).filter(schema => (!compiled || compiledPolicyShows(compiled, schema.name))
      && selected.has(schema.name) && selected.get(schema.name)!.actionClass === visible.get(schema.name)?.actionClass)
      .sort((a, b) => a.name.localeCompare(b.name));
    const identity = sha256Hex(canonicalize({ sessionId: options.sessionId, policyDigest: snapshot.digestSha256, catalogDigest: registry.catalogDigest(scope) }));
    registry.synchronizeLoadout(scope, identity);
    return catalog;
  };
  registry.define(toolSearchTool({
    catalog: scope => admittedCatalog(scope),
    discovered: (scope, schemas) => { admittedCatalog(scope); registry.rememberDiscovery(scope, schemas); },
    activate: (execution, request) => {
      const catalog = admittedCatalog(execution.agentId);
      if (!catalog.some(schema => schema.name === request.name
        && sha256Hex(canonicalize(schema.parameters)) === request.schemaDigestSha256)) {
        throw new ToolLoadoutError(catalog.some(schema => schema.name === request.name) ? "STALE_ACTIVATION" : "UNAUTHORIZED");
      }
      const catalogDigestSha256 = sha256Hex(canonicalize(catalog));
      return registry.activate(execution.agentId, request, activation => {
        const evidenceRef = recordAudit({ schemaVersion: "2026-09-08", auditType: "NATIVE_TOOL_ACTIVATED",
          sessionId: options.sessionId, agentId: execution.agentId, toolName: activation.name,
          schemaDigestSha256: activation.schemaDigestSha256, catalogDigestSha256, loadoutRevision: activation.revision,
          callId: execution.callId, publication: "prepared" });
        // A writer callback cannot change session, signed scope or catalog while committing this activation.
        admittedCatalog(execution.agentId);
        if (!evidenceRef) throw new ToolLoadoutError("EVIDENCE_UNAVAILABLE");
        return evidenceRef;
      }, execution.signal);
    }
  }));
  // Use the actual native session writer. An owned session refuses raw
  // ledger appends; a receipt write failure also prevents tool success.
  // Returns the row's evidence event id when the writer reports one.
  // Without a writer, rows go to the raw ledger only into a session it holds open (P1-78): never an unverifiable row.
  const rawLedger = (): ReturnType<typeof openLedger> => {
    ledgerHandle ??= openLedger(workspace, writerStore());
    const session = ledgerHandle.getSessionById(options.sessionId);
    if (!session || session.ended_ts !== null) throw new UnverifiableToolEvidence(options.sessionId, session ? "sealed" : "missing");
    return ledgerHandle;
  };
  // Never swallowed (P1-78): the first failed write latches, and every later call is refused before its body.
  let lostRow: UnverifiableToolEvidence | null = null;
  const writeEvidence = <T>(write: () => T): T => {
    if (lostRow) throw lostRow;
    try {
      return write();
    } catch (error) {
      lostRow = error instanceof UnverifiableToolEvidence ? error : new UnverifiableToolEvidence(options.sessionId, "write_failed", error);
      throw lostRow;
    }
  };
  /** Before any tool body: the rows this call will write can be written verifiably now. */
  const assertEvidenceWritable = (): void => {
    if (lostRow) throw lostRow;
    if (!options.recorder) {
      rawLedger();
      return;
    }
    try {
      options.recorder.assertWritable?.();
    } catch (error) {
      throw new UnverifiableToolEvidence(options.sessionId, "writer_unusable", error);
    }
  };
  const appendAudit = (receipt: Record<string, unknown>): string | null => {
    const row = { eventType: "audit" as const, payload: JSON.stringify(receipt), meta: receipt };
    if (!options.recorder) return rawLedger().appendEvidence({ sessionId: options.sessionId, runtime: "amc", ...row, payloadExt: "json" });
    const ref = options.recorder.recordProjectedEvidence(row) as { readonly eventId?: unknown } | null | undefined;
    return typeof ref?.eventId === "string" ? ref.eventId : null;
  };
  const recordAudit = (receipt: Record<string, unknown>): string | null => writeEvidence(() => appendAudit(receipt));
  const ruleTargets = ruleTargetLog({ workspace, sessionId: () => options.sessionId, append: appendAudit }); // HL-04: commands and hosts read once, here; non-latching
  // P1-12: one effective-policy receipt per session and guard set, written before the session's first governed
  // call (the CLI binds its writer after composing). A receipt that cannot be written denies the call.
  let receipt: { readonly key: string; readonly ref: string } | null = null;
  const ensureReceipt = (guardLabels: readonly string[]): string => {
    const sessionId = options.sessionId;
    // HP-22: the floor's digest is in the key, so a floor installed or changed mid-session writes a new receipt.
    const managedFloor = managedFloorEvidence(loadManagedState());
    const key = `${sessionId}\0${guardLabels.join(",")}\0${managedFloor?.sha256 ?? "none"}`;
    if (receipt?.key !== key) {
      // Named only when the pipeline's own verifier accepts the lease now; every call still verifies it again.
      const lease = leaseToken === undefined ? null : checkLease({ workspace, agentId }, leaseToken);
      const leaseId = lease !== null && !("ok" in lease) ? lease.payload.leaseId : null;
      receipt = { key, ref: writeEffectivePolicyReceipt({ workspace, sessionId, agentId, policy: compiled, guardLabels, leaseId, managedFloor, record: recordAudit }).evidenceRef };
    }
    return receipt.ref;
  };
  // Refused means no `bash` at all: a guessed call is an unknown tool, never an unconfined one.
  const shell = readiness.shell;
  const cleanupScope = { method: "process-group", boundary: "processes-outside-group-undetected" };
  const cleanupCall = (execution: ToolExecution, namespace: boolean) => ({ callId: execution.callId, sessionId: options.sessionId,
    ...cleanupScope, ...(namespace ? { boundary: "linux-pid-namespace" } : {}) });
  const shellCleanup = new Map<ShellProcessCleanup, ReturnType<typeof cleanupCall>>();
  const activeShells = new Map<ToolExecution, Promise<unknown>>();
  const onShellRun = (execution: ToolExecution, result: Promise<unknown>): void => {
    if (background.beganShell(execution)) return;
    activeShells.set(execution, result);
    const settled = (): void => { activeShells.delete(execution); };
    void result.then(settled, settled);
  };
  const writeCleanup = (cleanup: Pick<ShellProcessCleanup, "count" | "requested">, call: ReturnType<typeof cleanupCall>,
    groupExitProven: boolean, phase: "call" | "turn" | "session-close", turn?: number): void => {
    recordAudit({ schemaVersion: "2026-11-25", auditType: "NATIVE_SHELL_PROCESS_CLEANUP", phase, ...call,
      ...(turn === undefined ? {} : { turn }), count: cleanup.count, stopRequested: cleanup.requested, groupExitProven,
      outcome: groupExitProven && cleanup.requested ? "terminated" : "could-not-determine" });
  };
  const recordCleanup = (execution: ToolExecution, cleanup: ShellProcessCleanup, proven: boolean, namespace = false): void => {
    const call = cleanupCall(execution, namespace);
    if (!proven) shellCleanup.set(cleanup, call);
    writeCleanup(cleanup, call, proven, "call", execution.ownerStep?.turn);
  };
  const recheckShellCleanup = async (phase: "turn" | "session-close", turn?: number): Promise<boolean> => {
    if (activeShells.size) {
      // An abandoned foreground body can still be finishing the bounded runner teardown.
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<void>(resolve => { timeout = setTimeout(resolve, 4_000); });
      await Promise.race([Promise.allSettled(activeShells.values()), deadline]);
      clearTimeout(timeout);
      for (const execution of activeShells.keys()) {
        writeCleanup({ count: null, requested: false }, cleanupCall(execution, false), false, phase, turn);
      }
    }
    for (const [cleanup, call] of shellCleanup) {
      const gone = cleanup.groupGone();
      writeCleanup(cleanup, call, gone, phase, turn);
      if (gone) shellCleanup.delete(cleanup);
    }
    return activeShells.size === 0 && shellCleanup.size === 0;
  };
  let unconfinedEnabledRecorded = false;
  // Once per composition, lazily: the CLI binds its session writer after composing.
  const recordUnconfinedEnabled = (): void => {
    if (shell.decision !== "unconfined-opt-in" || unconfinedEnabledRecorded) return;
    recordAudit({ schemaVersion: "2026-09-08", auditType: "NATIVE_SHELL_UNCONFINED_ENABLED", platform: process.platform,
      optInSource: shell.optInSource, sessionId: options.sessionId });
    unconfinedEnabledRecorded = true;
  };
  const fullCapture = fullCaptures({ workspace, sessionId: () => options.sessionId, skip: execution => background.ownsShell(execution), writer: () => recorder?.retainOversizeInput === undefined ? null : recorder as FullCaptureWriter });
  if (shell.decision === "confined") registry.define(createNativeSandboxBash({
    workspace,
    scrubValues, fullCapture, hasJobs: background.offered, limits: options.commandLimits, closesSites: care.closesSites,
    onRun: onShellRun,
    // The per-call refusal stays: availability at composition is a prerequisite, not proof.
    onOutput: (execution, _stream, text) => background.outputShell(execution, text),
    record: (execution, outcome) => {
      background.captureShell(execution, outcome);
      const namespace = outcome.confined && outcome.backend === "bwrap";
      if (outcome.leftoverCleanup) recordCleanup(execution, outcome.leftoverCleanup, outcome.treeExitProven === true, namespace);
      return recordAudit({
      schemaVersion: "2026-09-08", auditType: "NATIVE_SHELL_CONFINEMENT", platform: process.platform,
      backend: outcome.backend, confined: outcome.confined, failure: outcome.failure,
      // A remote host's isolation and outcome are its own report (remote.outcome); the row never reads them as AMC-observed.
      enforcementLevel: outcome.remote ? "claimed-by-host" : outcome.confined ? "enforced" : "none", boundary: shell.boundary,
      writableRoots: outcome.confined ? outcome.writableRoots : [], enforcement: outcome.enforcement ?? null, ...(outcome.remote ? { remote: outcome.remote } : {}),
      exitCode: outcome.exitCode, timedOut: outcome.timedOut, cancelled: outcome.cancelled ?? false,
      treeExitProven: outcome.remote ? false : outcome.treeExitProven ?? false,
      cleanupScope: namespace ? { ...cleanupScope, boundary: "linux-pid-namespace" } : cleanupScope, droppedBytes: outcome.droppedBytes ?? 0,
      agentSuppliedDescription: bashDescription(execution.arguments), callId: execution.callId, rootCallId: execution.rootCallId, token: execution.token
      });
    },
    // Written before the proxy acts on the decision; a failed write denies the connection.
    recordEgress: (execution, row) => recordAudit({
      schemaVersion: "2026-09-08", auditType: "NATIVE_SHELL_EGRESS", platform: process.platform, boundary: shell.boundary, ...row,
      callId: execution.callId, rootCallId: execution.rootCallId, token: execution.token
    })
  }));
  if (shell.decision === "unconfined-opt-in") {
    process.stderr.write(`${shell.reason}\n`);
    const unconfined = bashTool({ scrubValues, recordCleanup, onRun: onShellRun, fullCapture, limits: options.commandLimits });
    registry.define({ ...unconfined, body: execution => {
      // HP-22: a floor installed or changed mid-session takes the unconfined shell away at the next call.
      const floor = managedUnconfinedShellRefusal(loadManagedState());
      if (floor !== null) throw new Error(floor);
      // Recorded before the command runs, so no unconfined execution goes unreceipted.
      if (execution.effectiveMode !== "SIMULATE") {
        recordUnconfinedEnabled();
        recordAudit({ schemaVersion: "2026-09-08", auditType: "NATIVE_SHELL_CONFINEMENT", platform: process.platform,
          backend: "none", confined: false, enforcementLevel: "none", optInSource: shell.optInSource, cleanupScope,
          agentSuppliedDescription: bashDescription(execution.arguments), callId: execution.callId, rootCallId: execution.rootCallId, token: execution.token });
      }
      return unconfined.body(execution);
    } });
  }
  // P1-43 (AMC-1549): registered, and denied until a signed tools policy lists
  // them. Their receipts take the shell receipts' path (recordAudit); a failed
  // write fails the call. Who, where and which call come from the execution and
  // the session read per call, never from the tool.
  const recordNative: NativeReceiptRecorder = (execution, receipt) => recordAudit({
    schemaVersion: "2026-10-07", ...receipt, tool: execution.name, sessionId: options.sessionId, agentId: execution.agentId,
    callId: execution.callId, rootCallId: execution.rootCallId, token: execution.token
  });
  // The session getter is rebound by fork/resume after construction, so these
  // read it per call rather than capturing it now.
  const currentSessionId = (): string => options.sessionId;
  for (const tool of [sessionSpillReadTool({ workspace, agentId, sessionId: currentSessionId }), ...sessionSpillQueryTools({ workspace, agentId, sessionId: currentSessionId })]) registry.define(tool);
  registry.define(webFetchTool({ record: recordNative }));
  const webSearchProvider = options.webSearchProvider ?? searchForAgents(workspace);
  registry.define(webSearchTool({ record: recordNative, ...(webSearchProvider ? { provider: webSearchProvider } : {}) }));
  registry.define(options.questions && recorder ? options.questions(row => recorder.recordProjectedEvidence(row)) : askUserTool({ sessionId: currentSessionId, record: recordNative, ...(options.askUser ? { needs: [...(commandsOff(workspace) ? ["command"] as const : []), "page"] as const } : {}), ...(options.askUser ? { answerer: options.askUser } : {}) }));
  registry.define(todoTool({ sessionId: currentSessionId, record: recordNative }));
  registry.define(planTool({ sessionId: currentSessionId, record: recordNative }));
  // HP-26: denied until the signed tools policy lists them; the agent's requests are sub-calls through this pipeline.
  registry.define(acpDelegateTool({ record: recordNative, dispatch: input => pipeline.execute(input) }));
  registry.define(acpDelegatePermissionTool());
  registry.define(skills.tool);
  registry.define(goalTool(options.getGoal));
  for (const tool of [memorySearchTool(workspace, agentId), lookTool(workspace, agentId), ...folderTools(workspace, agentId)]) registry.define(tool);
  for (const tool of background.tools) registry.define(tool);
  // Kept-open delegates (SH-ORCH-05) belong to this toolset: shutdown releases them before the session is sealed.
  // `keepOpen` is admitted only while the model is offered `delegate_continue`, by the checks `schemas()` applies.
  const delegates = openDelegates(() => {
    const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
    return (options.expectedToolsDigest === undefined || listFits(workspace, options.expectedToolsDigest, snapshot))
      && (!compiled || compiledPolicyShows(compiled, "delegate_continue"))
      && selectSupportedNativeTools(snapshot, NATIVE_DELEGATION_CAPABILITIES).some(tool => tool.name === "delegate_continue")
      && registry.visible(agentId).get("delegate_continue")?.actionClass === nativeIdentities.get("delegate_continue")?.actionClass;
  });
  const grantSubagents = (granted: SubagentCapability): void => {
    // From one capability. `delegate` is one child; `workflow` is a declared
    // plan of them; `delegate_continue` reaches a child `delegate` kept open.
    // Each is still gated a second time by the operator's signed allowlist, and
    // separately -- permitting one does not permit another, because their
    // fan-out and lifetime differ.
    const capability = hookedSubagentCapability(granted, extensionHooks); // HP-28 SubagentStart/SubagentStop
    registry.define(delegateTool(capability, delegates));
    registry.define(workflowTool(capability));
    if (capability.continuable === true) registry.define(delegateContinueTool(delegates));
  };
  if (options.subagents !== undefined) grantSubagents(options.subagents);

  // Order is a reporting choice, not a semantic one: guards cannot allow, so
  // whichever denies first is simply the one named. Policy engines come before
  // the allowlist so a denial reads as "the firewall stopped this" rather than
  // "this tool is not listed", which is the more actionable of two true answers.
  // The compiled policy goes first so its receipt exists before any guard decides.
  // P1-10F: one verified read of tools.yaml per guard pass. The compiled-policy guard runs first in every pass and starts
  // it; the plan's tools.yaml pin, egress, the allowlist and the native identity all decide from those same bytes.
  let passTools: VerifiedToolsConfigSnapshot | null = null;
  const toolsThisPass = (): VerifiedToolsConfigSnapshot => (passTools ??= loadVerifiedToolsConfigSnapshot(workspace));
  const policyGuard = compiledPolicyGuard(workspace, compiled, toolsThisPass);
  registry.guard("compiled-policy", execution => {
    passTools = null;
    try {
      assertEvidenceWritable();
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    try {
      ensureReceipt(registry.guardLabelsFor(execution));
      if (!hooksSkippedRecorded) { recordAudit({ schemaVersion: "2026-11-24", auditType: "MANAGED_FLOOR_HOOKS_SKIPPED", reason: hooksSkipped, sessionId: options.sessionId }); hooksSkippedRecorded = true; }
    } catch (error) {
      return `effective-policy receipt could not be recorded: ${error instanceof Error ? error.message : String(error)}`;
    }
    return policyGuard(execution);
  });
  // HP-22: after compiled-policy, so its receipt (which names the floor) exists before the floor denies anything.
  registry.guard("managed-floor", managedFloorGuard(toolsThisPass));
  registry.guard("agent-rules", agentRulesGuard);
  registry.guard("prompt-injection", promptInjectionGuard());
  registry.guard("runtime-firewall", runtimeFirewallGuard(workspace));
  // CLI binds the native writer after constructing the toolset; forks can
  // replace it. Resolve the current session only when the guard executes.
  registry.guard("budgets", execution => budgetGuard(workspace, options.sessionId)(execution));
  // AXR-02: the governor's signed Action Policy, as ToolHub decides it; not configured, it does not apply. After the
  // budgets guard, so an exhausted budget is named by it; its SIMULATE downgrade is applied at entry (narrowMode).
  registry.guard("action-policy", actionPolicyGuard(workspace));
  if (extensionHooks) registry.guard("native-extensions", extensionHooks.guard);
  // Both host checks read the declared origin of the search provider, never a url the model passes. Without one, network-egress denies it.
  const governedArguments = (execution: ToolExecution): Readonly<Record<string, unknown>> =>
    execution.name === "web_search" ? { ...execution.arguments, url: webSearchProvider?.origin } : governedToolArguments(execution);
  registry.guard("network-egress", networkEgressGuard(workspace, governedArguments, toolsThisPass));
  registry.guard("tool-allowlist", toolhubAllowlistGuard(workspace, execution => registry.visible(execution.agentId).get(execution.name),
    options.expectedToolsDigest, governedArguments, toolsThisPass));
  registry.guard("write-content", writeContentGuard(toolsThisPass)); // HL-06: tools.contentGuard, from the same snapshot
  registry.guard("native-tool-identity", execution => {
    const identity = nativeIdentities.get(execution.name);
    if (!identity) return undefined; // Late reviewed extensions retain their own mount and policy guards.
    const selected = selectSupportedNativeTools(toolsThisPass(), NATIVE_DELEGATION_CAPABILITIES);
    return execution.actionClass === callActionClass(execution.name, identity.actionClass, execution.arguments) && selected.some(tool => tool.name === execution.name)
      ? undefined : "native tool is absent or its signed action class/context does not match the implementation";
  });

  const facts = compiled ? compiledPolicyFacts(compiled) : null;
  pipeline = new ToolPipeline({
    // A call that the organisation floor (HP-22) or the agent's own rules deny never reaches a hook, so no hook sees its arguments.
    prepareGuards: extensionHooks === undefined ? undefined
      : execution => (managedFloorGuard(() => loadVerifiedToolsConfigSnapshot(workspace))(execution) ?? agentRulesGuard(execution)) === undefined ? extensionHooks.prepare(execution) : Promise.resolve(),
    beforeAsk: async (execution, gated) => {
      const reason = unreadEdit(execution, ledger);
      if (reason) return { stage: "guard", guardLabel: "read-before-edit", reason };
      return extensionHooks?.permissionRequest ? permissionHookDenial(extensionHooks, execution, gated) : null;
    },
    ...(extensionHooks?.permissionRequest === undefined ? {} : {
      permissionHooksFor: (toolName: string) => extensionHooks.handles?.("PermissionRequest", toolName) === true }),
    registry,
    workspace,
    ...(options.fileBoundary === undefined ? {} : { fileBoundary: options.fileBoundary }),
    ...(options.mode ? { mode: options.mode } : {}),
    journal: () => (journal ??= openActionJournal(workspace)),
    // Redact secrets and the person's own words, and tell callers when policy downgraded execution to simulation.
    filters: [chatOutputFilter, simulationNotice(workspace, options.approvalMode === undefined ? null : `approval mode ${options.approvalMode} runs it as SIMULATE`)],
    narrowMode: composeNarrowing(actionPolicyMode(workspace), options.approvalMode === undefined ? null : approvalModeNarrowing(options.approvalMode)),
    // Under a compiled policy every call is bound to a record, and its approval classes need a signed approval.
    ...(compiled ? { authorizeClasses: new Set<string>(ACTION_CLASSES), boundApprovalRequiredFor: compiledApprovalClasses(compiled) }
      // All detached calls and every approval-bound class require a journal entry.
      : { authorizeClasses: () => new Set<string>([...(options.journalAllCalls ? ACTION_CLASSES : DEFAULT_AUTHORIZE_CLASSES), ...executeOnApprovalClasses(workspace),
        ...(options.approvalMode !== undefined && ["default", "untrusted", "refuse"].includes(options.approvalMode) ? ["WRITE_LOW"] : [])]) }),
    // Read per call: the CLI binds its session writer after composing.
    managedApproval: managedApprovalFor(workspace), asksAgain: care.asksAgain,
    authorizationContext: () => {
      let evidenceRefs: string[] = [];
      try {
        evidenceRefs = [ensureReceipt(registry.guardLabelsFor({ agentId } as ToolExecution))];
      } catch {
        // Not swallowed: the compiled-policy guard retries the write and denies the call with the reason.
      }
      return { sessionId: options.sessionId, evidenceRefs, ...(facts ? { compiledPolicy: facts } : {}), ...(leaseToken === undefined ? {} : { leaseToken }),
        ...(options.delegation === undefined ? {} : { runAs: options.delegation.runAs, delegation: options.delegation }) };
    },
    // Enforcement that leaves no trace is advisory again at the only moment
    // that matters. Every governed call — allowed, denied or failed — lands in
    // the signed spine.
    // No try/catch here: `ToolPipeline` owns the guarantee that a failing
    // recorder cannot break a call, which is where it can actually be tested.
    record: (execution, outcome) => {
      // The guards COMPOSED for this call, not just the one that denied.
      // A permitted call is a receipt that the control evaluated it, which is
      // what the question bank asks for; a denial alone cannot say which
      // controls were in force.
      const evidence = toolEvidenceFor(
        { ...execution, appliedGuards: registry.guardLabelsFor(execution) },
        outcome
      );
      const recorder = options.recorder;
      const step = execution.ownerStep;
      const meta = step && execution.parentToken === null && outcome.ok && outcome.denied === null
        ? stepEvidence(step, execution.name, true) : null;
      if (meta) evidence.push({ eventType: "audit", payload: JSON.stringify(meta), meta });
      // A failure here latches (writeEvidence): the pipeline keeps the call's real outcome, and every later call is refused.
      const committed = writeEvidence(() => {
        if (recorder) {
          // Through the session's own writer, so the rows carry an envelope and
          // sit in the spine they describe. See `recordProjectedEvidence`.
          return evidence.map(row => recorder.recordProjectedEvidence({ eventType: row.eventType, payload: row.payload, meta: row.meta }))[0];
        }
        // One handle for the run, not one per call (opening the ledger costs a third of a governed call); `close()` releases it.
        return rawLedger().appendEvidenceBatch(evidence.map((row) => ({ sessionId: options.sessionId, runtime: "amc" as const,
          eventType: row.eventType, payload: row.payload, payloadExt: "json" as const, meta: row.meta })))[0];
      });
      if (outcome.denied?.stage === "guard") publishNativeConnectorEvidence(workspace, execution.agentId, "GUARD_DENIED", committed,
        { actionClass: execution.actionClass, status: "DENIED" });
      // Counts by type only, never the text; written through the same latching path as the call's own rows.
      const redacted = hiddenInOutput(execution);
      if (redacted !== null) {
        recordAudit({ schemaVersion: "2026-11-07", auditType: "TOOL_OUTPUT_REDACTED", tool: execution.name, actionClass: execution.actionClass,
          counts: redacted, sessionId: options.sessionId, agentId: execution.agentId, callId: execution.callId, rootCallId: execution.rootCallId, token: execution.token });
      }
      ruleTargets.observe(execution, outcome); // HL-04: last, after the call's own rows; never throws
    }
  });

  if (options.mode === "code") {
    registry.defineCodeTransport(runCodeTool({
      pipeline: () => pipeline,
      // Code Mode refuses to run without OS confinement, because a program can
      // bypass the tools binding and the sandbox is the only thing that stops
      // it. Passing the measured answer rather than a hopeful constant.
      confined: () => readiness.confined
    }));
  }

  // HP-08: plan_exit exists only in a plan-mode turn; it records the plan and ends the turn, and changes no mode.
  if (options.planMode === true && recorder !== undefined) registry.define(planExitTool((row) => recorder.recordProjectedEvidence(row)));
  const planModeWithheld = options.planMode ? applyPlanMode(registry) : null;
  const seam = pipelineToolSeam({ registry, pipeline, agentId, answered: background.answered });
  const closeHandles = (): void => { ledgerHandle?.close(); ledgerHandle = null; journal?.close(); journal = null; };
  const hasOwnedWork = (): boolean => activeShells.size > 0 || shellCleanup.size > 0 || background.hasOwnedWork() || delegates.hasOwnedWork();
  // HP-29 review M4: the skill close check runs after delegates and background work have stopped.
  let shutdownResult: Promise<boolean> | undefined;
  const shutdown = (): Promise<boolean> => shutdownResult ??= Promise.all([delegates.closeAll(), background.shutdown()])
    .then(async done => {
      const shellConfirmed = await recheckShellCleanup("session-close");
      skills.close(row => recordAudit(row));
      return shellConfirmed && done.every(Boolean);
    });
  return {
    seam: { ...seam, extensionHooks, shutdown, hasOwnedWork, harness, withhold: closed => { registry.restrict({ deny: new Set(toolsClosedWith(closed)) }); },
      prepareStep: async context => {
        const dispose = await seam.prepareStep!(context);
        const scope = { turn: context.turn, step: context.step, signal: context.signal };
        stepScope = scope;
        return () => {
          if (stepScope === scope) stepScope = undefined;
          dispose();
        };
      },
      recordUnofferedCall: request => {
        const meta = stepEvidence(request, request.toolName, false);
        if (meta) recordAudit(meta);
      },
      recheckShellCleanup: async turn => {
        await recheckShellCleanup("turn", turn);
        if (activeShells.size) throw new Error("Shell cleanup could not settle before the turn ended.");
      },
      hasBackgroundWork: () => background.hasOwnedWork() || shellCleanup.size > 0 || activeShells.size > 0,
      ...(options.expectedToolsDigest === undefined ? {} : { expectedToolsDigest: options.expectedToolsDigest }), schemas: () => {
      recordUnconfinedEnabled();
      skills.afterStep(row => recordAudit(row)); // HP-29: rows wait until the writer is bound; this is the first model request
      harness.recheck(); // HP-35 review M4: a new harness row when the workspace part moved since the last one
      const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
      admittedCatalog(agentId, snapshot, false);
      // The body guard runs after model/approval waits. It cannot stop a newer
      // signed policy from exposing unreviewed schemas to that earlier request.
      // Refuse before model preparation rather than silently switching to no tools.
      if (options.expectedToolsDigest !== undefined && (!snapshot.signatureValid || !snapshot.config
        || !listFits(workspace, options.expectedToolsDigest, snapshot))) {
        throw new Error("The signed workspace tool policy changed or cannot be verified. Review the current scope and start a new pinned native session before another model request.");
      }
      const selected = new Set(selectSupportedNativeTools(snapshot, NATIVE_DELEGATION_CAPABILITIES).map(tool => tool.name));
      // Keep bodies registered for recorded refusals of guessed built-in calls.
      // Visibility still honors registry restrictions, late mounts and run_code.
      // P1-12: the plan pinned at start also hides what its visibleTools omit; the compiled-policy guard still denies them.
      const schemas = seam.schemas()?.filter(schema => (!compiled || compiledPolicyShows(compiled, schema.name)) && (!nativeIdentities.has(schema.name)
        || (selected.has(schema.name) && registry.visible(agentId).get(schema.name)?.actionClass === nativeIdentities.get(schema.name)?.actionClass)));
      if (stepScope && !stepScope.offer && snapshot.signatureValid && snapshot.config) {
        stepScope.offer = { canonicalNames: new Set(schemas?.map(schema => schema.name)),
          wireNames: new Set(schemas?.map(schema => providerToolWireName(schema.name, schema.modelAlias))),
          digest: sha256Hex(canonicalize(schemas ?? [])) };
      }
      return schemas?.length ? schemas : null;
    } },
    registry,
    pipeline,
    background: background.person,
    readiness,
    planModeWithheld,
    recordAudit,
    get skillGuard() { return skills.guard; },
    recordSkillLoad: (skill, now, nameAlone) => { skills.recordSkillLoad(skill, nameAlone); if (now !== undefined) skills.writeWaiting(row => recordAudit(row)); },
    ...(options.askUser ? { humanQuestion: { answerer: options.askUser, sessionId: currentSessionId } } : {}),
    hasOwnedWork,
    shutdown,
    grantSubagents,
    close: (): void | Promise<void> => {
      registry.synchronizeLoadout(agentId, "closed");
      const pending = hasOwnedWork();
      const drain = shutdown();
      if (pending) return drain.then(() => closeHandles(), error => { closeHandles(); throw error; });
      closeHandles();
      void drain.catch(() => undefined);
    }
  };
}
