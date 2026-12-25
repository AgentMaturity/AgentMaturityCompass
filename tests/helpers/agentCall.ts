import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { agentToolset } from "../../src/agent/agentToolset.js";
import { STUB_PROVIDER_ID, STUB_PROVIDER_MODEL, stubProviderRoute, stubProviderTransport } from "../../src/agent/stubProvider.js";
import { approvalStatusPayload, cancelApprovalRequestForIntent, cliInitiator, decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { approvalModeGatedClasses, type ApprovalMode } from "../../src/approvals/approvalModes.js";
import { runComposedTurn, type ComposedToolSession, type ComposedTurnOptions } from "../../src/kernel/agentLoopRunner.js";
import { openLedger } from "../../src/ledger/ledger.js";
import type { UserRole } from "../../src/auth/roles.js";
import { signedRuleFor } from "../../src/rules/commandQuestions.js";
import { readEventPayload } from "../../src/session/eventPayload.js";
import { initToolsConfig, loadVerifiedToolsConfigSnapshot } from "../../src/toolhub/toolhubValidators.js";
import type { ToolDefinition } from "../../src/tools/toolTypes.js";
import type { ActionClass } from "../../src/types.js";

/** Somebody who answers a question. `userId` is also the name; roles decide whether the signed rule lets the answer count. */
export interface Voter { readonly userId: string; readonly roles: readonly UserRole[]; readonly decision?: "APPROVED" | "DENIED"; readonly mode?: "EXECUTE" | "SIMULATE" }
export interface AgentCallResult {
  /** The tool result the model got: OK, ERROR, DENIED … Null: the agent never came to the call. */
  readonly outcome: string | null;
  /** The words of this result, or else why the question to the AI company was refused. */
  readonly content: string;
  /** The tools a question was raised for. */
  readonly asked: readonly string[];
  readonly requestIds: readonly string[];
  /** Answers the approvals engine refused to record, in its words. */
  readonly refusedVotes: readonly string[];
}

/** One tool for each kind of action that a new workspace has no tool for, as a connected server would offer it. */
export const SENDING_TOOLS = { "test.send": "WRITE_HIGH", "test.deploy": "DEPLOY", "test.protect": "SECURITY", "test.pay": "FINANCIAL", "test.fetch": "NETWORK_EXTERNAL",
  "test.export": "DATA_EXPORT", "test.invite": "IDENTITY" } as const satisfies Readonly<Record<string, ActionClass>>;
export type SendingTool = keyof typeof SENDING_TOOLS;

/** A message that is there already, and one that breaks off so that nobody can say whether it arrived. */
export const ALREADY_SENT = "sent before", BREAKS_OFF = "breaks off";

/** Its effect is one line in `sent.txt`. */
const sendingTool = (name: string, actionClass: ActionClass): ToolDefinition => ({
  name, actionClass, description: "Send a message.",
  parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false },
  body: (execution) => {
    if (execution.effectiveMode === "SIMULATE") return { ok: true, output: "simulated", effect: "not_applied" };
    if (execution.arguments.text === ALREADY_SENT) return { ok: true, output: "nothing new", effect: "not_applied" };
    if (execution.arguments.text === BREAKS_OFF) throw new Error("the connection broke off");
    appendFileSync(join(execution.workspace, "sent.txt"), `${String(execution.arguments.text)}\n`);
    return { ok: true, output: "sent", effect: "applied" };
  },
});

/** Signs these tools into the workspace's own tool list, as an owner who connects such a tool does. */
export function switchOn(workspace: string, names: readonly SendingTool[]): void {
  const { config } = loadVerifiedToolsConfigSnapshot(workspace);
  if (!config) throw new Error("test fixture: the tool list does not verify");
  initToolsConfig(workspace, { tools: { ...config.tools, allowedTools: [...config.tools.allowedTools,
    ...names.map((name) => ({ name, actionClass: SENDING_TOOLS[name], requireExecTicket: false }))] } });
}

/** What these tools really sent, one line for each message. */
export const sentMessages = (workspace: string): string[] => {
  const path = join(workspace, "sent.txt");
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n") : [];
};

/**
 * One tool call of AMC's own agent, as in the product: the stand-in model asks for the tool, the real guards judge it, a
 * signed question is raised for every kind the chat's default approval mode asks about, and the voters answer it through
 * the approvals engine. When their answers leave the question open, it is taken back, so nobody waits.
 */
export async function agentCall(input: {
  readonly workspace: string; readonly agentId?: string; readonly tool: string; readonly args: Record<string, unknown>;
  readonly voters?: readonly Voter[];
  /** Runs once the question is raised, before anybody answers. */
  readonly beforeVotes?: (approvalRequestId: string) => void;
  /** Answers in place of `voters`, for instance through the routes of Studio. */
  readonly answerWith?: (approvalRequestId: string) => Promise<void>;
  readonly approvalMode?: ApprovalMode;
  /** What a chat of AMC composes (src/acp/acpNativeSession.ts): the signed list may take the question away before a command. */
  readonly signedRules?: true;
  readonly readFirst?: string;
  /** Runs when the chat is open and its tools are put together, before the agent calls one. */
  readonly onceOpen?: () => Promise<void>;
}): Promise<AgentCallResult> {
  const { workspace } = input, agentId = input.agentId ?? "default", approvalMode = input.approvalMode ?? "default";
  const credentials = realpathSync(mkdtempSync(join(tmpdir(), "amc-agent-call-")));
  const cwd = process.cwd(), asked: string[] = [], requestIds: string[] = [], refusedVotes: string[] = [];
  const answered: Promise<void>[] = []; // the call can run on before the last answer has come back to the person
  const answer = async (approvalRequestId: string): Promise<void> => {
    input.beforeVotes?.(approvalRequestId);
    if (input.answerWith) {
      const answers = input.answerWith(approvalRequestId);
      answered.push(answers);
      await answers.catch(() => undefined); // the caller sees the error below
      if (approvalStatusPayload({ workspace, agentId, approvalId: approvalRequestId }).status !== "PENDING") return;
    }
    for (const voter of input.voters ?? []) {
      try {
        const decided = decideApprovalForIntent({ workspace, agentId, approvalId: approvalRequestId, decision: voter.decision ?? "APPROVED", mode: voter.mode ?? "EXECUTE",
          reason: "test answer", userId: voter.userId, username: voter.userId, userRoles: [...voter.roles], reviewerAuthentication: "authenticated" });
        if (decided.approval.status !== "PENDING") return;
      } catch (error) { refusedVotes.push(error instanceof Error ? error.message : String(error)); }
    }
    cancelApprovalRequestForIntent({ workspace, agentId, approvalId: approvalRequestId });
  };
  let writer: ComposedToolSession | undefined;
  const sessionId = `agent-call-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  process.chdir(workspace);
  const sending = Object.entries(SENDING_TOOLS);
  const toolset = agentToolset({ workspace, agentId, sessionId, additionalCapabilities: sending.map(([name, actionClass]) => ({ name, actionClass })),
    recorder: { recordProjectedEvidence: (row) => writer!.recordProjectedEvidence(row),
      ...(input.signedRules ? { readEvents: () => writer!.readEvents() } : {}) } });
  for (const [name, actionClass] of sending) toolset.registry.define(sendingTool(name, actionClass));
  try {
    await input.onceOpen?.();
    const prompt = JSON.stringify({ tool: input.tool, arguments: input.args });
    const options: ComposedTurnOptions = {
      workspace, agentId, sessionId, systemPrompt: "You are an AMC-governed agent.", prompt,
      route: { providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL, params: { max_tokens: 256, stream: true } },
      routes: [stubProviderRoute()], transport: stubProviderTransport(), tools: toolset.seam, bindToolSession: (selected) => { writer = selected; },
      credentials: { homeDir: credentials, env: {}, watch: false, projectDir: null }, approvalMode,
      approvalGate: { actionClass: "WRITE_HIGH" as ActionClass, riskTier: "high", gatesClasses: approvalModeGatedClasses(approvalMode)!,
        ...(input.signedRules ? { signedRule: (call) => signedRuleFor(workspace, call) } : {}),
        onRaised: (event) => { asked.push(event.toolName); requestIds.push(event.approvalRequestId); setTimeout(() => void answer(event.approvalRequestId), 5); } },
    };
    if (input.readFirst) await runComposedTurn({ ...options, keepOpen: true,
      prompt: JSON.stringify({ tool: "fs.read", arguments: { path: input.readFirst } }) });
    const turn = await runComposedTurn(input.readFirst ? { ...options,
      resume: { claimant: { pid: process.pid, hostId: hostname(), bootId: "folder-test", startedAt: Date.now() } } } : options);
    await Promise.all(answered);
    const ledger = openLedger(workspace, { readonly: true });
    try {
      const own = ledger.getAllEvents().filter((event) => event.session_id === turn.sessionId), row = (input.readFirst ? own.slice().reverse() : own).find((event) => event.event_type === "tool/result");
      const refused = own.find((event) => event.event_type === "request/failure"), text = row === undefined ? null : readEventPayload(workspace, row);
      return { outcome: row === undefined ? null : (JSON.parse(row.meta_json) as { outcome: string }).outcome,
        content: text?.status === "ok" ? text.bytes.toString("utf8") : refused === undefined ? "" : (JSON.parse(refused.meta_json) as { failure: { message: string } }).failure.message,
        asked, requestIds, refusedVotes };
    } finally { ledger.close(); }
  } finally {
    toolset.close();
    process.chdir(cwd);
    rmSync(credentials, { recursive: true, force: true });
  }
}

/** The person who started the agent: the question names the account that runs this process as the one who asks. */
export const STARTED_IT: Voter = { userId: cliInitiator(), roles: ["OWNER"] };
export const OWNER_ONE: Voter = { userId: "ana", roles: ["OWNER"] };
export const OWNER_TWO: Voter = { userId: "ben", roles: ["OWNER"] };
/** A person of the workspace whose role may not say yes. */
export const ONLY_READS: Voter = { userId: "vera", roles: ["VIEWER"] };
