import { openAgentSession, resumeAgentSession, type OrderedAgentSession, type AgentSessionInit } from "../agent/agentSession.js";
import type { AgentToolset } from "../agent/agentToolset.js";
import { withReadingHelpers, type ReadingHelpers } from "../agent/readingHelpers.js";
import { EMPTY_TOOL_SEAM } from "../agent/toolSeam.js";
import { gateToolCallsOnApproval, type ToolApprovalGateOptions } from "../agent/approvalGate.js";
import { ApprovalSeam } from "../approvals/seam/approvalSeam.js";
import type { SessionService } from "../session/sessionService.js";
import type { RecoveryClaimant } from "../session/sessionRecovery.js";
import { mountNativeMcpServerForSession, type MountedNativeMcpServer } from "../mcp/nativeMcpClient.js";
import { MCP_NEEDED_WORDS, mcpNeedsFrom } from "../mcp/mcpNeeds.js";
import { McpServerNeeded, mountChosenServers } from "../mcp/mountChosenServers.js";
import { recordNativeMcpPinAudit } from "../mcp/nativeMcpAudit.js";
import { NativeMcpConfigError, reviewNativeMcpConfigurations, reviewedNativeMcpApprovalOptions, resolveNativeMcpServer, type LoadedNativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import { disabledNativeMcpSampling } from "../mcp/nativeMcpSampling.js";
import { NativeMcpSamplingRefused } from "../mcp/nativeMcpServerSampling.js";
import { bindNativeMcpResourceStatus, projectNativeResourceStatus, type NativeMcpResourceSource } from "../prompt/context/nativeResourceStatus.js";
import { signedRuleFor } from "../rules/commandQuestions.js";
import { workspaceSkillRoots } from "../skills/skillTurn.js";
import { NativeUpdatePolicyRefused } from "../lifecycle/admitNativeUpdate.js";
import { ACP_ERROR, AcpFailure } from "./acpErrors.js";
import { EDITOR_SERVERS_LEFT_OUT } from "./acpClientServers.js";
import { PersonWaits } from "./acpPersonWait.js";
import type { AcpAgentSession } from "./acpRuntimeContracts.js";

/** Reuse the native pipeline/approval engine and bind extensions to its actual session writer. */
export async function prepareAcpNativeSession(options: {
  readonly session: AgentSessionInit & { readonly sessionId: string };
  readonly claimant?: RecoveryClaimant;
  readonly approval?: ToolApprovalGateOptions;
  /** Helpers that a person switched on for this chat. */
  readonly helpers?: ReadingHelpers;
  readonly mcp?: LoadedNativeMcpConfiguration | readonly LoadedNativeMcpConfiguration[];
  readonly credentialsHome?: string;
  readonly credentialsFile?: string;
  readonly signal: AbortSignal;
  readonly onApprovalRaised: (event: { readonly approvalId: string; readonly approvalRequestId: string; readonly toolCallId: string }) => void;
  /** Recorded on every approval request this session raises (P1-78). */
  readonly initiator: string;
}): Promise<AcpAgentSession> {
  if (options.signal.aborted) throw new Error("Native session preparation was cancelled.");
  // Re-read before composing readiness. No process or session is created merely
  // to discover whether the caller's reviewed MCP-only subset is supported.
  const configs = options.mcp === undefined ? [] : "path" in options.mcp ? [options.mcp] : options.mcp;
  if (configs.length && (!options.approval || options.session.tools !== "workspace")) throw new Error("Native MCP requires explicit workspace tools and signed approvals.");
  const reviewed = options.approval ? reviewNativeMcpConfigurations(configs.map(config => config.path), configs.map(config => config.sha256),
    options.session.workspace, options.approval.actionClass) : [];
  // Which of them a person ticked for this chat, and which may fail, says only AMC's own page. An editor that names a server
  // gets it, or no session, and never beside a fixed list of tools.
  const needs = mcpNeedsFrom();
  const chosen = reviewed.filter(({ config }) => Object.hasOwn(needs ?? {}, config.config.server.id))
    .flatMap(({ review }) => review.capabilities.map(({ name }) => name).filter(name => name.startsWith("mcp_")));
  const binding: { value?: { readonly session: SessionService; readonly toolset: AgentToolset | null } } = {};
  const mcpStatus: NativeMcpResourceSource[] = [];
  const waits = new PersonWaits(options.session.workspace, options.session.agentId);
  const chat: AgentSessionInit & { sessionId: string } = {
    ...options.session,
    ...(reviewed.length ? { additionalCapabilities: reviewed.flatMap(entry => entry.review.capabilities) } : {}),
    ...(chosen.length ? { chosenBesideList: chosen } : {}),
    resourceStatus: () => ({
      ...projectNativeResourceStatus({ mcp: mcpStatus, skillRoots: workspaceSkillRoots(options.session.workspace) }),
      extensions: options.session.resourceStatus?.().extensions ?? null
    }),
    // bindTools below gates every call (EMPTY_TOOL_SEAM included) whenever an approval is configured, so the prompt may say so.
    approvalGated: options.approval !== undefined,
    // HP-20: what the scan found in the mounted servers' descriptions, recorded at the first step (ACP and Studio).
    untrustedFindings: () => mounts.flatMap(mount => mount.untrustedFindings),
    bindTools: context => {
      binding.value = context;
      const inner = context.toolset?.seam ?? EMPTY_TOOL_SEAM;
      if (!options.approval) return inner;
      const approval = new ApprovalSeam({ session: context.session, workspace: options.session.workspace,
        agentId: options.session.agentId, initiator: options.initiator, ...(options.approval.refuses ? { refuses: true as const } : {}), onRaised: event => { waits.raised(event); options.onApprovalRaised(event); } });
      return waits.timeCalls(gateToolCallsOnApproval(inner, waits.track(approval), { ...options.approval, remarks: false, signedRule: call => signedRuleFor(options.session.workspace, call),
        ...(options.session.journalAllCalls ? { detached: true } : {}), ...reviewedNativeMcpApprovalOptions(reviewed) }));
    }
  };
  const helped = options.helpers && withReadingHelpers(chat, options.helpers, options.approval, options.initiator, waits), init = helped?.init ?? chat;
  let session: OrderedAgentSession;
  try { session = options.claimant ? resumeAgentSession({ ...init, claimant: options.claimant }) : openAgentSession(init); }
  catch (error) {
    if (error instanceof NativeUpdatePolicyRefused) throw new AcpFailure(ACP_ERROR.startupRefused, error.message, { reason: error.code });
    throw error;
  }
  const serverLifetime = new AbortController();
  const abortPreparation = () => serverLifetime.abort();
  options.signal.addEventListener("abort", abortPreparation, { once: true });
  const mounts: MountedNativeMcpServer[] = [];
  try {
    if (options.claimant) await session.reconcileOnResume(options.signal);
    if (reviewed.length) {
      const context = binding.value;
      const toolset = context?.toolset;
      if (!context || !toolset || !options.approval || options.session.tools !== "workspace") throw new Error("Native MCP requires explicit workspace tools and signed approvals.");
      const disabled = disabledNativeMcpSampling(context.session);
      const started = await mountChosenServers({ servers: reviewed, needs, signal: serverLifetime.signal, chat: context.session.sessionId, amcHome: options.credentialsHome, start: async ({ config, review }, signal, direct) => {
        const server = await resolveNativeMcpServer(config.config, { workspace: options.session.workspace,
          ...(options.credentialsHome === undefined ? {} : { credentialsHome: options.credentialsHome }),
          ...(options.credentialsFile === undefined ? {} : { credentialsFile: options.credentialsFile }) });
        if (options.signal.aborted) throw new Error("Native MCP preparation was cancelled.");
        return mountNativeMcpServerForSession({ server, workspace: options.session.workspace, agentId: options.session.agentId,
          toolset, ...review, direct, signal }, { enabled: false, noteDisabled: () => disabled(server.id),
            async handle() { throw new NativeMcpSamplingRefused("Sampling is disabled for ACP sessions.", -32601); } });
      } });
      mounts.push(...started.mounted.map(({ mount }) => mount));
      mcpStatus.push(...mounts.map(mount => bindNativeMcpResourceStatus(mount, toolset.registry, options.session.agentId)));
      for (const { config, why } of started.leftOut) recordNativeMcpPinAudit(options.session.workspace, { serverId: config.config.server.id, configDigest: config.sha256, status: "left-out", reason: why },
        meta => context.session.recordProjectedEvidence({ eventType: "audit", payload: "", meta }));
    }
    if (options.signal.aborted) throw new Error("Native session preparation was cancelled.");
  } catch (error) {
    serverLifetime.abort();
    await Promise.allSettled(mounts.map(mount => mount.close()));
    try { if (options.claimant) await session.release?.(); else await session.close(); } catch { /* evidence remains authoritative */ }
    // A reviewed config refused while mounting (credential, OAuth) keeps its stable code: the client
    // gets the same coded refusal as at startup review, not a generic internal fault.
    if (error instanceof McpServerNeeded) throw new AcpFailure(ACP_ERROR.startupRefused, `${error.id} did not start, and ${MCP_NEEDED_WORDS}`, { reason: "mcp-server-needed" });
    if (error instanceof NativeMcpConfigError) throw new AcpFailure(ACP_ERROR.startupRefused, error.message, { reason: error.code });
    throw error;
  } finally { options.signal.removeEventListener("abort", abortPreparation); }

  let finishing: Promise<void> | undefined;
  const finish = (release: boolean): Promise<void> => {
    if (finishing) return finishing;
    finishing = (async () => {
      serverLifetime.abort();
      const closed = await Promise.allSettled(mounts.map(mount => mount.close()));
      // Registry removal precedes teardown; no extension can keep issuing
      // pipeline calls after the session writer is sealed or released.
      if (release) await session.release?.(); else await session.close();
      if (closed.some(result => result.status === "rejected")) throw new Error("Native MCP cleanup did not complete cleanly; inspect the process before reusing this session.");
    })();
    return finishing;
  };
  return { ...session, personWait: () => waits.current(), ...(helped && { stopHelper: helped.stop }),
    backgroundCommands: () => binding.value?.toolset?.background.list() ?? [],
    // First the record. If it cannot be written, nothing is stopped and the person hears it.
    stopBackgroundCommand: (id, by) => binding.value?.toolset?.background.stop(id, () => { binding.value!.session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: {
      kind: "background-command/stopped-by-person", version: 1, jobId: id, surface: by.surface, principalRef: by.principalRef } }); }) ?? false,
    noteServersLeftOut: names => { binding.value?.session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: EDITOR_SERVERS_LEFT_OUT, servers: names } }); },
    // Tool invocations receive the native turn signal. Cancelling one prompt
    // must not permanently abort the reviewed mount needed by the next prompt.
    // The server lifetime is stopped only by preparation failure or teardown.
    cancel: (cause, by) => { session.cancel(cause, by); },
    close: () => finish(false), release: () => finish(true) };
}
