import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { openAgentSession, resumeAgentSession, type AgentSessionInit } from "../../src/agent/agentSession.js";
import type { AgentToolset } from "../../src/agent/agentToolset.js";
import { EMPTY_TOOL_SEAM } from "../../src/agent/toolSeam.js";
import { initBudgets } from "../../src/budgets/budgets.js";
import { credentialRef } from "../../src/credentials/credentialRef.js";
import { AdapterRegistry } from "../../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../../src/llm/adapter/llmRuntime.js";
import { writeRuntimeFirewallPolicy } from "../../src/runtime/firewall.js";
import { forkSession } from "../../src/session/sessionResume.js";
import type { SessionService } from "../../src/session/sessionService.js";
import { initToolsConfig, loadToolsConfig } from "../../src/toolhub/toolhubValidators.js";
import { initWorkspaceWithoutActionPolicy } from "./actionPolicyFixtures.js";
import { FixedCredentials, LOOP_MODEL, LOOP_PROVIDER, scriptedAdapter, silentTransport, toolStep } from "./agentLoopHarness.js";
import { trustFolderForTest } from "./trustFolder.js";

/** The skills of the made-up workspace, by what their `disallowed-tools` say. */
const SKILLS: Readonly<Record<string, string>> = { strict: "[fs.write]", noshell: "[bash]", typo: "[Wirte]", fromclaude: "[Write]", absent: "ExitPlanMode", plain: "" };
const HANDS_ON = ["delegate", "workflow", "delegate_continue"].map(name => ({ name, actionClass: "READ_ONLY" as const }));
const ALSO_ALLOWED = [...HANDS_ON, { name: "skill.load", actionClass: "READ_ONLY" as const }, { name: "acp_delegate", actionClass: "DATA_EXPORT" as const },
  ...["acp_delegate_permission", "job_start", "terminal_open", "terminal_send"].map(name => ({ name, actionClass: "WRITE_HIGH" as const }))];
/** The same identity for every chat here: a session goes on only under the one it was opened with. */
const identity = { agentId: "default", harnessVersion: "test", compositionDigest: "c".repeat(64), policyDigest: "p".repeat(64) };
const claimant = () => ({ pid: process.pid, hostId: hostname(), bootId: randomUUID(), startedAt: Math.round(Date.now() - process.uptime() * 1_000) });

export interface SkillChatWorkspace { readonly workspace: string; written(id: string): boolean; remove(): void }

/** A trusted workspace with these skills, whose signed tools policy also allows skill.load and everything that hands work on. */
export function skillChatWorkspace(): SkillChatWorkspace {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "amc-skill-chat-"))), workspace = join(base, "workspace");
  mkdirSync(workspace);
  for (const [name, value] of Object.entries({ HOME: join(base, "home"), AMC_HOME: join(base, "amc-home"), AMC_CLAUDE_HOME: join(base, "claude"), AMC_VAULT_PASSPHRASE: "skill-chat-fixture" })) vi.stubEnv(name, value);
  initWorkspaceWithoutActionPolicy({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" }); // with the default policy every EXECUTE is simulated
  trustFolderForTest(workspace);
  initBudgets(workspace, "default");
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  const config = loadToolsConfig(workspace), known = new Set(config.tools.allowedTools.map(tool => tool.name));
  initToolsConfig(workspace, { ...config, tools: { ...config.tools, allowedTools: [...config.tools.allowedTools, ...ALSO_ALLOWED.filter(tool => !known.has(tool.name))] } });
  for (const [name, closes] of Object.entries(SKILLS)) {
    mkdirSync(join(workspace, ".amc", "skills", name, "references"), { recursive: true });
    writeFileSync(join(workspace, ".amc", "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: The ${name} skill.\n${closes === "" ? "" : `disallowed-tools: ${closes}\n`}---\nRead ${name}.\n`);
    writeFileSync(join(workspace, ".amc", "skills", name, "references", "more.md"), `More about ${name}.\n`);
  }
  return { workspace, written: id => existsSync(join(workspace, "workspace", "output", `${id}.txt`)), remove: () => { vi.unstubAllEnvs(); rmSync(base, { recursive: true, force: true }); } };
}

/** The AI starts a skill by itself, or reads another file of it. */
export const loadStep = (id: string, name: string, file?: string) => toolStep(id, "skill.load", JSON.stringify({ name, ...(file === undefined ? {} : { file }) }));
/** The AI writes `<id>.txt`; `written(id)` says whether it is there. */
export const writeStep = (id: string) => toolStep(id, "fs.write", JSON.stringify({ path: `workspace/output/${id}.txt`, content: "x" }));

export interface SkillChatOptions {
  /** Go on with this session, which an earlier chat here has put away. */
  readonly goesOn?: string;
  readonly model?: string;
  /** A chat that has no tools of its own. */
  readonly withoutTools?: true;
  /** Add rows of the test's own before the first prompt. */
  readonly prepare?: (session: Pick<SessionService, "recordProjectedEvidence">) => void;
}

/** One chat with a stand-in AI: what each of its requests was offered, the answers, and the rows about skills. It is put away afterwards, so it can go on. */
export async function skillChat(workspace: string, steps: Parameters<typeof scriptedAdapter>[0], prompts: readonly string[], options: SkillChatOptions = {}) {
  const registry = new AdapterRegistry(), offered: string[][] = [], answers: unknown[] = [];
  const model = options.model ?? LOOP_MODEL;
  registry.register({ providerId: LOOP_PROVIDER, adapter: scriptedAdapter(steps), baseUrl: "https://api.anthropic.invalid", credentialRef: credentialRef("AMC_LOOP_TEST_KEY"), models: [model] });
  let toolset: AgentToolset | null = null;
  const init: AgentSessionInit = { ...identity, workspace, tools: options.withoutTools ? "none" : "workspace", systemPrompt: "You help.", route: { providerId: LOOP_PROVIDER, model, params: { max_tokens: 256 } },
    makeLlm: own => new LlmRuntime({ session: own, registry, credentials: new FixedCredentials(), transport: request => {
      offered.push((JSON.parse(String(request.body)) as { tools?: { name: string }[] }).tools?.map(tool => tool.name) ?? []);
      return silentTransport(request);
    } }),
    bindTools: composed => {
      if (composed.toolset === null) return EMPTY_TOOL_SEAM;
      toolset = composed.toolset;
      toolset.grantSubagents({ continuable: true, runners: new Map(), run: () => { throw new Error("no helper runs in this test"); } } as never);
      options.prepare?.(composed.session);
      return toolset.seam;
    } };
  const session = options.goesOn === undefined ? openAgentSession(init) : resumeAgentSession({ ...init, sessionId: options.goesOn, claimant: claimant() });
  try {
    for (const prompt of prompts) answers.push(await session.prompt(prompt));
    const rows = session.readEvents().map(row => ({ type: row.event_type, meta: JSON.parse(row.meta_json) as Record<string, unknown> }));
    return { sessionId: session.sessionId, offered, answers, rows, receipts: rows.map(row => row.meta).filter(meta => meta.auditType === "NATIVE_SKILL_LOAD"), visible: [...(toolset as AgentToolset | null)?.registry.visible("default").keys() ?? []] };
  } finally { await session.release!(); }
}

/** A new chat that goes on from another one: with its words, with a note about it, or with its name only. Returns its session. */
export function forkSkillChat(workspace: string, parentSessionId: string, options: { readonly inheritConversation?: boolean; readonly handoffNote?: string; readonly forkTurn?: number; readonly words?: import("../../src/session/forkWords.js").ForkWords } = {}): string {
  const { service } = forkSession({ workspace, parentSessionId, claimant: claimant(), ...identity, ...options });
  service.releaseWithoutClosing();
  return service.sessionId;
}
