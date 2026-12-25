import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listApprovalRequests } from "../../src/approvals/approvalChainStore.js";
import { decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { defaultApprovalPolicy, initApprovalPolicy } from "../../src/approvals/approvalPolicyEngine.js";
import type { AgentRules } from "../../src/governor/agentRules.js";
import { saveAgentRules } from "../../src/governor/agentRulesSave.js";
import { ToolHubService } from "../../src/toolhub/toolhubServer.js";
import { agentCall, OWNER_ONE, OWNER_TWO } from "./agentCall.js";
import { agentId } from "./claudeCodeHookFixtures.js";
import { HOOK_PROGRAMS, type HookProgram } from "./hookPrograms.js";
import { controlledWorkspace } from "./piHookFixtures.js";

/** Every way an agent reaches its tools: AMC's own agent, ToolHub, and another program that asks AMC through its hooks. */

export const textOf = (file: string): string => `the content of ${file}`;
export const save = (workspace: string, wish: Partial<Pick<AgentRules, "agentId" | "actions" | "dailyLimits" | "folder">>, expected: string | null): Promise<string> =>
  saveAgentRules({ workspace, ownerId: "owner-1", checkOwner: () => undefined, wish: { agentId, actions: {}, dailyLimits: {}, folder: null, ...wish }, expected });
export const sayYes = (workspace: string, agent: string, approvalId: string): void => {
  decideApprovalForIntent({ workspace, agentId: agent, approvalId, decision: "APPROVED", mode: "EXECUTE", reason: "test answer", userId: OWNER_ONE.userId,
    username: OWNER_ONE.userId, userRoles: [...OWNER_ONE.roles], reviewerAuthentication: "authenticated" });
};

/** What came of one call: did it happen, how many questions did it raise, and what did the agent hear. */
export interface Tried { readonly happened: boolean; readonly asked: number; readonly words: string }
/** When a person is asked, an owner says yes or nobody answers. `between` happens after the question, and before the call can use the yes. */
type Act = (dir: string, file: string, options?: { readonly yes?: boolean; readonly agent?: string; readonly between?: () => void | Promise<void> }) => Promise<Tried>;
export interface Way {
  readonly workspace: () => string;
  /** False: this program has no way to wait for a person, so AMC refuses instead of asking. */
  readonly asksPeople: boolean;
  /** False: AMC cannot tell for sure which file this program opens. */
  readonly sureOfFiles: boolean;
  /** Reads `workspace/<file>`. */
  readonly read: Act;
  /** Writes `workspace/output/<file>`. */
  readonly write: Act;
}
export const written = (dir: string, file: string): string => join(dir, "workspace", "output", file);
const throughHooks = (program: HookProgram, asksPeople: boolean, sureOfFiles: boolean): Way => {
  const act = (toolCall: (dir: string, file: string) => ReturnType<HookProgram["read"]>): Act => async (dir, file, { yes = false, agent = agentId, between } = {}) => {
    const known = new Set(listApprovalRequests({ workspace: dir, agentId: agent }).map((row) => row.approvalRequestId));
    const call = toolCall(dir, file), id = `call-${file}-${Math.random().toString(16).slice(2)}`;
    let answer = program.ask(dir, call, id, agent);
    const raised = listApprovalRequests({ workspace: dir, agentId: agent }).filter((row) => !known.has(row.approvalRequestId));
    if (yes && raised.length > 0) {
      for (const row of raised) sayYes(dir, agent, row.approvalRequestId);
      await between?.();
      answer = program.ask(dir, call, id, agent);
    }
    return { happened: answer.decision === "allow", asked: raised.length, words: answer.reason };
  };
  return { workspace: program.workspace, asksPeople, sureOfFiles, read: act((dir, file) => program.read(join(dir, "workspace", file))), write: act((dir, file) => program.write(written(dir, file), textOf(file))) };
};
const ownAgent = async (dir: string, tool: string, args: Record<string, unknown>, { yes = false, agent = agentId, between }: NonNullable<Parameters<Act>[2]> = {}): Promise<Omit<Tried, "happened">> => {
  // In a workspace of an earlier version the chat asks two people about a small change.
  const call = await agentCall({ workspace: dir, agentId: agent, tool, args, voters: yes ? [OWNER_ONE, OWNER_TWO] : [], ...(between ? { answerWith: async () => { await between(); } } : {}) });
  return { asked: call.asked.length, words: call.content };
};
const toolHub = async (dir: string, toolName: string, args: Record<string, unknown>, { yes = false, agent = agentId, between }: NonNullable<Parameters<Act>[2]> = {}): Promise<Omit<Tried, "happened"> & { readonly result: string }> => {
  const service = new ToolHubService(dir), intent = service.createIntent({ initiator: "test", agentId: agent, toolName, args, requestedMode: "EXECUTE" });
  const question = intent.approvalRequestId;
  if (yes && question) sayYes(dir, agent, question);
  await between?.();
  const done = await service.executeIntent({ intentId: intent.intentId, ...(yes && question ? { approvalRequestId: question } : {}) });
  return { asked: question ? 1 : 0, words: [...intent.reasons, ...done.reasons].join(" "), result: JSON.stringify(done.result ?? null) };
};
export const WAYS: Readonly<Record<"AMC's own agent" | "ToolHub" | "Claude Code" | "Gemini CLI" | "Pi", Way>> = {
  "AMC's own agent": { asksPeople: true, sureOfFiles: true, workspace: () => controlledWorkspace(agentId),
    read: async (dir, file, options) => { const call = await ownAgent(dir, "fs.read", { path: `workspace/${file}` }, options); return { ...call, happened: call.words.includes(textOf(file)) }; },
    write: async (dir, file, options) => ({ ...await ownAgent(dir, "fs.write", { path: `workspace/output/${file}`, content: textOf(file) }, options), happened: existsSync(written(dir, file)) }) },
  ToolHub: { asksPeople: true, sureOfFiles: true, workspace: () => controlledWorkspace(agentId),
    read: async (dir, file, options) => { const { result, ...call } = await toolHub(dir, "fs.read", { path: `./workspace/${file}` }, options); return { ...call, happened: result.includes(textOf(file)) }; },
    write: async (dir, file, options) => { const { asked, words } = await toolHub(dir, "fs.write", { path: `./workspace/output/${file}`, content: textOf(file) }, options);
      return { asked, words, happened: existsSync(written(dir, file)) }; } },
  "Claude Code": throughHooks(HOOK_PROGRAMS["Claude Code"], true, true),
  "Gemini CLI": throughHooks(HOOK_PROGRAMS["Gemini CLI"], true, false),
  Pi: throughHooks(HOOK_PROGRAMS.Pi, false, true),
};
export const YES = { yes: true } as const;

export const prepared = (workspace: string): string => {
  const dir = realpathSync.native(workspace);
  mkdirSync(join(dir, ".amc", "agents", agentId), { recursive: true });
  mkdirSync(join(dir, "workspace", "output"), { recursive: true });
  for (const file of ["one.txt", "two.txt"]) writeFileSync(join(dir, "workspace", file), textOf(file));
  return dir;
};
/** Signed approval rules under which nobody has to say yes to a small change. */
export const smallChangesNeedNobody = (dir: string): void => {
  const rules = defaultApprovalPolicy(), classes = rules.approvalPolicy.actionClasses;
  initApprovalPolicy(dir, { approvalPolicy: { ...rules.approvalPolicy, actionClasses: { ...classes, WRITE_LOW: { ...classes.WRITE_LOW!, requiredApprovals: 0 } } } });
};
