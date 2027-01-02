/**
 * `amc ask --shape`: the answer is an object that a program can read. The AI gets one function with the shape as its only
 * tool. AMC checks the call on this computer, asks once more when it does not fit, and ends the turn when it does.
 *
 * It runs through `openAgentSession` and not through `LlmRuntime.structured`: that one checks the budget, the allowed AIs
 * and the address, but a hook that may refuse a question, a retired agent and an untrusted folder are checked before it.
 */
import { BUSY_AT_START, busyWords, recordsBusy } from "../../ledger/recordsBusy.js";
import { randomUUID } from "node:crypto";
import { amcVersion } from "../../version.js";
import { openAgentSession, type AgentPromptResult, type OrderedAgentSession } from "../../agent/agentSession.js";
import { nativeFailureGuidance } from "../../agent/nativeFailureGuidance.js";
import { readAgentRunSummary } from "../../agent/runReport.js";
import type { AgentToolSeam, ToolCallOutcome } from "../../agent/toolSeam.js";
import { loadNativeImageFiles } from "../../attachments/nativeImageFiles.js";
import { nativeRouteFor, paramsFor } from "../../cli-agent-options.js";
import { LocalCredentialsService } from "../../credentials/localCredentialsService.js";
import { AdapterRegistry } from "../../llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../../llm/adapter/llmRuntime.js";
import { withoutPlaceholders } from "../../prompt/agentContextPluginFile.js";
import { AGENT_RULES_UNREADABLE, agentRulesText } from "../../prompt/context/agentRulesContext.js";
import { projectEnvAdmitted } from "../../security/workspaceTrust.js";
import type { SessionService } from "../../session/sessionService.js";
import { assertNoDuplicateJsonKeys } from "../../utils/json.js";
import { sha256Hex } from "../../utils/hash.js";
import { RUN_EXIT_CODES } from "../agentLoopOutputOptions.js";
import type { usualThinking } from "../../setup/nativeChatDefaults.js";
import type { AskAi } from "./askAi.js";
import { plainLine, type AskResult } from "./askAnswer.js";
import { AskRefusal, ENDED, PROBLEMS } from "./askWords.js";
import { shapeNote, type Shape } from "./shapeFile.js";

const ANSWER_SHAPE = "ANSWER_SHAPE", ANSWER_SHAPE_RESULT = "ANSWER_SHAPE_RESULT";
const OUTPUT = "amc_output", TRIES = 2;
const NO_SHAPES = "This AI cannot fill in a shape through AMC. Choose another one with --ai.";
export const NO_PICTURES = "This AI cannot look at pictures through AMC. Choose another one with --ai.";
const TOO_LONG = "The answer reached its longest length before the object was complete. AMC printed nothing. Ask for less, or choose another AI with --ai.";
const WRONG_TWICE = (record: string): string => `The AI answered twice, and both answers had the wrong shape. AMC printed nothing. Both are in record ${record.slice(0, 8)}.`;
const PERSONA = `Answer with one call of the function ${OUTPUT}. Take every value from the question and its files. Never make up a value.`;

export interface ShapeQuestion {
  readonly folder: string; readonly agentId: string; readonly ai: AskAi; readonly question: string; readonly shape: Shape;
  readonly route: { readonly baseUrl?: string; readonly credential?: string };
  readonly maxTokens: number; readonly flags?: ReturnType<typeof usualThinking>["flags"]; readonly images?: readonly string[];
}
export interface ShapeAnswer { readonly result: AskResult; readonly value: Readonly<Record<string, unknown>> | null; readonly problem: string | null }

/** The whole answer, without the one code fence that many AIs put around an object. */
const unfenced = (text: string): string => /^\s*```(?:json)?[ \t]*\n([\s\S]*?)\n[ \t]*```\s*$/i.exec(text)?.[1] ?? text;

/**
 * The one function. It does nothing but look at the object: it opens no file and reaches no address. `spoken`: an AI that
 * did not call it can write the object as its whole answer.
 */
function outputOnly(shape: Shape, priorText: () => readonly string[]): { readonly seam: AgentToolSeam; readonly state: { requests: number; value: Readonly<Record<string, unknown>> | null }; readonly spoken: (answer: AgentPromptResult) => void } {
  const state: { requests: number; value: Readonly<Record<string, unknown>> | null } = { requests: 0, value: null };
  let calls = 0, prefix = "";
  const read = (raw: string): Readonly<Record<string, unknown>> | null => {
    try {
      assertNoDuplicateJsonKeys(raw);
      const value: unknown = JSON.parse(raw);
      return typeof value === "object" && value !== null && !Array.isArray(value) && shape.fits(value) ? value as Record<string, unknown> : null;
    } catch { return null; }
  };
  const spoken = (answer: AgentPromptResult): void => {
    if (answer.ok && answer.turnEndReason === "complete" && calls === 0 && answer.text.startsWith(prefix))
      state.value ??= read(unfenced(answer.text.slice(prefix.length)));
  };
  return { state, spoken, seam: {
    schemas: () => [{ name: OUTPUT, description: "Submit the final answer once as an object matching this schema.", parameters: shape.schema }],
    prepareStep: async () => {
      // A retry after a tool call shares the turn. prompt() joins its text blocks with newlines.
      // Only the words of the new step can supply the object.
      if (calls > 0) {
        const before = priorText();
        if (before.length) prefix = before.join("\n") + "\n";
      }
      state.requests += 1;
      calls = 0;
      state.value = null;
      return () => undefined;
    },
    executionMode: () => "exclusive",
    execute: async (request): Promise<ToolCallOutcome> => {
      calls += 1;
      // Two objects in one answer are no answer: nobody can say which one counts.
      state.value = calls === 1 && request.toolName === OUTPUT ? read(request.rawArguments) : null;
      const right = state.value !== null;
      return { outcome: right ? "OK" : "ERROR", exitCode: null, timedOut: false, denied: false, concludesTurn: right || state.requests >= TRIES,
        content: right ? "Output accepted." : `Submit one object matching the output schema, with one call of ${OUTPUT}.` };
    }
  } };
}

function howItEnded(answer: AgentPromptResult, record: string, summary?: string): { readonly exitCode: number; readonly ended: string; readonly problem: string } {
  if (!answer.ok) {
    const code = answer.failureCodes?.at(-1), known = code === undefined ? undefined : PROBLEMS[code];
    return { exitCode: RUN_EXIT_CODES.failed, ended: "error", problem: known ?? (code === undefined ? ENDED[1]! : nativeFailureGuidance(code, undefined, summary).summary) };
  }
  const ended = answer.turnEndReason ?? "error";
  if (ended === "cancelled") return { exitCode: RUN_EXIT_CODES.cancelled, ended, problem: ENDED[3]! };
  if (ended === "blocked") return { exitCode: RUN_EXIT_CODES.blocked, ended, problem: ENDED[5]! };
  if (ended === "max_tokens") return { exitCode: RUN_EXIT_CODES.bounded, ended, problem: TOO_LONG };
  return { exitCode: RUN_EXIT_CODES.failed, ended, problem: WRONG_TWICE(record) };
}

export async function askForShape(input: ShapeQuestion): Promise<ShapeAnswer> {
  const { folder, agentId, ai, shape } = input, registry = new AdapterRegistry(), rules = agentRulesText(folder, agentId);
  if (rules === null) throw new AskRefusal(AGENT_RULES_UNREADABLE);
  let route: ReturnType<typeof nativeRouteFor>;
  try { route = nativeRouteFor(ai.provider, { ...input.route, ...input.flags, patience: input.flags?.patience ?? "auto" }, ai.model ?? undefined, folder); } catch (error) { throw new AskRefusal(plainLine((error as Error).message)); }
  registry.register(route);
  const model = route.models?.[0] ?? "", can = registry.pin({ providerId: route.providerId, model }).capabilities;
  if (can?.usage !== "reported-required" || can.features["tool-calls"] !== "supported") throw new AskRefusal(NO_SHAPES);
  if (input.images?.length && can.features["image-input"] !== "supported") throw new AskRefusal(NO_PICTURES);
  let images: ReturnType<typeof loadNativeImageFiles>;
  try { images = loadNativeImageFiles(input.images, route.providerId); } catch (error) { throw new AskRefusal(plainLine((error as Error).message)); }

  const credentials = new LocalCredentialsService({ projectDir: folder, watch: false, projectEnvAdmitted, needs: [route.credentialRef] });
  const record = randomUUID();
  const { seam, state, spoken } = outputOnly(shape, () => readAgentRunSummary(folder, record, "idle").assistantText);
  let writer: SessionService | undefined, session: OrderedAgentSession | undefined;
  const note = (auditType: string, meta: Record<string, unknown>): void => { writer!.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType, ...meta } }); };
  const stop = (signal: NodeJS.Signals): void => { session?.cancel({ kind: "user" }, `signal:${signal}`); };
  try {
    try {
      session = openAgentSession({ workspace: folder, agentId, sessionId: record, systemPrompt: rules === "" ? PERSONA : `${PERSONA}\n\n${withoutPlaceholders(rules)}`, tools: "none", verifyOnStop: false, maxSteps: TRIES,
        harnessVersion: amcVersion, compositionDigest: sha256Hex(JSON.stringify({ surface: "ask-shape", provider: route.providerId, model, shape: shape.shapeSha256, maxTokens: input.maxTokens })),
        policyDigest: sha256Hex(JSON.stringify({ tools: "none", output: OUTPUT })),
        route: { providerId: route.providerId, model, params: paramsFor(route.providerId, input.maxTokens, { ...(input.route.baseUrl === undefined ? {} : { baseUrl: input.route.baseUrl }), ...input.flags, model, workspace: folder, agentId }) },
        makeLlm: own => new LlmRuntime({ session: own, registry, credentials }),
        bindTools: ({ session: own }) => { writer = own; return seam; } });
    } catch (error) { throw new AskRefusal(recordsBusy(error) ? busyWords(BUSY_AT_START) : plainLine(error instanceof Error ? error.message : ENDED[1]!)); }
    process.on("SIGINT", stop); process.on("SIGTERM", stop);
    note(ANSWER_SHAPE, shapeNote(shape, folder));
    let answer = await session.prompt(input.question, images);
    spoken(answer);
    if (answer.ok && answer.turnEndReason === "complete" && state.value === null && state.requests < TRIES) {
      note("automatic-schema-retry", {}); // The next words come from AMC, not from the person.
      answer = await session.prompt(`[AMC automatic schema retry] Use ${OUTPUT} once to return a matching object.`);
      spoken(answer);
    }
    const value = answer.ok && answer.turnEndReason === "complete" ? state.value : null;
    note(ANSWER_SHAPE_RESULT, { fits: value !== null, requests: state.requests, ...(value === null ? {} : { answerSha256: sha256Hex(JSON.stringify(value)) }) });
    const summary = readAgentRunSummary(folder, record, "idle");
    const { exitCode, ended, problem } = value === null ? howItEnded(answer, record, summary.diagnostics?.at(-1)?.guidance.summary) : { exitCode: RUN_EXIT_CODES.ok, ended: "complete", problem: null };
    return { value, problem, result: { exitCode, record, ended, answer: value ?? "", usage: summary.usage ?? null } };
  } finally {
    process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop);
    try { await session?.close(); } finally { credentials.close(); }
  }
}
