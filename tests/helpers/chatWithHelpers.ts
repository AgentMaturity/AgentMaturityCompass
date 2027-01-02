/** A chat with a folder whose AI and helpers answer from a script: the real session, tools, rules and records, without an AI. */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { prepareAcpNativeSession } from "../../src/acp/acpNativeSession.js";
import type { ReadingHelpers } from "../../src/agent/readingHelpers.js";
import { composeApprovalMode } from "../../src/approvals/approvalModes.js";
import { initApprovalPolicy } from "../../src/approvals/approvalPolicyEngine.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { AdapterRegistry } from "../../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../../src/llm/adapter/llmRuntime.js";
import { anthropicAdapter } from "../../src/llm/providers/anthropicAdapter.js";
import { ANTHROPIC_CAPABILITIES } from "../../src/llm/adapter/providerCapabilities.js";
import { bodyFromChunks } from "../../src/llm/adapter/transport.js";
import type { SessionService } from "../../src/session/sessionService.js";
import { loadVerifiedToolsConfigSnapshot } from "../../src/toolhub/toolhubValidators.js";
import { initWorkspace } from "../../src/workspace.js";
import { clearAgentMarkersForTest } from "./agentMarkers.js";
import { FixedCredentials, LOOP_MODEL, LOOP_PROVIDER, scriptedAdapter, type textStep } from "./agentLoopHarness.js";

type Script = ReturnType<typeof textStep>;
const dirs: string[] = [];
/** Call it from `afterEach`. */
export function cleanUp(): void { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); vi.unstubAllEnvs(); }

export function folder(): string {
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "reading-helpers-fixture");
  vi.stubEnv("AMC_TRUST_WORKSPACE", "1");
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-reading-helpers-"))), home = realpathSync(mkdtempSync(join(tmpdir(), "amc-reading-home-")));
  dirs.push(dir, home);
  vi.stubEnv("AMC_HOME", home);
  initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated", startingRules: true });
  initApprovalPolicy(dir);
  writeFileSync(join(dir, "in.txt"), "the words of the file");
  return dir;
}
export const ALL = ["fs.edit", "fs.read", "fs.write", "glob", "grep", "ls"];
export const helpers = (more: Partial<ReadingHelpers> = {}): ReadingHelpers => ({ atOnce: 3, minutes: 5, may: "read", refusal: () => null, ...more });
export const ask = (goal: string, runAs = "looker", id = runAs) => ({ id, name: "delegate", args: JSON.stringify({ runAs, goal }) });

/** A chat whose AI and helpers answer from `scripts`: the first list is the AI, each next one is the next helper. */
export async function chat(workspace: string, scripts: readonly (readonly Script[])[], options: { readonly folderCopy?: string; readonly webSearchProvider?: import("../../src/tools/builtin/webSearchTool.js").WebSearchProvider;
  readonly effort?: "high"; readonly providerNames?: true; readonly approvalMode?: "default" | "refuse"; readonly helpers?: ReadingHelpers; readonly toolNames?: readonly string[]; readonly wait?: (who: number) => Promise<void>; readonly sessionId?: string; readonly mcp?: Parameters<typeof prepareAcpNativeSession>[0]["mcp"]; readonly pictures?: boolean; readonly refuseImage?: boolean } = {}) {
  const sent: { readonly who: number; readonly tools: readonly string[]; readonly body: string }[] = [], mode = composeApprovalMode({ approvalMode: options.approvalMode ?? "default" });
  let made = 0;
  const makeLlm = (session: SessionService) => {
    const who = made++, scripted = scriptedAdapter(scripts[who] ?? scripts.at(-1)!), registry = new AdapterRegistry();
    registry.register({ providerId: LOOP_PROVIDER, baseUrl: "https://fixture.invalid", credentialRef: null, models: [LOOP_MODEL],
      adapter: { ...scripted, encoderVersion: options.providerNames || options.pictures ? anthropicAdapter.encoderVersion : scripted.encoderVersion, capabilities: ANTHROPIC_CAPABILITIES, envelope: input => ({ ...scripted.envelope(input), signal: input.signal }) } });
    return new LlmRuntime({ session, registry, credentials: new FixedCredentials(), transport: async envelope => {
      const body = Buffer.from(envelope.body as Uint8Array).toString("utf8");
      sent.push({ who, tools: ((JSON.parse(body) as { tools?: { name: string }[] }).tools ?? []).map(tool => tool.name), body });
      if (options.refuseImage && sent.length === 2) return { status: 400, headers: { "content-type": "application/json" }, body: bodyFromChunks(['{"error":{"message":"Unsupported image"}}']) };
      if (who > 0) await options.wait?.(who);
      envelope.signal?.throwIfAborted();
      return { status: 200, headers: { "content-type": "text/event-stream" }, body: bodyFromChunks([]) };
    } });
  };
  const session = await prepareAcpNativeSession({
    session: { workspace, sessionId: options.sessionId ?? "the-chat", agentId: "default", makeLlm, route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: { max_tokens: 256, ...(options.effort && { reasoning_effort: options.effort }) } },
      systemPrompt: "Words of the persona.", harnessVersion: "test", compositionDigest: "test", policyDigest: "test", tools: "workspace", maxSteps: 4,
      ...(options.folderCopy && { folderCopy: options.folderCopy }),
      ...(options.webSearchProvider && { webSearchProvider: options.webSearchProvider }),
      expectedToolsDigest: loadVerifiedToolsConfigSnapshot(workspace).digestSha256!, ...(options.mcp ? {} : { toolNames: options.toolNames ?? ALL }), composedApproval: mode },
    ...(options.mcp ? { mcp: options.mcp } : {}), ...(mode.gate ? { approval: mode.gate } : {}), ...(options.helpers ? { helpers: options.helpers } : {}),
    signal: new AbortController().signal, initiator: "LOCAL_USER:a-person", onApprovalRaised: () => undefined });
  return { session, sent };
}
export function rows(workspace: string, of?: string) {
  const ledger = openLedger(workspace, { readonly: true });
  try { return ledger.getAllEvents().filter(row => of === undefined || row.session_id === of); } finally { ledger.close(); }
}
