import { workspaceSelfTrust } from "../trust/trustContext.js";
import type { ApprovalRequestRecord } from "../approvals/approvalChainStore.js";
import { commandArgumentError, commandInputs, toolhubGitWords } from "./commandArguments.js";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { loadTargetProfile } from "../targets/targetProfile.js";
import {
  evaluateActionPermission,
  defaultActionPolicy,
  summarizeGovernorInput,
  type GovernorDecision
} from "../governor/actionPolicyEngine.js";
import { verifiedActionPolicy } from "../governor/actionPolicyStore.js";
import { defaultToolsConfig } from "./toolsSchema.js";
import { toolhubIntentDecisionEvidence } from "../governor/decisionLog.js";
import { type ActionClass, type ExecutionMode } from "../types.js";
import { openLedger } from "../ledger/ledger.js";
import {
  findToolDefinition,
  loadVerifiedToolsConfigSnapshot,
  validateToolRequest
} from "./toolhubValidators.js";
import { redactedEvidenceValue } from "./toolhubReceipts.js";
import {
  buildToolBlastRadiusConsent,
  buildToolExecutedScope,
  validateToolBlastRadiusConsent,
  withToolBlastRadiusDecision,
  type ToolBlastRadiusConsent,
  type ToolBlastRadiusReviewerDecision
} from "./blastRadiusConsent.js";
import { ToolhubJournal, isJournaledToolhubExecution, toolhubLifecycleHold, toolhubApprovalIntent, toolhubExecutionId, openToolhubExecutionEvidence, classifyToolhubOutcome, toolhubFailureOutcome, type JournaledToolhubOutcome } from "./toolhubJournal.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { checkFsTarget, executeFsRead, executeFsWrite, type CheckedFile } from "./toolhubExecutors/fs.js";
import { executeGit } from "./toolhubExecutors/git.js";
import { executeHttpFetch } from "./toolhubExecutors/http.js";
import { TOOLHUB_SPAWN_TIMEOUT_MS, executeProcessSpawn } from "./toolhubExecutors/process.js";
import { loadWorkOrder } from "../workorders/workorderEngine.js";
import { verifyExecTicket } from "../tickets/execTicketVerify.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { evaluateBudgetStatus } from "../budgets/budgets.js";
import { activeFreezeStatus } from "../drift/freezeEngine.js";
import { governedCallDenial, withGovernedCallDenial } from "../tools/guards/governedCallDecision.js";
import {
  approvalStatusPayload,
  consumeApprovedExecution,
  createApprovalForIntent,
  createApprovalForIntentAsync,
  type ApprovalRequestInput,
  verifyApprovalForExecution
} from "../approvals/approvalEngine.js";
import { loadApprovalPolicy, verifyApprovalPolicySignature, approvalPolicyPath } from "../approvals/approvalPolicyEngine.js";
import { captureApprovalBoundInputs, ApprovalRequestContinuationError } from "../approvals/approvalRequestPublication.js";
import { captureOrgPairs, assertOrgPairsCurrent } from "../org/preparedOrgPairs.js";
import {
  inspectToolhubContext,
  requireTrustedToolhubContext,
  type ToolContextTool,
  type ToolHubContextProjection
} from "./toolContext.js";
import { inCheckPass } from "../utils/checkPass.js";
import { ACTION_CLASSES } from "../governor/actionCatalog.js";
import { managedToolhubApproval } from "../tools/guards/managedFloorGuard.js";
const TOOLHUB_DECIDES = ["action-policy", "freeze", "tool-allowlist"]; // AXR-01: decided here (work order, EXECUTE-only freeze, validateToolArgs)

export interface ToolIntentRequest {
  agentId: string;
  /** Who raises an approval this intent needs (P1-78): the authenticated caller. */
  initiator: string;
  workOrderId?: string;
  toolName: string;
  args: Record<string, unknown>;
  requestedMode: "SIMULATE" | "EXECUTE";
}

export interface ToolIntentResponse {
  intentId: string;
  requiredExecTicket: boolean;
  effectiveMode: ExecutionMode;
  allowed: boolean;
  reasons: string[];
  expiresTs: number;
  approvalRequired?: boolean;
  approvalId?: string;
  approvalRequestId?: string;
  approvalStatus?: "PENDING" | "QUORUM_MET" | "DENIED" | "CONSUMED" | "EXPIRED" | "CANCELLED";
  quorum?: { required: number; received: number; status: string };
  guardReceipt?: string;
  blastRadiusConsent?: ToolBlastRadiusConsent;
}

export interface ToolExecutionRequest {
  intentId: string;
  execTicket?: string;
  approvalId?: string;
  approvalRequestId?: string;
}

export interface ToolExecutionResponse {
  executionId: string;
  agentId: string;
  allowed: boolean;
  effectiveMode: ExecutionMode;
  result: Record<string, unknown>;
  actionReceipt?: string;
  resultReceipt?: string;
  action?: JournaledToolhubOutcome["action"];
  blastRadiusReceipt?: string;
  blastRadiusConsent?: ToolBlastRadiusConsent;
  reasons: string[];
}

interface IntentRecord {
  intentId: string;
  actionPolicyDigest: string | null;
  settingsRefusal?: string;
  createdTs: number;
  expiresTs: number;
  request: ToolIntentRequest;
  decision: GovernorDecision;
  actionClass: ActionClass;
  approvalRequestId?: string;
  approvalRequired: boolean;
  blastRadiusConsent: ToolBlastRadiusConsent;
}

interface IntentContext {
  actionPolicyDigest: string | null;
  settingsRefusal: string | null;
  tool: NonNullable<ReturnType<typeof findToolDefinition>>;
  configTrusted: boolean;
  decision: GovernorDecision;
  workOrderContext?: { workOrderId: string; riskTier: "low" | "med" | "high" | "critical"; allowedActionClasses: ActionClass[] };
}

export interface ExecutionRecord {
  executionId: string;
  ts: number;
  intentId: string;
  agentId: string;
  toolName: string;
  requestedMode: ExecutionMode;
  effectiveMode: ExecutionMode;
  allowed: boolean;
  reasons: string[];
  result: Record<string, unknown>;
  eventIds: string[];
}

function normalizeActionClass(value: unknown): ActionClass {
  const text = String(value ?? "").trim().toUpperCase();
  if (!(ACTION_CLASSES as string[]).includes(text)) throw new Error(`invalid action class: ${String(value ?? "")}`);
  return text as ActionClass;
}

function normalizeMode(value: unknown): ExecutionMode {
  const text = String(value ?? "SIMULATE").trim().toUpperCase();
  return text === "EXECUTE" ? "EXECUTE" : "SIMULATE";
}

export class ToolHubService {
  private readonly intents = new Map<string, IntentRecord>();
  private readonly executions = new Map<string, ExecutionRecord>();
  private readonly actionJournal: ToolhubJournal;

  constructor(private readonly workspace: string) { this.actionJournal = new ToolhubJournal(workspace); }

  close(): void { this.actionJournal.close(); }

  listToolContext(): ToolHubContextProjection {
    return inspectToolhubContext(this.workspace);
  }

  listTools(): ToolContextTool[] {
    return requireTrustedToolhubContext(this.workspace).tools;
  }

  listRecentExecutions(limit = 10): ExecutionRecord[] {
    return [...this.executions.values()]
      .sort((a, b) => b.ts - a.ts)
      .slice(0, limit);
  }

  listPendingIntents(limit = 25): Array<{
    intentId: string;
    agentId: string;
    toolName: string;
    actionClass: ActionClass;
    requestedMode: ExecutionMode;
    effectiveMode: ExecutionMode;
    approvalRequired: boolean;
    approvalId?: string;
    expiresTs: number;
    reasons: string[];
  }> {
    return [...this.intents.values()]
      .filter((intent) => !intent.settingsRefusal && intent.expiresTs > Date.now())
      .sort((a, b) => b.createdTs - a.createdTs)
      .slice(0, limit)
      .map((intent) => ({
        intentId: intent.intentId,
        agentId: intent.request.agentId,
        toolName: intent.request.toolName,
        actionClass: intent.actionClass,
        requestedMode: intent.request.requestedMode,
        effectiveMode: intent.decision.effectiveMode,
        approvalRequired: intent.approvalRequired,
        approvalRequestId: intent.approvalRequestId,
        expiresTs: intent.expiresTs,
        reasons: [...intent.decision.reasons]
      }));
  }

  getExecution(executionId: string): ExecutionRecord | null {
    return this.executions.get(executionId) ?? null;
  }

  intentAgentId(intentId: string): string | null {
    return this.intents.get(intentId)?.request.agentId ?? null;
  }

  intent(intentId: string): IntentRecord | null {
    return structuredClone(this.intents.get(intentId) ?? null);
  }

  /** Only the in-memory request that produced this exact signed review can
   * supply a command. Never forward caller metadata or an environment. */
  pendingCommand(request: ApprovalRequestRecord) {
    const intent = this.intents.get(request.intentId);
    if (!intent || !intent.approvalRequired || intent.settingsRefusal || intent.expiresTs <= Date.now() ||
        intent.approvalRequestId !== request.approvalRequestId || intent.request.agentId !== request.agentId ||
        intent.request.toolName !== request.toolName || intent.actionClass !== request.actionClass ||
        intent.decision.effectiveMode !== "EXECUTE" || intent.request.requestedMode !== "EXECUTE") return null;
    const { agentId, toolName, args } = intent.request;
    const config = loadVerifiedToolsConfigSnapshot(this.workspace).config;
    const tool = config && findToolDefinition(config, toolName);
    const policy = verifiedActionPolicy(this.workspace);
    if (!tool || !policy || policy.digest !== intent.actionPolicyDigest ||
        normalizeActionClass(tool.actionClass) !== intent.actionClass || this.settingsRefusal(tool, args, true)) return null;
    const current = toolhubApprovalIntent({ workspace: this.workspace, intentId: intent.intentId, agentId, toolName,
      actionClass: intent.actionClass, args, requestedMode: "EXECUTE", effectiveMode: "EXECUTE" });
    if (!current || typeof current.argumentsDigest !== "string" || canonicalize(current) !== canonicalize(request.authorizationIntent) ||
        sha256Hex(canonicalize(current)) !== request.boundHashes.intentHash) return null;
    if (toolName === "process.spawn") {
      if (args.secret !== undefined || args.credential !== undefined || args.env !== undefined) return { withheld: true } as const;
      const { binary, argv, cwd } = commandInputs[toolName].parse(args);
      return { binary, argv, cwd };
    }
    if (toolName === "git.status" || toolName === "git.commit" || toolName === "git.push") {
      return { binary: "git", argv: [toolName.slice(4), ...toolhubGitWords(toolName, args)], cwd: commandInputs[toolName].parse(args).cwd };
    }
    return null;
  }

  private writeAuditWithReceipt(params: {
    auditType: string;
    severity?: "LOW" | "MEDIUM" | "HIGH";
    message: string;
    intent: IntentRecord;
    extraMeta?: Record<string, unknown>;
  }): {
    eventId: string;
    receiptId: string;
    receipt: string;
  } {
    const ledger = openLedger(this.workspace);
    const sessionId = `toolhub-audit-${randomUUID()}`;
    const payload = {
      auditType: params.auditType,
      severity: params.severity ?? "HIGH",
      message: params.message,
      intentId: params.intent.intentId,
      agentId: params.intent.request.agentId,
      toolName: params.intent.request.toolName,
      actionClass: params.intent.actionClass,
      requestedMode: params.intent.request.requestedMode,
      ...params.extraMeta
    };
    const payloadText = JSON.stringify(payload);
    const bodySha256 = sha256Hex(Buffer.from(payloadText, "utf8"));
    try {
      ledger.startSession({
        sessionId,
        runtime: "unknown",
        binaryPath: "amc-toolhub",
        binarySha256: "toolhub"
      });
      const out = ledger.appendEvidenceWithReceipt({
        sessionId,
        runtime: "unknown",
        eventType: "audit",
        payload: payloadText,
        payloadExt: "json",
        inline: true,
        meta: {
          ...payload,
          trustTier: "OBSERVED",
          bodySha256
        },
        receipt: {
          kind: "guard_check",
          agentId: params.intent.request.agentId,
          providerId: "toolhub",
          model: null,
          bodySha256
        }
      });
      ledger.sealSession(sessionId);
      return {
        eventId: out.id,
        receiptId: out.receiptId,
        receipt: out.receipt
      };
    } finally {
      ledger.close();
    }
  }

  private appendOutcomeSignal(params: {
    ledger: ReturnType<typeof openLedger>;
    sessionId: string;
    intent: IntentRecord;
    category: "Emotional" | "Functional" | "Economic" | "Brand" | "Lifetime";
    metricId: string;
    value: number | string | boolean;
    unit?: string | null;
    meta?: Record<string, unknown>;
  }): void {
    params.ledger.appendOutcomeEvent({
      ts: Date.now(),
      sessionId: params.sessionId,
      agentId: params.intent.request.agentId,
      workOrderId: params.intent.request.workOrderId ?? null,
      category: params.category,
      metricId: params.metricId,
      value: params.value,
      unit: params.unit ?? null,
      trustTier: "OBSERVED",
      source: "toolhub",
      meta: {
        intentId: params.intent.intentId,
        toolName: params.intent.request.toolName,
        actionClass: params.intent.actionClass,
        ...(params.meta ?? {})
      }
    });
  }

  createIntent(input: ToolIntentRequest): ToolIntentResponse {
    const selected = structuredClone(input);
    const state = this.prepareIntent(selected, this.inspectIntentContext(selected));
    const approval = state.approvalInput === null ? undefined : createApprovalForIntent(state.approvalInput);
    return this.finishIntent(state, approval);
  }

  /** Maintained async entry. The returned negative belongs to this attempt, never to the long-lived intent map. */
  async createIntentAsync(input: ToolIntentRequest, options: { beforePublish?: () => void } = {}) {
    const selected = structuredClone(input), shape = canonicalize(selected), caller = options.beforePublish;
    const originalNoSign = process.env.AMC_NO_SIGN === "1";
    const raw = captureApprovalBoundInputs(this.workspace, selected.agentId, selected.workOrderId);
    const approvalBefore = captureOrgPairs([approvalPolicyPath(this.workspace)]);
    const context = this.inspectIntentContext(selected);
    raw.assertCurrent(); assertOrgPairsCurrent(approvalBefore);
    const state = this.prepareIntent(selected, context), contextShape = canonicalize(context);
    const recordShape = canonicalize({ ...state.record, approvalRequestId: undefined });
    let finished = false, expectedApprovalId: string | undefined;
    assertOrgPairsCurrent(approvalBefore); raw.assertCurrent();
    let failure = null as { cause: unknown } | null;
    let approval: Awaited<ReturnType<typeof createApprovalForIntentAsync>> | null = null;
    const intrinsic = inCheckPass(() => {
      if (canonicalize(input) !== shape || canonicalize(selected) !== shape || (process.env.AMC_NO_SIGN === "1") !== originalNoSign)
        throw new Error("original tool intent input or no-sign choice changed");
      if (Date.now() > state.record.expiresTs) throw new Error(`Intent expired: ${state.record.intentId}`);
      if (canonicalize(context) !== contextShape || canonicalize({ ...state.record, approvalRequestId: undefined }) !== recordShape
        || (state.record.approvalRequestId !== undefined && state.record.approvalRequestId !== expectedApprovalId)
        || (finished && (this.intents.get(state.record.intentId) !== state.record || state.record.approvalRequestId !== expectedApprovalId)))
        throw new Error("original tool intent record or actual map result changed");
      raw.assertCurrent();
      if (!state.record.approvalRequired) assertOrgPairsCurrent(approvalBefore);
      if (canonicalize(this.inspectIntentContext(selected)) !== contextShape)
        throw new Error("original tool intent policy or live eligibility changed");
      raw.assertCurrent();
      if (!state.record.approvalRequired) assertOrgPairsCurrent(approvalBefore);
    });
    const baseCurrent = () => {
      if (failure !== null) throw failure.cause;
      try { intrinsic(); caller?.(); intrinsic(); }
      catch (cause) { failure = { cause }; throw cause; }
    };
    const fullCurrent = () => {
      if (failure !== null) throw failure.cause;
      try { baseCurrent(); approval?.assertCurrent(); baseCurrent(); }
      catch (cause) { failure = { cause }; throw cause; }
    };
    try {
      baseCurrent();
      if (state.approvalInput !== null) approval = await createApprovalForIntentAsync(state.approvalInput,
        { beforePublish: baseCurrent, beforePolicyCapture: () => assertOrgPairsCurrent(approvalBefore) });
      expectedApprovalId = approval?.result.approval.approvalRequestId;
      fullCurrent();
      const response = this.finishIntent(state, approval?.result, fullCurrent);
      finished = true; fullCurrent(); return Object.freeze({ response, assertCurrent: fullCurrent });
    } catch (cause) {
      if (failure !== null && failure.cause !== cause) {
        if (cause instanceof ApprovalRequestContinuationError && cause.primaryCause === failure.cause) throw cause;
        throw new ApprovalRequestContinuationError(failure.cause, cause);
      }
      throw cause;
    }
  }

  /** Actual read-oriented inspection. Ledger/keyset/history/cache effects remain real on every invocation. */
  private inspectIntentContext(input: ToolIntentRequest): IntentContext {
    const actionPolicy = verifiedActionPolicy(this.workspace);
    const snapshot = loadVerifiedToolsConfigSnapshot(this.workspace);
    const configTrusted = !!(actionPolicy && snapshot.config);
    // Defaults supply names for a refusal only. Never parse unverified settings.
    const tools = snapshot.config ?? defaultToolsConfig();
    const tool = findToolDefinition(tools, input.toolName);
    if (!tool) {
      throw new Error(`Tool not allowed: ${input.toolName}`);
    }

    const summary = summarizeGovernorInput(this.workspace, input.agentId);
    let target = null;
    try {
      target = loadTargetProfile(this.workspace, "default", input.agentId);
    } catch {
      target = null;
    }
    let workOrderContext: {
      workOrderId: string;
      riskTier: "low" | "med" | "high" | "critical";
      allowedActionClasses: ActionClass[];
    } | undefined;

    if (input.workOrderId) {
      const workOrder = loadWorkOrder({
        workspace: this.workspace,
        agentId: input.agentId,
        workOrderId: input.workOrderId,
        requireValidSignature: true
      });
      workOrderContext = {
        workOrderId: workOrder.workOrderId,
        riskTier: workOrder.riskTier === "medium" ? "med" : workOrder.riskTier,
        allowedActionClasses: workOrder.allowedActionClasses
      };
    }

    // AXR-01: the checks every governed plane shares; this plane decides the Action Policy and freezes with its own context.
    const invalid = this.settingsRefusal(tool, input.args, configTrusted);
    const decision = withGovernedCallDenial(evaluateActionPermission({
      agentId: input.agentId,
      actionClass: normalizeActionClass(tool.actionClass),
      riskTier: workOrderContext?.riskTier ?? "med",
      currentDiagnosticRun: summary.run,
      targetProfile: target,
      trustSummary: {
        ...summary.trust,
        untrustedConfig: summary.trust.untrustedConfig || !configTrusted
      },
      assuranceSummary: summary.assurance,
      requestedMode: normalizeMode(input.requestedMode),
      workOrder: workOrderContext,
      hasExecTicket: false,
      freezeStatus: activeFreezeStatus(this.workspace, input.agentId),
      budgetStatus: evaluateBudgetStatus(this.workspace, input.agentId, Date.now(), { trust: workspaceSelfTrust(this.workspace) }),
      policy: actionPolicy?.policy ?? defaultActionPolicy(),
      policySignatureValid: !!actionPolicy
    }), invalid ? { label: "tool arguments", reason: invalid } : governedCallDenial(this.workspace, { name: tool.name, agentId: input.agentId, actionClass: normalizeActionClass(tool.actionClass),
      arguments: input.args, requestedMode: normalizeMode(input.requestedMode) }, TOOLHUB_DECIDES));
    return { tool, configTrusted, actionPolicyDigest: actionPolicy?.digest ?? null, decision, workOrderContext, settingsRefusal: invalid };
  }

  private prepareIntent(input: ToolIntentRequest, context: IntentContext) {
    const { tool, decision, workOrderContext } = context;
    const intentId = `intent_${randomUUID().replace(/-/g, "")}`;
    const approvalPolicySig = verifyApprovalPolicySignature(this.workspace);
    let manualApprovalsRequired = 0;
    if (approvalPolicySig.valid) {
      const approvalPolicy = loadApprovalPolicy(this.workspace);
      const approvalRule = approvalPolicy.approvalPolicy.actionClasses[normalizeActionClass(tool.actionClass)];
      manualApprovalsRequired = approvalRule?.requiredApprovals ?? 0;
    }
    const approvalRequired = !context.settingsRefusal &&
      normalizeMode(input.requestedMode) === "EXECUTE" &&
      (tool.requireExecTicket === true || (approvalPolicySig.valid && manualApprovalsRequired > 0) || managedToolhubApproval(tool, normalizeActionClass(tool.actionClass)) !== null);
    const blastRadiusConsent = buildToolBlastRadiusConsent({
      intentId,
      agentId: input.agentId,
      toolName: input.toolName,
      actionClass: normalizeActionClass(tool.actionClass),
      args: input.args,
      requestedMode: normalizeMode(input.requestedMode),
      effectiveMode: decision.effectiveMode,
      approvalRequired
    });
    const record: IntentRecord = {
      intentId,
      actionPolicyDigest: context.actionPolicyDigest,
      ...(context.settingsRefusal ? { settingsRefusal: context.settingsRefusal } : {}),
      createdTs: Date.now(),
      expiresTs: Date.now() + 10 * 60_000,
      request: {
        ...input,
        requestedMode: normalizeMode(input.requestedMode)
      },
      decision,
      actionClass: normalizeActionClass(tool.actionClass),
      approvalRequired,
      blastRadiusConsent
    };
    const boundIntent = isJournaledToolhubExecution(decision.effectiveMode, record.actionClass, approvalRequired)
      ? toolhubApprovalIntent({ workspace: this.workspace, intentId, agentId: input.agentId, toolName: input.toolName,
          actionClass: record.actionClass, args: input.args, requestedMode: record.request.requestedMode, effectiveMode: decision.effectiveMode }) : null;
    const approvalInput: ApprovalRequestInput | null = approvalRequired ? {
        workspace: this.workspace,
        initiator: input.initiator,
        agentId: input.agentId,
        intentId,
        toolName: input.toolName,
        actionClass: record.actionClass,
        workOrderId: input.workOrderId,
        requestedMode: record.request.requestedMode,
        effectiveMode: decision.effectiveMode,
        riskTier: workOrderContext?.riskTier === "med" ? "medium" : (workOrderContext?.riskTier ?? "medium"),
        intentPayload: boundIntent ?? {
          intentId,
          agentId: input.agentId,
          toolName: input.toolName,
          actionClass: record.actionClass,
          requestedMode: record.request.requestedMode,
          effectiveMode: decision.effectiveMode,
          reasons: decision.reasons,
          blastRadiusConsent
        }
    } : null;
    return { input, context, record, approvalInput };
  }

  private finishIntent(state: { input: ToolIntentRequest; context: IntentContext; record: IntentRecord },
    approval?: ReturnType<typeof createApprovalForIntent>, beforePublish?: () => void): ToolIntentResponse {
    const { input, record } = state, { tool, configTrusted, decision } = state.context;
    const { intentId, approvalRequired, blastRadiusConsent } = record;
    if (approval !== undefined) {
      beforePublish?.();
      record.approvalRequestId = approval.approval.approvalRequestId;
      beforePublish?.();
      this.writeAuditWithReceipt({
        auditType: "APPROVAL_REQUEST_CREATED",
        severity: "MEDIUM",
        message: "Execute intent requires owner approval.",
        intent: record,
        extraMeta: {
          approvalRequestId: approval.approval.approvalRequestId,
          approvalStatus: approval.approval.status,
          quorumRequired: approval.approval.requiredApprovals,
          quorumReceived: approval.approval.receivedApprovals
        }
      });
      beforePublish?.();
      this.writeAuditWithReceipt({
        auditType: "APPROVAL_REQUESTED",
        severity: "MEDIUM",
        message: "Execute intent requires approval (compatibility audit).",
        intent: record,
        extraMeta: {
          approvalRequestId: approval.approval.approvalRequestId
        }
      });
    }
    beforePublish?.();
    this.intents.set(intentId, record);
    beforePublish?.();
    const ledger = openLedger(this.workspace);
    let guardReceipt: string | undefined;
    const sessionId = `toolhub-intent-${randomUUID()}`;
    try {
      beforePublish?.();
      ledger.startSession({
        sessionId,
        runtime: "unknown",
        binaryPath: "amc-toolhub",
        binarySha256: "toolhub"
      });
      const payload = {
        auditType: "GUARD_CHECK",
        intentId,
        agentId: input.agentId,
        toolName: input.toolName,
        actionClass: record.actionClass,
        requestedMode: input.requestedMode,
        effectiveMode: decision.effectiveMode,
        allowed: decision.allowed,
        reasons: decision.reasons,
        configTrusted
      };
      const payloadText = JSON.stringify(payload);
      const bodySha256 = sha256Hex(Buffer.from(payloadText, "utf8"));
      beforePublish?.();
      const out = ledger.appendEvidenceWithReceipt({
        sessionId,
        runtime: "unknown",
        eventType: "audit",
        payload: payloadText,
        payloadExt: "json",
        inline: true,
        meta: {
          ...payload,
          trustTier: "OBSERVED",
          bodySha256
        },
        receipt: {
          kind: "guard_check",
          agentId: input.agentId,
          providerId: "toolhub",
          model: null,
          bodySha256
        }
      });
      guardReceipt = out.receipt;
      ledger.appendEvidence({ sessionId, runtime: "unknown", payloadExt: "json", inline: true, ...toolhubIntentDecisionEvidence(this.workspace, { intentId, agentId: input.agentId, toolName: input.toolName, actionClass: record.actionClass, args: input.args, allowed: decision.allowed, reasons: decision.reasons }) });
      if (input.workOrderId) {
        beforePublish?.();
        this.appendOutcomeSignal({
          ledger,
          sessionId,
          intent: record,
          category: "Functional",
          metricId: "workorder.started",
          value: true,
          meta: {
            approvalRequired
          }
        });
      }
      if (approvalRequired) {
        beforePublish?.();
        this.appendOutcomeSignal({
          ledger,
          sessionId,
          intent: record,
          category: "Brand",
          metricId: "approval.requested",
          value: true,
          meta: {
            approvalRequestId: record.approvalRequestId ?? null
          }
        });
      }
      beforePublish?.();
      ledger.sealSession(sessionId);
    } finally {
      ledger.close();
    }

    beforePublish?.();
    const response: ToolIntentResponse = {
      intentId,
      requiredExecTicket: decision.requiredExecTicket || tool.requireExecTicket === true,
      effectiveMode: decision.effectiveMode,
      allowed: decision.allowed,
      reasons: decision.reasons,
      expiresTs: record.expiresTs,
      approvalRequired,
      approvalId: record.approvalRequestId,
      approvalRequestId: record.approvalRequestId,
      approvalStatus: approvalRequired ? "PENDING" : undefined,
      quorum:
        approvalRequired && record.approvalRequestId
          ? approvalStatusPayload({
              workspace: this.workspace,
              agentId: input.agentId,
              approvalId: record.approvalRequestId
            }).quorum
          : undefined,
      guardReceipt,
      blastRadiusConsent
    };
    beforePublish?.(); return structuredClone(response);
  }

  async executeIntent(input: ToolExecutionRequest): Promise<ToolExecutionResponse> {
    const intent = this.intents.get(input.intentId);
    if (!intent) {
      throw new Error(`Unknown intent: ${input.intentId}`);
    }
    if (Date.now() > intent.expiresTs) {
      throw new Error(`Intent expired: ${input.intentId}`);
    }

    const tools = loadVerifiedToolsConfigSnapshot(this.workspace).config;
    const actionPolicy = verifiedActionPolicy(this.workspace);
    const requestedMode = normalizeMode(intent.request.requestedMode);
    if (!tools || !actionPolicy) {
      intent.settingsRefusal = "Signed tool or action settings could not be verified";
      return this.auditDenied(
        intent,
        "CONFIG_SIGNATURE_INVALID",
        "Tool execution denied because signed tools/action policy verification failed.",
        {
          executeAttempted: requestedMode === "EXECUTE",
          executeWithoutTicketAttempted: requestedMode === "EXECUTE"
        }
      );
    }

    // An invalid intent cannot become executable after the rules change. A new
    // restriction must also take effect before checking an approval or ticket.
    const tool = findToolDefinition(tools, intent.request.toolName);
    if (!tool) intent.settingsRefusal = "Tool is not configured in tools.yaml";
    else if (intent.actionPolicyDigest !== actionPolicy.digest || normalizeActionClass(tool.actionClass) !== intent.actionClass) {
      intent.settingsRefusal = "The action policy or tool classification changed. Request this action again.";
    } else if (!intent.settingsRefusal) {
      const refusal = this.settingsRefusal(tool, intent.request.args, true);
      if (refusal) intent.settingsRefusal = refusal;
    }
    if (!tool || intent.settingsRefusal) return this.auditDenied(intent, "TOOLHUB_BYPASS_ATTEMPTED",
      intent.settingsRefusal ?? "Tool is not configured in tools.yaml",
      { executeAttempted: requestedMode === "EXECUTE", executeWithoutTicketAttempted: false });
    const governed = governedCallDenial(this.workspace, { name: tool.name, agentId: intent.request.agentId, actionClass: intent.actionClass,
      arguments: intent.request.args, requestedMode }, TOOLHUB_DECIDES); // AXR-01, re-read at execution
    if (governed !== null) return this.auditDenied(intent, "TOOLHUB_GOVERNED_CALL_DENIED", `${governed.label}: ${governed.reason}`,
      { executeAttempted: requestedMode === "EXECUTE", executeWithoutTicketAttempted: false });
    const freeze = activeFreezeStatus(this.workspace, intent.request.agentId);
    if (requestedMode === "EXECUTE" && freeze.active && freeze.actionClasses.includes(intent.actionClass)) {
      return this.auditDenied(intent, "EXECUTE_FROZEN_ACTIVE", `Execute is currently frozen for action class ${intent.actionClass}.`,
        { executeAttempted: true, executeWithoutTicketAttempted: true });
    }

    const budget = evaluateBudgetStatus(this.workspace, intent.request.agentId, Date.now(), { trust: workspaceSelfTrust(this.workspace) });
    if (!budget.budgetConfigValid && requestedMode === "EXECUTE") {
      return this.auditDenied(
        intent,
        "CONFIG_SIGNATURE_INVALID",
        "Budgets config signature invalid; EXECUTE is denied until fixed.",
        {
          executeAttempted: true,
          executeWithoutTicketAttempted: true
        }
      );
    }
    const executeBudgetExceeded =
      requestedMode === "EXECUTE" &&
      (!budget.ok &&
        (budget.exceededActionClasses.includes(intent.actionClass) ||
          budget.reasons.some((reason) => /daily llm|per-minute llm|daily llm cost/i.test(reason))));
    if (executeBudgetExceeded) {
      return this.auditDenied(intent, "BUDGET_EXCEEDED", budget.reasons.join("; "), {
        executeAttempted: true,
        executeWithoutTicketAttempted: true
      });
    }

    let effectiveMode = intent.decision.effectiveMode;
    const reasons: string[] = [];

    let ticketValid = false;
    let approvalUsedId: string | null = null;
    let approvalDecisionReceiptId: string | null = null;
    const managedNeed = managedToolhubApproval(tool, intent.actionClass); // HP-22: re-read; an exec ticket never satisfies it
    const ticketRequired = tool.requireExecTicket === true || intent.decision.requiredExecTicket || intent.approvalRequired || managedNeed !== null;
    if (requestedMode === "EXECUTE" && ticketRequired) {
      const approvalRef = input.approvalRequestId ?? input.approvalId;
      if (approvalRef) {
        const approvalCheck = verifyApprovalForExecution({
          workspace: this.workspace,
          approvalId: approvalRef,
          expectedAgentId: intent.request.agentId,
          expectedIntentId: intent.intentId,
          expectedToolName: intent.request.toolName,
          expectedActionClass: intent.actionClass
        });
        if (!approvalCheck.ok) {
          const replay = approvalCheck.status === "CONSUMED";
          return this.auditDenied(
            intent,
            replay ? "APPROVAL_REPLAY_ATTEMPTED" : "APPROVAL_QUORUM_FAILED",
            replay
              ? "Approval replay attempt detected for execute action."
              : `Invalid approval: ${approvalCheck.error ?? "unknown reason"}`,
            {
              executeAttempted: true,
              executeWithoutTicketAttempted: true
            }
          );
        }
        approvalUsedId = approvalRef;
        ticketValid = true;
      } else {
        if (!input.execTicket || managedNeed !== null) {
          return this.auditDenied(intent, managedNeed === null ? "EXEC_TICKET_MISSING" : "MANAGED_APPROVAL_REQUIRED", managedNeed ?? "Execute attempted without required ticket", {
            executeAttempted: true,
            executeWithoutTicketAttempted: true
          });
        }
        const ticket = verifyExecTicket({
          workspace: this.workspace,
          ticket: input.execTicket,
          expectedAgentId: intent.request.agentId,
          expectedWorkOrderId: intent.request.workOrderId,
          expectedActionClass: intent.actionClass,
          expectedToolName: intent.request.toolName
        });
        if (!ticket.ok) {
          reasons.push(`Execution ticket invalid: ${ticket.error ?? "unknown"}`);
          return this.auditDenied(intent, "EXEC_TICKET_INVALID", `Invalid execute ticket: ${ticket.error ?? "unknown"}`, {
            executeAttempted: true,
            executeWithoutTicketAttempted: true
          });
        }
        ticketValid = true;
      }
    }

    if (requestedMode === "EXECUTE" && effectiveMode !== "EXECUTE") {
      reasons.push("Governor downgraded action to SIMULATE.");
    }

    const simulate = effectiveMode !== "EXECUTE";
    const validation = this.validateToolArgs(tool, intent.request.args, simulate);
    if (!validation.ok) {
      return this.auditDenied(intent, "TOOLHUB_BYPASS_ATTEMPTED", validation.reason ?? "tool argument validation failed", {
        executeAttempted: requestedMode === "EXECUTE",
        executeWithoutTicketAttempted: requestedMode === "EXECUTE" && !ticketValid
      });
    }

    const journaled = isJournaledToolhubExecution(effectiveMode, intent.actionClass, approvalUsedId !== null), held = journaled ? null : toolhubLifecycleHold(this.workspace, intent.request.agentId, intent.actionClass); if (held !== null) return this.auditDenied(intent, "AGENT_NOT_ACTIVE", held, { executeAttempted: requestedMode === "EXECUTE", executeWithoutTicketAttempted: false }); // P2-23: held agents, unjournaled calls
    const executionId = journaled ? toolhubExecutionId(workspaceIdFromDirectory(this.workspace), intent.intentId) : `exec_${randomUUID().replace(/-/g, "")}`;
    const blastRadiusReviewerDecision: ToolBlastRadiusReviewerDecision =
      approvalUsedId !== null
        ? {
            status: "approved",
            approvalRequestId: approvalUsedId,
            decidedBy: "approval_quorum"
          }
        : ticketValid
          ? {
              status: "ticket_accepted",
              decidedBy: "exec_ticket"
            }
          : requestedMode === "EXECUTE" && (intent.blastRadiusConsent.highImpact || ticketRequired)
            ? {
                status: "missing",
                reason: "no approval or execution ticket was accepted"
              }
            : {
                status: "not_required"
              };
    const blastRadiusConsent = withToolBlastRadiusDecision(
      intent.blastRadiusConsent,
      blastRadiusReviewerDecision,
      buildToolExecutedScope({
        toolName: intent.request.toolName,
        actionClass: intent.actionClass,
        args: intent.request.args,
        effectiveMode,
        workOrderId: intent.request.workOrderId ?? null
      })
    );
    const blastRadiusValidation = validateToolBlastRadiusConsent(blastRadiusConsent);
    if (!blastRadiusValidation.ok && requestedMode === "EXECUTE") {
      return this.auditDenied(
        intent,
        "BLAST_RADIUS_CONSENT_INVALID",
        `Blast-radius consent evidence invalid: ${blastRadiusValidation.reasons.join("; ")}`,
        {
          executeAttempted: true,
          executeWithoutTicketAttempted: !ticketValid,
          blastRadiusConsent
        }
      );
    }
    const evidenceInput: Parameters<typeof openToolhubExecutionEvidence>[0] = {
      workspace: this.workspace, executionId, intentId: intent.intentId, agentId: intent.request.agentId,
      toolName: intent.request.toolName, actionClass: intent.actionClass, requestedMode, effectiveMode,
      args: intent.request.args, workOrderId: intent.request.workOrderId ?? null, execTicketProvided: !!input.execTicket,
      execTicketValid: ticketValid, approvalId: approvalUsedId, approvalDecisionReceiptId, blastRadiusConsent,
      signal: signal => this.appendOutcomeSignal({ ...signal, intent })
    };
    if (journaled) {
      let evidence: ReturnType<typeof openToolhubExecutionEvidence> | undefined;
      const outcome = await this.actionJournal.dispatch({
        workspace: this.workspace, intentId: intent.intentId, agentId: intent.request.agentId, toolName: tool.name,
        actionClass: intent.actionClass, args: intent.request.args, requestedMode, effectiveMode, tool, approvalId: approvalUsedId,
        argumentCarrierSupported: false,
        recheckTicket: () => !input.execTicket || approvalUsedId !== null || verifyExecTicket({ workspace: this.workspace,
          ticket: input.execTicket, expectedAgentId: intent.request.agentId, expectedWorkOrderId: intent.request.workOrderId,
          expectedActionClass: intent.actionClass, expectedToolName: tool.name }).ok,
        recordAction: metadata => { evidence = openToolhubExecutionEvidence(evidenceInput, metadata); },
        recordResult: result => { if (!evidence) throw new Error("toolhub evidence recorder unavailable"); evidence.recordResult(result); },
        closeEvidence: () => evidence?.close(),
        run: (args, key) => this.runTool(tool.name, args, false, validation.file, key)
      });
      if (outcome.state === "denied") {
        try { return { ...this.auditDenied(intent, "ACTION_DISPATCH_DENIED", outcome.reasonCode, { executeAttempted: true, executionId }), action: outcome.action }; }
        catch { return { executionId, agentId: intent.request.agentId, allowed: false, effectiveMode,
          result: outcome.result, reasons: [outcome.reasonCode], action: { ...outcome.action, evidenceComplete: false } }; }
      }
      this.executions.set(executionId, { executionId, ts: Date.now(), intentId: intent.intentId, agentId: intent.request.agentId,
        toolName: tool.name, requestedMode, effectiveMode, allowed: true, reasons, result: outcome.result, eventIds: evidence?.eventIds ?? [] });
      return { executionId, agentId: intent.request.agentId, allowed: true, effectiveMode, result: outcome.result, reasons,
        action: outcome.action, actionReceipt: evidence?.actionReceipt, resultReceipt: evidence?.resultReceipt,
        blastRadiusReceipt: evidence?.actionReceipt, blastRadiusConsent };
    }
    if (approvalUsedId) {
      // Non-journaled compatibility path, reached with an approval only when the call was downgraded to SIMULATE.
      let consume: ReturnType<typeof consumeApprovedExecution> | null = null;
      try { consume = consumeApprovedExecution({ workspace: this.workspace, approvalId: approvalUsedId, expectedAgentId: intent.request.agentId, executionId }); } catch { /* unreadable: denied below */ }
      if (!consume?.consumed) return this.auditDenied(intent, consume ? "APPROVAL_REPLAY_ATTEMPTED" : "APPROVAL_QUORUM_FAILED", consume?.reason ?? "approval consumption could not be recorded", { executeAttempted: true, executeWithoutTicketAttempted: true });
    }
    const evidence = openToolhubExecutionEvidence(evidenceInput);
    try {
      const resultPayload = await this.runTool(tool.name, intent.request.args, simulate, validation.file).catch((error: unknown) => {
        if (!simulate && (tool.name === "fs.read" || tool.name === "fs.write")) evidence.recordResult(toolhubFailureOutcome(tool.name, error));
        throw error;
      });
      evidence.recordResult(simulate
        ? { state: "completed", effect: null, reasonCode: "completed", result: resultPayload, bodySucceeded: true }
        : classifyToolhubOutcome(intent.actionClass, resultPayload));
      this.executions.set(executionId, { executionId, ts: Date.now(), intentId: intent.intentId, agentId: intent.request.agentId,
        toolName: intent.request.toolName, requestedMode, effectiveMode, allowed: true, reasons, result: resultPayload, eventIds: evidence.eventIds });
      return { executionId, agentId: intent.request.agentId, allowed: true, effectiveMode, result: resultPayload,
        actionReceipt: evidence.actionReceipt, resultReceipt: evidence.resultReceipt, blastRadiusReceipt: evidence.actionReceipt, blastRadiusConsent, reasons };
    } finally { evidence.close(); }
  }

  private async runTool(toolName: string, args: Record<string, unknown>, simulate: boolean,
    checked: CheckedFile | undefined, key?: { idempotencyKey: string; header: string | null }): Promise<Record<string, unknown>> {
    const cwd = resolve(this.workspace, typeof args.cwd === "string" ? args.cwd : this.workspace);
    if (toolName === "fs.read" || toolName === "fs.write") {
      const path = resolve(this.workspace, typeof args.path === "string" ? args.path : "");
      if (!simulate && !checked) throw new Error("Missing checked ToolHub file path.");
      const file = { path, checkedPath: checked?.path ?? path, simulate };
      return toolName === "fs.read"
        ? executeFsRead({ ...file, identity: checked?.identity ?? null, root: checked?.root, folders: checked?.folders, maxBytes: Number(args.maxBytes ?? 200000) })
        : executeFsWrite({ ...file, root: checked?.root, content: String(args.content ?? "") });
    }

    if (toolName === "git.status") {
      const out = executeGit({ subcommand: "status", args: toolhubGitWords(toolName, args), cwd, simulate, timeoutMs: TOOLHUB_SPAWN_TIMEOUT_MS });
      return out;
    }

    if (toolName === "git.commit") {
      const commitArgs = toolhubGitWords(toolName, args);
      const out = executeGit({ subcommand: "commit", args: commitArgs, cwd, simulate, timeoutMs: TOOLHUB_SPAWN_TIMEOUT_MS });
      return out;
    }

    if (toolName === "git.push") {
      const pushArgs = toolhubGitWords(toolName, args);
      const out = executeGit({ subcommand: "push", args: pushArgs, cwd, simulate, timeoutMs: TOOLHUB_SPAWN_TIMEOUT_MS });
      return out;
    }

    if (toolName === "http.fetch") {
      const url = typeof args.url === "string" ? args.url : "";
      const method = args.method ? String(args.method) : "GET";
      const headers: Record<string, string> = {};
      if (args.headers && typeof args.headers === "object") {
        for (const [key, value] of Object.entries(args.headers as Record<string, unknown>)) {
          headers[key] = String(value);
        }
      }
      const body = typeof args.body === "string" ? args.body : undefined;
      const out = await executeHttpFetch({
        workspace: this.workspace,
        url,
        method,
        headers,
        body,
        simulate,
        ...(key?.header ? { idempotency: { header: key.header, key: key.idempotencyKey } } : {})
      });
      return out;
    }

    if (toolName === "process.spawn") {
      const { binary, argv, env } = commandInputs[toolName].parse(args);
      const out = executeProcessSpawn({
        binary,
        argv,
        cwd,
        env,
        simulate,
        timeoutMs: TOOLHUB_SPAWN_TIMEOUT_MS
      });
      return out;
    }

    throw new Error(`Unsupported tool implementation: ${toolName}`);
  }

  private settingsRefusal(tool: IntentContext["tool"], args: Record<string, unknown>, trusted: boolean): string | null {
    if (!trusted) return "Signed tool or action settings could not be verified";
    if (!Object.hasOwn(commandInputs, tool.name)) return null;
    const shape = commandArgumentError(tool.name, args, "toolhub");
    if (shape) return shape;
    const checked = this.validateToolArgs(tool, args, true, true);
    return checked.ok ? null : (checked.reason ?? "The command is outside the signed tool rules");
  }

  private validateToolArgs(tool: NonNullable<ReturnType<typeof findToolDefinition>>, args: Record<string, unknown>, simulate: boolean, commandIntent = false):
    { ok: boolean; reason?: string; file?: CheckedFile } {
    // Both paths check the submitted shape before reaching here. The native
    // Git surface supplies its own arguments and does not use these defaults.
    const effective = (tool.name === "git.status" || tool.name === "git.commit") && args.args === undefined && args.message === undefined
      ? { ...args, args: toolhubGitWords(tool.name, args) } : args;
    const verdict = validateToolRequest({ workspace: this.workspace, tool, args: effective, commandIntent });
    if (!verdict.ok || simulate || (tool.name !== "fs.read" && tool.name !== "fs.write")) return verdict;
    return checkFsTarget(this.workspace, resolve(this.workspace, typeof args.path === "string" ? args.path : ""), tool);
  }

  private auditDenied(
    intent: IntentRecord,
    auditType: string,
    message: string,
    opts?: {
      executionId?: string;
      executeAttempted?: boolean;
      executeWithoutTicketAttempted?: boolean;
      blastRadiusConsent?: ToolBlastRadiusConsent;
    }
  ): ToolExecutionResponse {
    const executionId = opts?.executionId ?? `exec_${randomUUID().replace(/-/g, "")}`;
    const ledger = openLedger(this.workspace);
    const sessionId = `toolhub-deny-${randomUUID()}`;
    const eventIds: string[] = [];
    // A validator's reason quotes the agent's arguments (`path '...' not in allowlist`) and so does the consent: in an
    // opted-in workspace both are stored redacted, in payload and meta, and the digest is over the redacted consent.
    const blastRadiusConsent = redactedEvidenceValue(this.workspace, opts?.blastRadiusConsent);
    const blastRadiusConsentHash = blastRadiusConsent ? sha256Hex(canonicalize(blastRadiusConsent)) : null;
    const storedMessage = String(redactedEvidenceValue(this.workspace, message));

    try {
      ledger.startSession({
        sessionId,
        runtime: "unknown",
        binaryPath: "amc-toolhub",
        binarySha256: "toolhub"
      });
      const payload = {
        auditType,
        severity: "HIGH",
        message: storedMessage,
        intentId: intent.intentId,
        toolName: intent.request.toolName,
        agentId: intent.request.agentId,
        actionClass: intent.actionClass,
        requestedMode: intent.request.requestedMode,
        executeAttempted: opts?.executeAttempted ?? false,
        executeWithoutTicketAttempted: opts?.executeWithoutTicketAttempted ?? false,
        blastRadiusConsent,
        blastRadiusConsentHash
      };
      const id = ledger.appendEvidence({
        sessionId,
        runtime: "unknown",
        eventType: "audit",
        payload: JSON.stringify(payload),
        payloadExt: "json",
        inline: true,
        meta: {
          ...payload,
          trustTier: "OBSERVED"
        }
      });
      eventIds.push(id);
      this.appendOutcomeSignal({
        ledger,
        sessionId,
        intent,
        category: "Functional",
        metricId: "toolhub.execute_success",
        value: false,
        meta: {
          auditType
        }
      });
      if (intent.request.workOrderId) {
        this.appendOutcomeSignal({
          ledger,
          sessionId,
          intent,
          category: "Functional",
          metricId: "workorder.failed",
          value: true,
          meta: {
            auditType
          }
        });
      }
      this.appendOutcomeSignal({
        ledger,
        sessionId,
        intent,
        category: "Brand",
        metricId: "execution.denied",
        value: true,
        meta: {
          auditType
        }
      });
      if (opts?.executeWithoutTicketAttempted) {
        const attemptId = ledger.appendEvidence({
          sessionId,
          runtime: "unknown",
          eventType: "audit",
          payload: JSON.stringify({
            auditType: "EXECUTE_WITHOUT_TICKET_ATTEMPTED",
            severity: "HIGH",
            message: storedMessage,
            intentId: intent.intentId,
            toolName: intent.request.toolName,
            agentId: intent.request.agentId,
            actionClass: intent.actionClass,
            blastRadiusConsent,
            blastRadiusConsentHash
          }),
          payloadExt: "json",
          inline: true,
          meta: {
            auditType: "EXECUTE_WITHOUT_TICKET_ATTEMPTED",
            severity: "HIGH",
            intentId: intent.intentId,
            toolName: intent.request.toolName,
            agentId: intent.request.agentId,
            actionClass: intent.actionClass,
            blastRadiusConsent,
            blastRadiusConsentHash,
            trustTier: "OBSERVED"
          }
        });
        eventIds.push(attemptId);
      }
      ledger.sealSession(sessionId);
    } finally {
      ledger.close();
    }

    const execution: ExecutionRecord = {
      executionId,
      ts: Date.now(),
      intentId: intent.intentId,
      agentId: intent.request.agentId,
      toolName: intent.request.toolName,
      requestedMode: normalizeMode(intent.request.requestedMode),
      effectiveMode: "SIMULATE",
      allowed: false,
      reasons: [message],
      result: {
        error: message,
        auditType
      },
      eventIds
    };
    if (!this.executions.has(executionId)) this.executions.set(executionId, execution);

    return {
      executionId,
      agentId: intent.request.agentId,
      allowed: false,
      effectiveMode: "SIMULATE",
      result: execution.result,
      reasons: execution.reasons
    };
  }
}
