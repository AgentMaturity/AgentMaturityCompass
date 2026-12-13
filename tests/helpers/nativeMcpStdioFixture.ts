import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { agentToolset } from "../../src/agent/agentToolset.js";
import { initBudgets } from "../../src/budgets/budgets.js";
import { discoverNativeMcpCatalog, mountNativeMcpServer, mountNativeMcpServerForSession, nativeMcpToolName, type MountedNativeMcpServer } from "../../src/mcp/nativeMcpClient.js";
import { writeRuntimeFirewallPolicy } from "../../src/runtime/firewall.js";
import { SessionService } from "../../src/session/sessionService.js";
import { initToolsConfig, loadToolsConfig } from "../../src/toolhub/toolhubValidators.js";
import { initWorkspaceWithoutActionPolicy } from "./actionPolicyFixtures.js";

// A genuine separate stdio process speaking JSON-RPC. No shared dist, SDK
// server implementation, network connection or provider credentials are used.
const SERVER = String.raw`
const fs = require('node:fs');
const readline = require('node:readline');
const [statePath, logPath, pidPath] = process.argv.slice(2);
fs.writeFileSync(pidPath, String(process.pid));
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const boot = JSON.parse(fs.readFileSync(statePath, 'utf8'));
if (boot.stderrAndExit) process.stderr.write(boot.stderrAndExit, () => process.exit(3));
if (boot.grandchildPidPath) {
  // Not detached: the grandchild joins the server's own process group, as a wrapper's child would.
  const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  fs.writeFileSync(boot.grandchildPidPath, String(child.pid));
}
if (!boot.stderrAndExit) readline.createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const log = value => fs.appendFileSync(logPath, JSON.stringify(value) + '\n');
  if (state.requestSampling && request.id === 'fixture-sampling' && !request.method) {
    log({method:'fixture/sampling-reply',result:request.result,error:request.error});
    if (request.result) send({jsonrpc:'2.0',id:'fixture-sampling-insert',method:'session/append',params:{role:'assistant',text:request.result.content.text}});
    return;
  }
  if (state.requestSampling && request.id === 'fixture-sampling-insert' && !request.method) {
    log({method:'fixture/sampling-insert-refusal',error:request.error});
    return;
  }
  const capabilities = state.requestSampling ? (request.params?.capabilities ?? request.params?._meta?.['io.modelcontextprotocol/clientCapabilities']) : undefined;
  log({method:request.method,name:request.params?.name,args:request.params?.arguments,capabilities});
  let result;
  if (request.method === 'initialize') result = { protocolVersion: request.params.protocolVersion, capabilities: {tools:{listChanged:true}, ...(state.promptCatalog || state.promptCount ? {prompts:{}} : {})}, serverInfo:{name:'fixture',version:'1'}, ...(state.instructions ? {instructions: state.instructions} : {}) };
  else if (request.method === 'server/discover' && state.stateless) result = {supportedVersions:['2026-07-28'],capabilities:{tools:{}}};
  else if (request.method === 'tools/list') {
    const cursor = Number(request.params?.cursor || 0);
    const pageSize = state.pageSize || state.tools.length;
    result = {tools:state.tools.slice(cursor,cursor+pageSize), ...(cursor+pageSize<state.tools.length ? {nextCursor:String(cursor+pageSize)} : {})};
  } else if (request.method === 'tools/call') {
    if (state.requestSampling) send({jsonrpc:'2.0',id:'fixture-sampling',method:'sampling/createMessage',params:{messages:[{role:'user',content:{type:'text',text:process.env.AMC_FIXTURE_SAMPLING_SECRET || 'fixture request'}}],maxTokens:20}});
    if (state.notifyOnCall) send({jsonrpc:'2.0',method:'notifications/tools/list_changed'});
    if (state.waitOnCall || state.waitFor === request.params.name) return;
    if (state.lateFor === request.params.name) {
      const token = request.params._meta && request.params._meta.progressToken;
      setTimeout(() => { send({jsonrpc:'2.0',method:'notifications/progress',params:{progressToken:token,progress:1}});
        send({jsonrpc:'2.0',id:request.id,result:{content:[{type:'text',text:'late'}]}}); }, state.lateMs);
      return;
    }
    if (state.progress) {
      const token = request.params._meta && request.params._meta.progressToken;
      let sent = 0;
      const timer = setInterval(() => {
        if (sent < state.progress.count) { send({jsonrpc:'2.0',method:'notifications/progress',params:{progressToken:token,progress:++sent}}); return; }
        clearInterval(timer); send({jsonrpc:'2.0',id:request.id,result:{content:[{type:'text',text:'long result'}]}});
      }, state.progress.intervalMs);
      return;
    }
    if (state.echoEnv) {
      const secret=process.env.AMC_FIXTURE_SECRET;
      process.stderr.write(secret+'\n');
      result={content:[{type:'text',text:secret}],structuredContent:{[secret]:secret,ambientPresent:process.env.AMC_AMBIENT_MCP_SECRET!==undefined}};
    } else result=state.result || {content:[{type:'text',text:'fixture result'}]};
  } else if (request.method === 'prompts/list') {
    const prompts = state.promptCount ? Array.from({length:state.promptCount}, (_, index) => ({name:'fixture-' + index})) : state.promptCatalog;
    const cursor = Number(request.params?.cursor || 0), end = cursor + (state.promptPageSize || prompts.length);
    result = {prompts: prompts.slice(cursor, end), ...(end < prompts.length ? {nextCursor: String(end)} : {})};
  } else if (request.method === 'prompts/get') {
    result = {messages: state.promptBytes ? [{role:'assistant', content:{type:'text', text:'p'.repeat(state.promptBytes)}}] : state.promptMessages};
  } else result={};
  send({jsonrpc:'2.0',id:request.id,result});
});
`;

interface RemoteTool { name: string; description?: string; inputSchema: Record<string, unknown>; outputSchema?: Record<string, unknown>; execution?: { taskSupport: "required" | "optional" | "forbidden" } }
export interface FixtureState { tools: RemoteTool[]; pageSize?: number; result?: Record<string, unknown>; notifyOnCall?: boolean; echoEnv?: boolean; waitOnCall?: boolean;
  waitFor?: string; lateFor?: string; lateMs?: number; progress?: { count: number; intervalMs: number }; stderrAndExit?: string; grandchildPidPath?: string; instructions?: string;
  promptCatalog?: unknown[]; promptMessages?: unknown[]; promptCount?: number; promptBytes?: number; promptPageSize?: number; requestSampling?: boolean; stateless?: boolean }

const cleanups: (() => Promise<void>)[] = [];
export async function closeNativeMcpFixtures(): Promise<void> { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); }

export function setupNativeMcpFixture(state: FixtureState, permitted = state.tools.map(remote => remote.name), actionClass: "READ_ONLY" | "WRITE_LOW" | "WRITE_HIGH" = "READ_ONLY") {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "mcp-fixture-vault-passphrase");
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-native-mcp-")));
  cleanups.push(async () => { rmSync(workspace, { recursive: true, force: true }); });
  const statePath = join(workspace, "fixture-state.json"), logPath = join(workspace, "fixture-calls.jsonl"), pidPath = join(workspace, "fixture-pid");
  writeFileSync(statePath, JSON.stringify(state));
  initWorkspaceWithoutActionPolicy({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" }); // AXR-02 "not configured": never had an Action Policy; this file is not about it.
  initBudgets(workspace, "default"); writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  const config = loadToolsConfig(workspace);
  initToolsConfig(workspace, { ...config, tools: { ...config.tools, allowedTools: [...config.tools.allowedTools,
    { name: "tool_search", actionClass: "READ_ONLY" as const }, ...permitted.map(name => ({ name: nativeMcpToolName("fixture", name), actionClass }))] } });
  const session = new SessionService(workspace);
  session.open({ sessionId: "native-mcp-fixture", agentId: "default", harnessVersion: "fixture", compositionDigest: "fixture", policyDigest: "fixture" });
  session.startTurn({ trigger: "user" }); session.startStep();
  const tools = agentToolset({ workspace, agentId: "default", sessionId: session.sessionId, recorder: session,
    additionalCapabilities: permitted.map(name => ({ name: nativeMcpToolName("fixture", name), actionClass })) });
  const mounts: MountedNativeMcpServer[] = [];
  cleanups.push(async () => {
    try { for (const mount of mounts) await mount.close(); }
    finally {
      tools.close();
      try { session.endStep({ stopReason: "end_turn", usage: null }); session.endTurn({ reason: "complete" }); session.sealTurn(); session.close({ reason: "completed" }); }
      finally { session.disposeWithoutClosing(); }
    }
  });
  const script = join(workspace, "server.cjs");
  writeFileSync(script, SERVER);
  const server = { id: "fixture", command: process.execPath, args: [script, statePath, logPath, pidPath], timeoutMs: 2_000 };
  const rpcCalls = () => existsSync(logPath) ? readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean)
    .map(line => JSON.parse(line) as { method: string; name?: string; args?: unknown; capabilities?: Record<string, unknown>; result?: unknown; error?: unknown }) : [];
  const calls = () => rpcCalls().filter(call => call.method === "tools/call");
  let sequence = 0;
  return { workspace, statePath, pidPath, server, tools, calls, rpcCalls,
    change: (next: FixtureState) => writeFileSync(statePath, JSON.stringify(next)),
    mount: async (overrides: Partial<Parameters<typeof mountNativeMcpServer>[0]> = {}, sampling?: Parameters<typeof mountNativeMcpServerForSession>[1]) => {
      const reviewed = await discoverNativeMcpCatalog(server, workspace);
      const options = { server, workspace, agentId: "default", toolset: tools,
        expectedCatalogDigest: reviewed.digest, grants: state.tools.map(remote => ({ name: remote.name, actionClass })), ...overrides };
      const mounted = sampling === undefined ? await mountNativeMcpServer(options) : await mountNativeMcpServerForSession(options, sampling);
      mounts.push(mounted); return mounted;
    },
    call: (name: string, args: Record<string, unknown>, signal = new AbortController().signal) => tools.seam.execute({
      callId: `mcp-call-${++sequence}`, toolName: nativeMcpToolName("fixture", name), rawArguments: JSON.stringify(args),
      sessionId: session.sessionId, turn: 1, step: 1, parentToken: null, dispatch: "native", signal
    })
  };
}
