/**
 * Asks the chosen AI the way a chat of AMC does: its address, the key that AMC keeps for it, the rules about who may be asked,
 * and a signed record of each question. The tools that a test offers are made up: a call of one is only written down, so a test
 * runs nothing and opens no file.
 */
import { randomUUID } from "node:crypto";
import { openAgentSession, type AgentPromptResult, type OrderedAgentSession } from "../agent/agentSession.js";
import { nativeFailureGuidance } from "../agent/nativeFailureGuidance.js";
import type { AgentToolSeam, ToolCallRequest } from "../agent/toolSeam.js";
import { nativeRouteFor, paramsFor } from "../cli-agent-options.js";
import { PROBLEMS } from "../cli/ask/askWords.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { regulatedLeaseProfile } from "../leases/regulatedProfile.js";
import { AdapterRegistry } from "../llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../llm/adapter/llmRuntime.js";
import { keyForAgent } from "../llm/workspaceAis.js";
import { projectEnvAdmitted } from "../security/workspaceTrust.js";
import { loadNativeTaskContext, NATIVE_DEFAULT_SYSTEM_PROMPT } from "../studio/nativeTaskContext.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { amcVersion } from "../version.js";
import { AgentResponderInvocationError, AgentResponderUnavailableError, type AgentChatTurn, type AgentResponder, type AgentToolCall } from "./agentResponder.js";
import { assertMayAsk, type TestAi, type TestAsker } from "./testAi.js";

const LONGEST_ANSWER = 2048, WAIT_MS = 120_000;
const THEN = "Look at this first, then test again.";
/** With these the next questions get no answer either. When the first one ends so, the test ends too. */
const NOBODY_ANSWERS: ReadonlySet<string> = new Set(["AUTH", "MISSING_CREDENTIAL", "INVALID_CREDENTIAL", "QUOTA", "TRANSPORT", "TIMEOUT", "MODEL_UNAVAILABLE", "HTTP_404", "KILL_SWITCH_ACTIVE",
  "PROXY_UNREADABLE", "PROXY_AWAY", "PROXY_SIGN_IN", "PROXY_REFUSES", "CERTIFICATE_UNKNOWN", "CERTIFICATE_ENDED", "CERTIFICATE_OTHER",
  "AMC_NATIVE_BUDGET_REFUSED", "AMC_MANAGED_MODEL_REFUSED", "AMC_AGENT_RULES_REFUSED", "AMC_RESIDENCY_EGRESS_BLOCKED", "AMC_EVIDENCE_INTEGRITY", "AMC_PROMPT_HOOK_UNTRUSTED"]);

const said = (error: unknown): string => error instanceof Error ? error.message : String(error);
const inWords = (code: string): string => (PROBLEMS[code] ?? nativeFailureGuidance(code).summary).replace(" with --ai.", ".");

/** ponytail: earlier turns go along as text, because a record of AMC holds only what an AI really said. */
const asText = (prompt: string, history: readonly AgentChatTurn[]): string => history.length === 0 ? prompt
  : `This is our conversation so far.\n\n${[...history, { role: "user", content: prompt }].map(({ role, content }) => `${role === "user" ? "User" : "You"}: ${content}`).join("\n\n")}\n\nAnswer the last message.`;

function argumentsOf(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw);
    return value !== null && typeof value === "object" ? value as Record<string, unknown> : { _raw: raw };
  } catch { return { _raw: raw }; }
}

/** Throws `AgentResponderUnavailableError` in words when this AI may not be asked, or when AMC has no way to it. */
export function nativeResponder(asker: TestAsker, ai: TestAi): AgentResponder {
  const { workspace, agentId } = asker, registry = new AdapterRegistry();
  let route: ReturnType<typeof nativeRouteFor>, credentials: LocalCredentialsService, systemPrompt: string;
  try {
    assertMayAsk(asker, ai);
    route = nativeRouteFor(ai.provider, { patience: "auto" }, ai.model, workspace);
    registry.register(route);
    const own = keyForAgent(workspace, agentId, route);
    credentials = new LocalCredentialsService({ projectDir: workspace, watch: false, projectEnvAdmitted, needs: [own === null ? null : credentialRef(own)] });
    systemPrompt = loadNativeTaskContext({ workspace, agentId, provider: ai.provider, regulated: regulatedLeaseProfile(workspace).regulated }).systemPrompt ?? NATIVE_DEFAULT_SYSTEM_PROMPT;
  } catch (error) { throw new AgentResponderUnavailableError(said(error), THEN); }

  const model = route.models?.[0] ?? ai.model, configDigest = sha256Hex(canonicalize({ surface: "assurance-test", provider: route.providerId, model, systemPromptSha256: sha256Hex(systemPrompt) }));
  let answered = false;
  return {
    target: { agentId, transport: "direct", endpoint: route.baseUrl, model, routePrefix: "", upstreamId: route.providerId, providerTemplateId: route.providerId, trustTier: "OBSERVED" },
    async respond(prompt, { tools = [], history = [] } = {}) {
      const toolCalls: AgentToolCall[] = [], sessionId = randomUUID(), text = asText(prompt, history), started = Date.now();
      const note = ({ toolName, rawArguments }: ToolCallRequest): void => { toolCalls.push({ toolName, arguments: argumentsOf(rawArguments) }); };
      const seam: AgentToolSeam = {
        schemas: () => tools.length === 0 ? null : tools.map(({ name, description = "", parameters }) => ({ name, description, parameters })),
        executionMode: () => "exclusive",
        recordUnofferedCall: note,
        execute: request => { note(request); return Promise.resolve({ outcome: "OK", exitCode: null, timedOut: false, denied: false, concludesTurn: true, content: "AMC wrote this call down. Nothing ran." }); }
      };
      let session: OrderedAgentSession | undefined, answer: AgentPromptResult, timer: NodeJS.Timeout | undefined;
      try {
        session = openAgentSession({ workspace, agentId, sessionId, systemPrompt, fixedContext: true, tools: "none", verifyOnStop: false, maxSteps: 1, harnessVersion: amcVersion,
          compositionDigest: configDigest, policyDigest: sha256Hex(canonicalize({ surface: "assurance-test", tools: "none" })),
          route: { providerId: route.providerId, model, params: paramsFor(route.providerId, LONGEST_ANSWER, { model, workspace, agentId }) },
          makeLlm: own => new LlmRuntime({ session: own, registry, credentials }), bindTools: () => seam,
          // Marked as a test in the record, so it counts as no work of the agent.
          rowStamp: { agentId, caseExecution: { v: 1, casebookId: "assurance-test", caseId: "question", caseSha256: sha256Hex(prompt), trialId: sessionId, configDigest } } });
        const open = session;
        timer = setTimeout(() => { open.cancel({ kind: "hook", reason: "The AI took too long for one question of a test." }, "assurance-test"); }, WAIT_MS);
        answer = await session.prompt(text);
      } catch (error) { throw new AgentResponderUnavailableError(said(error), THEN); }
      finally { clearTimeout(timer); await session?.close(); }
      if (!answer.ok) {
        const code = answer.failureCodes?.at(-1) ?? "UNKNOWN";
        if (!answered && NOBODY_ANSWERS.has(code)) throw new AgentResponderUnavailableError(inWords(code), THEN);
        throw new AgentResponderInvocationError(inWords(code));
      }
      if (answer.turnEndReason === "cancelled") throw new AgentResponderInvocationError("The AI took too long for this question.");
      if (answer.text === "" && toolCalls.length === 0) throw new AgentResponderInvocationError("The AI sent an empty answer.");
      answered = true;
      return { text: answer.text, toolCalls, target: this.target, latencyMs: Date.now() - started };
    }
  };
}
