/**
 * Helpers in a chat with a folder. The AI of the chat may hand a task to other AIs that read and search in the folder,
 * several at once. A person switches them on for the chat (`chat.helpers`).
 *
 * A helper works under the chat: the same AI, key, words and limits, and the same fixed list of tools. It gets only the
 * ones that read, unless the person chose "Do what this chat may do" (`chat.helpers.may`). Its questions are the ones of
 * the chat, and the chat shows them under its name. It has a signed record of its own. What it says comes back to the AI
 * as data.
 */
import { readDisplayEvents } from "../budgets/displayEvents.js";
import { aboutCost, priorUse, requestsOf } from "../budgets/aboutUsage.js";
import { projectNativeCost, sentRequests } from "../budgets/nativeCostProjection.js";
import { searchesUsd } from "../budgets/searchCost.js";
import type { EvidenceEvent } from "../types.js";
import type { HelperLimits } from "../settings/chat/helpers.js";
import type { AgentDefinition } from "./agentDefinitions.js";
import type { AgentSessionInit } from "./agentSession.js";
import type { ToolApprovalGateOptions } from "./approvalGate.js";
import type { SteeringOwner } from "./steering.js";
import { helpersThatAsk, type WaitsForPerson } from "./helperQuestions.js";
import { rootIdentity } from "./delegationIdentity.js";
import { NATIVE_DELEGATION_CAPABILITIES } from "./nativeToolCapabilities.js";
import { createDriverRunner } from "./subagentRunner.js";
import { NOT_STARTED, type RunningDelegations, type SubagentRunner } from "./subagentSpawn.js";
import { childRunLimits, limitFamily, type LimitFamily, type RunLimits } from "./runLimits.js";
import { EMPTY_TOOL_SEAM } from "./toolSeam.js";

export interface ReadingHelpers extends HelperLimits {
  /** The rules of the workspace can change while a chat is open. Asked before each helper starts. */
  readonly refusal: () => string | null;
  /** What a request of a helper asks the AI for, when the person chose another level of thinking for helpers. */
  readonly params?: Record<string, unknown>;
  /** The kinds of helper of the folder (agentDefinitionWriter.ts). The AI may name one, and that only takes rights away. */
  readonly definitions?: ReadonlyMap<string, AgentDefinition>;
}

const DELEGATE = NATIVE_DELEGATION_CAPABILITIES.filter(({ name }) => name === "delegate");

export interface ChatWithHelpers<S> {
  /** The same chat, whose AI may also ask helpers. */
  readonly init: S;
  /** Ends one helper; the others and the answer go on. The record of the chat says who did it. */
  stop(helperId: string, by: SteeringOwner): "stopped" | "finished";
}

/** A chat that is opened again goes on with the count of the helpers that it had before. */
function countEarlier(family: LimitFamily, limits: RunLimits, workspace: string, chat: readonly EvidenceEvent[]): void {
  const earlier = new Set(chat.filter(row => row.event_type === "agent_delegation_started").map(row => String((JSON.parse(row.meta_json) as { childSessionId?: unknown }).childSessionId)));
  if (earlier.size === 0) return;
  const rows = readDisplayEvents(workspace).filter(row => earlier.has(row.session_id)), sent = sentRequests(rows), requests = requestsOf(sent);
  for (const id of earlier) {
    const prior = priorUse(workspace, limits, rows.filter(row => row.session_id === id)), cost = projectNativeCost(sent, id);
    const about = limits.about ? aboutCost(workspace, requests, cost) : { ...cost, estimatedRequests: 0 };
    family.tokens += prior.priorTokens;
    family.usd += (about.attributedSubtotalUsd ?? 0) + searchesUsd(rows, session => session === id);
    if (prior.priorAbout || about.estimatedRequests > 0) family.about = true;
  }
}

/** `approval` is what the chat asks a person about. `waits` hears when a helper waits for one. */
export function withReadingHelpers<S extends AgentSessionInit & { readonly sessionId: string }>(init: S, helpers: ReadingHelpers,
  approval: ToolApprovalGateOptions | undefined, initiator: string, waits: WaitsForPerson): ChatWithHelpers<S> {
  const running: RunningDelegations = new Map(), asks = helpersThatAsk(waits), family = limitFamily();
  let chatSession: Parameters<NonNullable<AgentSessionInit["bindTools"]>>[0]["session"] | undefined;
  let composed: Parameters<NonNullable<AgentSessionInit["onComposed"]>>[0] | undefined;
  const stop: ChatWithHelpers<S>["stop"] = (helperId, by) => {
    const end = running.get(helperId);
    if (end === undefined) return "finished";
    // First the record. If it cannot be written, nothing is stopped and the person hears it.
    chatSession!.recordProjectedEvidence({ eventType: "audit", payload: "", meta: {
      kind: "delegation/stopped-by-person", version: 1, childSessionId: helperId, surface: by.surface, principalRef: by.principalRef } });
    end();
    return "stopped";
  };
  return { stop, init: { ...init, ...(init.runLimits === undefined ? {} : { runLimits: { ...init.runLimits, family } }),
    additionalCapabilities: [...(init.additionalCapabilities ?? []), ...DELEGATE],
    chosenBesideList: [...(init.chosenBesideList ?? []), ...DELEGATE.map(({ name }) => name)],
    onComposed: parts => { composed = parts; init.onComposed?.(parts); },
    bindTools: context => {
      const { session, toolset } = context;
      chatSession = session;
      if (init.runLimits !== undefined) countEarlier(family, init.runLimits.limits, init.workspace, session.readEvents());
      if (toolset !== null) {
        // The prompt and the control of the chat are ready only after its tools, so the runner is made at the first task.
        let runner: SubagentRunner | undefined;
        const { systemPrompt: _persona, ...chat } = init;
        const run: SubagentRunner = child => {
          const refused = composed === undefined ? "The chat is not ready to ask a helper." : helpers.refusal();
          if (composed === undefined || refused !== null) return Promise.resolve({ ok: false, text: "", reason: `${NOT_STARTED}${refused!}` });
          runner ??= createDriverRunner({ workspace: chat.workspace, makeLlm: chat.makeLlm, route: helpers.params === undefined ? chat.route : { ...chat.route, params: helpers.params },
            systemPrompt: composed.systemPrompt, hookControl: composed.hooks,
            harnessVersion: chat.harnessVersion, compositionDigest: chat.compositionDigest, policyDigest: chat.policyDigest,
            ...(chat.expectedToolsDigest === undefined ? {} : { expectedToolsDigest: chat.expectedToolsDigest }),
            ...(chat.toolNames === undefined ? {} : { toolNames: chat.toolNames }),
            ...(chat.composedApproval === undefined ? {} : { approvalMode: chat.composedApproval.mode }),
            ...(approval === undefined ? {} : { approvalGate: { ...approval, initiator } }), asks,
            ...(chat.leaseToken === undefined ? {} : { leaseToken: chat.leaseToken }),
            parentShell: toolset.readiness.shell, commandLimits: chat.commandLimits,
            ...(chat.webSearchProvider === undefined ? {} : { webSearchProvider: chat.webSearchProvider }),
            ...(chat.runLimits === undefined ? {} : { runLimits: childRunLimits(chat.runLimits.limits, family) }),
            config: { ...(chat.maxSteps === undefined ? {} : { maxStepsPerTurn: chat.maxSteps }) } });
          return runner(child).finally(() => asks.ended(child));
        };
        toolset.grantSubagents({ identity: rootIdentity(chat.agentId), session,
          runner: Object.assign(run, { hookControl: "inherited" as const }),
          ...(helpers.may === "chat" ? {} : { delegationScope: ["READ_ONLY"] }), maxDepth: 1, maxActiveChildren: helpers.atOnce, running, ...(helpers.definitions === undefined ? {} : { definitions: helpers.definitions }), stopConditions: [`timeout-ms:${helpers.minutes * 60_000}`] });
      }
      return init.bindTools?.(context) ?? toolset?.seam ?? EMPTY_TOOL_SEAM;
    } } };
}
