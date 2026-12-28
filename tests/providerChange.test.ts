import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { changeAi } from "../src/cli/agentAi.js";
import { buildAgentConfig, loadAgentConfig, saveAgentConfig, verifyAgentConfigSignature } from "../src/fleet/registry.js";
import { defaultGatewayConfig, initGatewayConfig, loadGatewayConfig, verifyGatewayConfigSignature } from "../src/gateway/config.js";
import { initWorkspace } from "../src/workspace.js";

const prompt = vi.hoisted(() => vi.fn());
vi.mock("inquirer", () => ({ default: { prompt } }));
vi.mock("../src/cli/agentAdd.js", async original => ({ ...await original<object>(), knownAis: async () => ({}) }));
const agent = buildAgentConfig({ agentId: "default", agentName: "Editor", role: "assistant", domain: "general", primaryTasks: ["support"], stakeholders: ["owner"],
  riskTier: "low", templateId: "openai", baseUrl: "https://first.example", routePrefix: "/openai", auth: { type: "none" } });
const address = "https://next.example";
const choice = { templateId: "openai", baseUrl: address, authType: "none" };
const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
let workspace: string;
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "change-agent-fixture");
  workspace = mkdtempSync(join(tmpdir(), "amc-ai-choice-"));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  saveAgentConfig(workspace, agent);
  Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  if (tty) Object.defineProperty(process.stdin, "isTTY", tty);
  else Reflect.deleteProperty(process.stdin, "isTTY");
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  prompt.mockReset();
  rmSync(workspace, { recursive: true, force: true });
});

test("the reviewed AI is saved in both signed files", async () => {
  initGatewayConfig(workspace, defaultGatewayConfig());
  prompt.mockResolvedValueOnce(choice).mockResolvedValueOnce({ go: true });
  await changeAi(workspace, "default", true);
  expect(loadAgentConfig(workspace).provider.baseUrl).toBe(address);
  expect(loadGatewayConfig(workspace).upstreams.openai?.baseUrl).toBe(address);
  expect(verifyGatewayConfigSignature(workspace).valid).toBe(true);
  expect(verifyAgentConfigSignature(workspace).valid).toBe(true);
});

test("a signed agent change during the questions asks for another review", async () => {
  initGatewayConfig(workspace, defaultGatewayConfig());
  prompt.mockResolvedValueOnce(choice).mockImplementationOnce(async () => {
    saveAgentConfig(workspace, { ...agent, agentName: "Other" });
    return { go: true };
  });
  await expect(changeAi(workspace, "default", true)).rejects.toThrow(/changed/);
  expect(loadAgentConfig(workspace).provider.baseUrl).toBe(agent.provider.baseUrl);
  expect(loadGatewayConfig(workspace).upstreams.openai?.baseUrl).not.toBe(address);
});

test("the confirmation names the query parameter, upstream and route", async () => {
  initGatewayConfig(workspace, defaultGatewayConfig());
  prompt.mockResolvedValueOnce({ ...choice, authType: "query_env", authEnv: "TEST_KEY", authParam: "api_parameter" }).mockResolvedValueOnce({ go: false });
  await changeAi(workspace, "default", true);
  const lines = vi.mocked(console.log).mock.calls.flat().join("\n");
  expect(lines).toContain("api_parameter");
  expect(lines).toContain("upstream openai");
  expect(lines).toContain("/openai");
});

test("an AI on this computer that the person named may be asked there", async () => {
  initGatewayConfig(workspace, defaultGatewayConfig());
  prompt.mockResolvedValueOnce({ templateId: "local_openai", baseUrl: "http://localhost:11434", authType: "none" }).mockResolvedValueOnce({ go: true });
  await changeAi(workspace, "default", true);
  const { routePrefix } = loadAgentConfig(workspace).provider, { routes, upstreams } = loadGatewayConfig(workspace);
  expect(upstreams[routes.find(({ prefix }) => prefix === routePrefix)!.upstream]).toMatchObject({ baseUrl: "http://localhost:11434", allowLocalhost: true });
});

test("a path sharing the gateway's limited upstream keeps its host", async () => {
  const config = defaultGatewayConfig();
  initGatewayConfig(workspace, { ...config, routes: [...config.routes, { ...config.routes[0]!, prefix: "/also", refuseRequestFields: ["private"] }] });
  prompt.mockResolvedValueOnce(choice).mockResolvedValueOnce({ go: true });
  await expect(changeAi(workspace, "default", true)).rejects.toThrow(/limits/);
  expect(loadAgentConfig(workspace).provider.baseUrl).toBe(agent.provider.baseUrl);
});

test("an unsigned gateway edit is refused before the questions", async () => {
  const { configPath } = initGatewayConfig(workspace, defaultGatewayConfig());
  writeFileSync(configPath, readFileSync(configPath, "utf8") + "\n");
  await expect(changeAi(workspace, "default")).rejects.toThrow(/signed/);
  expect(prompt).not.toHaveBeenCalled();
});

test("a template stays separate from private addresses on a fixed upstream", async () => {
  vi.stubEnv("AMC_TEST_UPSTREAM", "https://first.example");
  const config = defaultGatewayConfig();
  initGatewayConfig(workspace, { ...config, upstreams: { ...config.upstreams, openai: {
    ...config.upstreams.openai!, baseUrl: agent.provider.baseUrl, allowNonPublicAddresses: ["10.1.2.3"] } } });
  saveAgentConfig(workspace, { ...agent, provider: { ...agent.provider, baseUrl: "${AMC_TEST_UPSTREAM}" } });
  prompt.mockResolvedValueOnce({ templateId: "now" }).mockResolvedValueOnce({ go: true });
  await changeAi(workspace, "default");
  const upstream = loadGatewayConfig(workspace).upstreams.openai!;
  expect(upstream.baseUrl).toBe("${AMC_TEST_UPSTREAM}");
  expect(upstream.allowNonPublicAddresses).toBeUndefined();
});

test("the terminal shows control characters in a signed agent name as text", async () => {
  initGatewayConfig(workspace, defaultGatewayConfig());
  saveAgentConfig(workspace, { ...agent, agentName: "Editor\u001b[31m" });
  prompt.mockResolvedValueOnce(choice).mockResolvedValueOnce({ go: false });
  await changeAi(workspace, "default");
  expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("Editor\\u001b[31m");
});
