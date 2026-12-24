/**
 * Helpers in a chat with a folder. The AI of the chat may hand a task to other AIs that read and search in the folder,
 * several at once. A person switches them on for the chat (`chat.helpers`).
 *
 * A helper works under the chat: the same AI, key, words and limits, and the same fixed list of tools, of which it gets
 * only the ones that read. It has a signed record of its own. What it says comes back to the AI as data.
 */
import type { ApprovalAnswerer } from "../approvals/seam/approvalSeamTypes.js";
import type { HelperLimits } from "../settings/chat/helpers.js";
import type { AgentSessionInit } from "./agentSession.js";
import type { ToolApprovalGateOptions } from "./approvalGate.js";
import { rootIdentity } from "./delegationIdentity.js";
import { NATIVE_DELEGATION_CAPABILITIES } from "./nativeToolCapabilities.js";
import { createDriverRunner } from "./subagentRunner.js";
import type { SubagentRunner } from "./subagentSpawn.js";
import { EMPTY_TOOL_SEAM } from "./toolSeam.js";

export interface ReadingHelpers extends HelperLimits {
  /** The rules of the workspace can change while a chat is open. Asked before each helper starts. */
  readonly refusal: () => string | null;
}

const DELEGATE = NATIVE_DELEGATION_CAPABILITIES.filter(({ name }) => name === "delegate");

/** The chat shows only its own questions, so nobody could answer one of a helper. It gets its no at once and goes on. */
const NOBODY_SEES_IT: ApprovalAnswerer = { name: "helper-without-a-person", answer: async () => "deny" };

/** The same chat, whose AI may also ask helpers. `approval` is what the chat asks a person about. */
export function withReadingHelpers<S extends AgentSessionInit & { readonly sessionId: string }>(init: S, helpers: ReadingHelpers,
  approval: ToolApprovalGateOptions | undefined, initiator: string): S {
  let composed: Parameters<NonNullable<AgentSessionInit["onComposed"]>>[0] | undefined;
  return { ...init,
    additionalCapabilities: [...(init.additionalCapabilities ?? []), ...DELEGATE],
    chosenBesideList: [...(init.chosenBesideList ?? []), ...DELEGATE.map(({ name }) => name)],
    onComposed: parts => { composed = parts; init.onComposed?.(parts); },
    bindTools: context => {
      const { session, toolset } = context;
      if (toolset !== null) {
        // The prompt and the control of the chat are ready only after its tools, so the runner is made at the first task.
        let runner: SubagentRunner | undefined;
        const { systemPrompt: _persona, ...chat } = init;
        const run: SubagentRunner = child => {
          const refused = composed === undefined ? "The chat is not ready to ask a helper." : helpers.refusal();
          if (composed === undefined || refused !== null) throw new Error(refused!);
          runner ??= createDriverRunner({ workspace: chat.workspace, makeLlm: chat.makeLlm, route: chat.route,
            systemPrompt: composed.systemPrompt, hookControl: composed.hooks,
            harnessVersion: chat.harnessVersion, compositionDigest: chat.compositionDigest, policyDigest: chat.policyDigest,
            ...(chat.expectedToolsDigest === undefined ? {} : { expectedToolsDigest: chat.expectedToolsDigest }),
            ...(chat.toolNames === undefined ? {} : { toolNames: chat.toolNames }),
            ...(chat.composedApproval === undefined ? {} : { approvalMode: chat.composedApproval.mode }),
            ...(approval === undefined ? {} : { approvalGate: { ...approval, answerers: [NOBODY_SEES_IT], initiator } }),
            ...(chat.leaseToken === undefined ? {} : { leaseToken: chat.leaseToken }),
            parentShell: toolset.readiness.shell,
            config: { ...(chat.maxSteps === undefined ? {} : { maxStepsPerTurn: chat.maxSteps }) } });
          return runner(child);
        };
        toolset.grantSubagents({ identity: rootIdentity(chat.agentId), session,
          runner: Object.assign(run, { hookControl: "inherited" as const }),
          delegationScope: ["READ_ONLY"], maxDepth: 1, maxActiveChildren: helpers.atOnce, stopConditions: [`timeout-ms:${helpers.minutes * 60_000}`] });
      }
      return init.bindTools?.(context) ?? toolset?.seam ?? EMPTY_TOOL_SEAM;
    } };
}
