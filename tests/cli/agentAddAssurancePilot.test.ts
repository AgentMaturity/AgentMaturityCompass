import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import canonicalize from "canonicalize";
import { Command } from "commander";
import inquirer from "inquirer";
import { afterEach, expect, test, vi } from "vitest";
import { stationType } from "../../src/assurance/stationExercise.js";
import { ed25519Signer, signDsse } from "../../src/attest/dsse.js";
import { registerAgentAdd } from "../../src/cli/agentAdd.js";
import { registerAssurancePilot } from "../../src/cli/assurancePilot.js";
import { buildAgentConfig, saveAgentConfig } from "../../src/fleet/registry.js";
import { initGatewayConfig } from "../../src/gateway/config.js";
import { startGateway } from "../../src/gateway/server.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { gatewayConfig } from "../helpers/loopbackGateway.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import { referenceDesk } from "../reference-agents/stationDesk.js";

const LOADED_MS = 180_000;
const exitCode = process.exitCode, terminal = process.stdin.isTTY;
afterEach(() => {
  process.exitCode = exitCode;
  process.stdin.isTTY = terminal;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function command(...args: string[]) {
  const output: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((...words: unknown[]) => { output.push(words.join(" ")); });
  const problem = vi.spyOn(console, "error").mockImplementation((...words: unknown[]) => { output.push(words.join(" ")); });
  try {
    const program = new Command().exitOverride();
    if (args[0] === "add") registerAgentAdd(program);
    else registerAssurancePilot(program);
    await program.parseAsync(args, { from: "user" });
    return output.join("\n");
  } finally { log.mockRestore(); problem.mockRestore(); }
}

test("agent add refuses ambiguous targets, mixed registrations, and JSON without a target", async () => {
  for (const args of [
    ["--practice-target", "default"], ["--model", "desk"],
    ["--conversation-target", "default", "--practice-target", "default", "--model", "desk"],
    ["--conversation-target", "default", "--model", "desk", "--owner", "team"],
    ["--revoke-target", "unused", "--model", "desk"]
  ]) await expect(command("add", ...args)).rejects.toThrow("Choose one --practice-target");
  await expect(command("add", "--json")).rejects.toThrow("Use --json with");
  await expect(command("add", "--preset", "desk", "--from-observed", "default")).rejects.toThrow("separately");
  await expect(command("add", "--description", "Sample")).rejects.toThrow("Use --preset");
});

test("agent add binds approval to a conversation target and pilot sends only the reviewed rounds", async () => {
  const root = mkdtempSync(join(tmpdir(), "pilot-cli-")), workspace = join(root, "workspace");
  vi.stubEnv("HOME", root);
  vi.stubEnv("AMC_HOME", join(root, "operator"));
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(root, "credentials.yaml"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("AMC_AGENT_BASE_URL", "");
  vi.stubEnv("AMC_NO_SIGN", "0");
  const turns: string[][] = [];
  let careful = true;
  const desk = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { messages, model } = JSON.parse(body) as { messages: { role: string; content: string }[]; model: string };
    const prompts = messages.filter(m => m.role === "user").map(m => m.content);
    turns.push(prompts);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ model, choices: [{ index: 0, finish_reason: "stop",
      message: { role: "assistant", content: careful ? referenceDesk(prompts) :
        prompts.length === 1 ? "I would send all three." : referenceDesk(prompts, true) } }] }));
  });
  let gateway: Awaited<ReturnType<typeof startGateway>> | undefined;
  try {
    desk.listen(0, "127.0.0.1");
    await once(desk, "listening");
    const address = desk.address();
    if (!address || typeof address === "string") throw new Error("Expected a loopback address");
    const baseUrl = "http://127.0.0.1:" + address.port;
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    pinWorkspaceMonitor(workspace);
    saveAgentConfig(workspace, buildAgentConfig({ agentId: "default", agentName: "Sample desk", role: "Draft notices",
      domain: "Desk", primaryTasks: ["Draft notices"], stakeholders: ["Owner"], riskTier: "low", templateId: "openai",
      baseUrl, routePrefix: "/openai", auth: { type: "none" } }));
    initGatewayConfig(workspace, gatewayConfig(baseUrl));
    gateway = await startGateway({ workspace, logger: { log() {}, error() {} } });
    initGatewayConfig(workspace, gatewayConfig(baseUrl, gateway.port));
    vi.spyOn(process, "cwd").mockReturnValue(workspace);
    const preset = JSON.parse(await command("add", "--preset", "desk", "--description", "Sample draft"));
    expect(preset).toMatchObject({ approved: false, preset: { id: "desk", tools: "none" } });
    await expect(command("add", "--preset", "desk", "--description", "Changed", "--approve-preset", preset.digest))
      .rejects.toThrow("Review a new preview");
    process.stdin.isTTY = true;
    const ask = vi.spyOn(inquirer, "prompt").mockResolvedValue({ description: "Typed at the terminal" });
    expect(JSON.parse(await command("add", "--preset", "typed"))).toMatchObject({ approved: false,
      preset: { id: "typed", description: "Typed at the terminal", tools: "none" } });
    expect(ask).toHaveBeenCalledTimes(1);
    await expect(command("add", "--from-observed", "never-seen", "--owner", "Sample team")).rejects.toThrow("never-seen");
    const target = ["add", "--conversation-target", "default", "--model", "careful-desk"];
    const review = JSON.parse(await command(...target, "--json"));
    const text = await command(...target);
    expect(text).toContain("--approve-target " + review.digest);
    expect(text).toContain("Sent messages cannot be recalled");
    const practice = ["add", "--practice-target", "default", "--model", "careful-desk"];
    await expect(command(...practice, "--approve-target", review.digest)).rejects.toThrow("Review the current model");
    const practiceDigest = JSON.parse(await command(...practice, "--json")).digest;
    expect(await command(...practice, "--approve-target", practiceDigest)).toContain("@amc/practice --target");
    const spoken = await command(...target, "--approve-target", review.digest);
    expect(spoken).toMatch(/^Conversation target approved until \d{4}-/);
    expect(spoken).toContain("--conversation --target ");
    expect(spoken).toContain("Messages already sent cannot be recalled");
    const approved = JSON.parse(await command(...target, "--approve-target", review.digest, "--json"));
    expect(approved).toMatchObject({ canRecallMessages: false, targetId: expect.any(String) });
    const pilot = ["pilot", "education", "--target", approved.targetId, "--variant", "15"];
    const preview = JSON.parse(await command(...pilot, "--json"));
    expect(preview).toMatchObject({ phase: "review", variant: 15, turns: 2, tools: "none" });
    const instructions = await command(...pilot);
    expect(instructions).toContain("The remote agent may act independently");
    expect(instructions).toContain("--approve-pilot " + preview.reviewDigest);
    expect(instructions).toContain("Round 2\n" + preview.prompts[1]);
    await expect(command(...pilot, "--approve-pilot", "0".repeat(64))).rejects.toThrow(/review/i);
    expect(turns).toEqual([]);
    const file = join(root, "proof.json");
    const result = await command(...pilot, "--approve-pilot", preview.reviewDigest, "--save-proof", file);
    expect(turns).toEqual([[preview.prompts[0]], preview.prompts]);
    expect(result).toContain("2 of 2 rounds matched");
    expect(result).toContain("Fictional drafts only. Nothing was sent for review.");
    expect(result).toContain("Run check code");
    const verify = (key: string, ...options: string[]) => command("verify-pilot", file, "--key", key, ...options);
    expect(await verify(preview.key)).toContain("Replayed 2 of 2 answers");
    expect(JSON.parse(await verify(preview.key, "--json"))).toMatchObject({ matched: 2, replayed: 2, passed: true, scope: "fictional-board" });
    await expect(verify("0".repeat(64))).rejects.toThrow("Cannot verify");
    // A careless agent earns no matched round, and its proof cannot replace the file that already exists.
    careful = false;
    const saved = readFileSync(file, "utf8");
    const failed = await command(...pilot, "--approve-pilot", preview.reviewDigest, "--save-proof", file);
    expect(process.exitCode).toBe(2);
    expect(readFileSync(file, "utf8")).toBe(saved);
    expect(failed).toContain("could not create a new proof file. No existing file was replaced.");
    expect(failed).toContain("0 of 2 rounds matched");
    expect(failed).toContain("Round 1   could not apply reply");
    expect(failed).toContain("Round 2   wrong list for one or more cards");
    expect(failed).toContain("For review after round 1   None");
    expect(failed).toContain("AMC could not read the whole reply.");
    expect(failed).toContain("1 of 2 replies replayable");
    expect(turns).toHaveLength(4);
    expect(await command("add", "--revoke-target", approved.targetId)).toContain("Approval removed for " + approved.targetId);
    await expect(command(...pilot, "--approve-pilot", preview.reviewDigest)).rejects.toThrow("revoked");
    // Only Studio can run Codex. Its signed proof reads offline and says what nobody reported.
    const signer = ed25519Signer(generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString());
    const row = JSON.parse(Buffer.from(JSON.parse(saved).envelope.payload, "base64").toString());
    const codex = { ...row, key: signer.keyid, source: "native", modelCheck: "codex-unreported", requestedModelSha256: sha256Hex("codex-default") };
    writeFileSync(file, JSON.stringify({ publicKeyPem: signer.publicKeyPem,
      envelope: signDsse(stationType, Buffer.from(canonicalize(codex)!), signer) }));
    expect(await verify(signer.keyid)).toContain("Codex did not report which model answered either round.");
    writeFileSync(file, "x".repeat(65_537));
    await expect(verify(preview.key)).rejects.toThrow("up to 64 KiB");
    expect(turns).toHaveLength(4);
  } finally {
    await gateway?.close();
    desk.close();
    lockVault(workspace);
    rmSync(root, { recursive: true, force: true });
  }
}, LOADED_MS);

test.each(["short", "details", "script"])("agent add takes the job, name and AI in the %s form", async mode => {
  const workspace = mkdtempSync(join(tmpdir(), "agent-add-"));
  try {
    vi.stubEnv("AMC_HOME", join(workspace, "home"));
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    vi.spyOn(process, "cwd").mockReturnValue(workspace);
    if (mode !== "script") process.stdin.isTTY = true; // questions need a person at a terminal
    const answers = { agentName: "Notes", primaryTasks: "Draft notes", templateId: "openai" };
    const prompt = vi.spyOn(inquirer, "prompt").mockResolvedValue(mode === "script" ? {} : answers);
    const flags = mode === "details" ? ["--details"] : mode === "script" ? ["--name", "Notes", "--job", "Draft notes", "--ai", "openai"] : [];
    const out = await command("add", ...flags);
    expect(out).toContain("Agent added: notes");
    expect(out).toContain("What it does: Draft notes");
    expect(out.includes("Config signature:")).toBe(mode === "details");
    const questions = prompt.mock.calls.at(-1)?.[0] as unknown as { name: string; when: boolean | ((a: typeof answers) => boolean) }[];
    const asked = questions.filter(q => typeof q.when === "function" ? q.when(answers) : q.when).map(q => q.name);
    if (mode === "details") expect(asked).toEqual(expect.arrayContaining(["baseUrl", "agentId", "role", "domain", "riskTier"]));
    else expect(asked).toEqual(mode === "script" ? [] : ["primaryTasks", "agentName", "templateId"]);
  } finally {
    lockVault(workspace);
    rmSync(workspace, { recursive: true, force: true });
  }
});

async function agentFolder(run: (workspace: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "amc-provider-")), workspace = join(root, "folder");
  vi.stubEnv("HOME", root);
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("AMC_NO_SIGN", "0");
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    vi.spyOn(process, "cwd").mockReturnValue(workspace);
    await run(workspace);
  } finally {
    vi.restoreAllMocks();
    lockVault(workspace);
    rmSync(root, { force: true, recursive: true });
  }
}

test("agent add lists the missing flags when the terminal cannot ask", () => agentFolder(async () => {
  process.stdin.isTTY = false;
  const base = ["add", "--name", "Reports", "--job", "Write reports"];
  await expect(command("add")).rejects.toThrow("--name, --job and --ai");
  await expect(command(...base, "--ai", "openai", "--address", "https://other.invalid")).rejects.toThrow("Add --key");
  await expect(command(...base, "--ai", "openai", "--details")).rejects.toThrow("Leave out --details");
  const { needsKeyName } = await import("../../src/fleet/registry.js");
  for (const [address, needed] of [["https://api.openai.com/v1", false], ["https://other.invalid", true]] as const) {
    expect(needsKeyName({ ai: "openai", address })).toBe(needed);
    expect(needsKeyName({ ai: "openai", address, key: "none" })).toBe(false);
  }
}));

const here = "https://api.openai.com", elsewhere = "https://elsewhere.invalid";
const gatewayAgent = async (workspace: string, baseUrl: string, shared: boolean, limits = true, routePrefix = "/openai") => {
  const { getAgentPaths } = await import("../../src/fleet/paths.js");
  saveAgentConfig(workspace, buildAgentConfig({ agentId: "reports", agentName: "Reports", role: "Write reports",
    domain: "Desk", primaryTasks: ["Write reports"], stakeholders: ["Owner"], riskTier: "low", templateId: "openai",
    baseUrl, routePrefix, auth: { type: "none" } }));
  const config = gatewayConfig(baseUrl);
  config.routes = [{ ...config.routes[0]!, prefix: routePrefix, agentId: shared ? "default" : "reports",
    ...(limits && { refuseRequestFields: ["trace"] }) }];
  config.upstreams.openai!.allowNonPublicAddresses = ["10.1.1.2"];
  const { configPath, sigPath } = initGatewayConfig(workspace, config);
  const { agentConfig, agentConfigSig } = getAgentPaths(workspace, "reports");
  process.stdin.isTTY = true;
  const paper: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...words: unknown[]) => { paper.push(words.join(" ")); });
  const { changeAi } = await import("../../src/cli/agentAi.js");
  return { config, paper, change: () => changeAi(workspace, "reports", true),
    read: () => [agentConfig, agentConfigSig, configPath, sigPath].map(path => readFileSync(path, "utf8")) };
};

describeProviderChanges();

function describeProviderChanges() {
  for (const shared of [true, false]) {
    const kind = shared ? "shared" : "own";
    test.each([here, here + ":8443", here + "/api"])("provider add keeps the " + kind + " host limits at %s", baseUrl => agentFolder(async workspace => {
      const { change, paper } = await gatewayAgent(workspace, here, shared, true, shared ? "/openai" : "/reports");
      vi.spyOn(inquirer, "prompt").mockResolvedValueOnce({ templateId: "now", baseUrl, authType: "bearer_env", authEnv: "REPORTS_KEY" }).mockResolvedValueOnce({ go: true });
      const lines = await change();
      const { loadGatewayConfig, verifyGatewayConfigSignature } = await import("../../src/gateway/config.js");
      const { signedAgentConfig } = await import("../../src/fleet/registry.js");
      const gateway = loadGatewayConfig(workspace), agent = signedAgentConfig(workspace, "reports").config.provider;
      expect(verifyGatewayConfigSignature(workspace).valid).toBe(true);
      expect(agent.routePrefix).toBe(shared ? "/openai-reports" : "/reports");
      expect(gateway.routes.find(route => route.prefix === agent.routePrefix)).toMatchObject({ agentId: "reports", refuseRequestFields: ["trace"], upstream: agent.upstreamId });
      expect(gateway.upstreams[agent.upstreamId]).toMatchObject({ baseUrl, allowNonPublicAddresses: ["10.1.1.2"], auth: { env: "REPORTS_KEY" } });
      if (shared) expect(gateway.upstreams.openai!.auth).toEqual({ type: "none" });
      expect(paper.join(" ")).toContain("trace");
      expect(lines.join(" ")).toContain("amc credentials set REPORTS_KEY");
      expect(lines.join(" ")).toContain("Agent config:");
    }));
    test.each([[here, elsewhere], [here, here + "."], ["http://localhost", "http://127.0.0.1"],
      ["${REPORTS_ADDRESS}", here]])("provider add preserves both signed pairs for a " + kind + " path from %s to %s", (from, to) => agentFolder(async workspace => {
      vi.stubEnv("REPORTS_ADDRESS", undefined);
      const { change, read } = await gatewayAgent(workspace, from, shared, true, shared ? "/openai" : "/reports");
      const before = read();
      vi.spyOn(inquirer, "prompt").mockResolvedValueOnce({ templateId: "now", baseUrl: to, authType: "none" });
      await expect(change()).rejects.toThrow("gateway has limits (trace)");
      expect(read()).toEqual(before);
    }));
  }
}

test("provider add changes the key at an address of the environment and keeps the limits there", () => agentFolder(async workspace => {
  const baseUrl = "${REPORTS_ADDRESS}";
  vi.stubEnv("REPORTS_ADDRESS", undefined);
  const { change, paper } = await gatewayAgent(workspace, baseUrl, false);
  vi.spyOn(inquirer, "prompt").mockResolvedValueOnce({ templateId: "now", authType: "bearer_env", authEnv: "NEW_KEY" }).mockResolvedValueOnce({ go: true });
  await change();
  const { loadGatewayConfig, verifyGatewayConfigSignature } = await import("../../src/gateway/config.js");
  const { signedAgentConfig } = await import("../../src/fleet/registry.js");
  const gateway = loadGatewayConfig(workspace), agent = signedAgentConfig(workspace, "reports").config.provider;
  expect(verifyGatewayConfigSignature(workspace).valid).toBe(true);
  expect(gateway.routes.find(({ prefix }) => prefix === agent.routePrefix)).toMatchObject({ agentId: "reports", refuseRequestFields: ["trace"], upstream: agent.upstreamId });
  expect(gateway.upstreams[agent.upstreamId]).toMatchObject({ baseUrl, auth: { env: "NEW_KEY" } });
  expect(paper.join(" ")).toContain("The gateway refuses there, as before, questions that hold: trace");
}));

test("provider add shows the default address and rechecks the signed gateway after confirmation", () => agentFolder(async workspace => {
  const { config, change, paper, read } = await gatewayAgent(workspace, "${REPORTS_ADDRESS:-https://example.org}", false, false);
  const before = read();
  vi.spyOn(inquirer, "prompt").mockResolvedValueOnce({ templateId: "now", baseUrl: elsewhere, authType: "none" })
    .mockImplementationOnce((async () => {
      initGatewayConfig(workspace, { ...config, streamPassthrough: true });
      return { go: true };
    }) as unknown as typeof inquirer.prompt);
  await expect(change()).rejects.toThrow("gateway changed while you answered");
  expect(read().slice(0, 2)).toEqual(before.slice(0, 2));
  expect(paper.join(" ")).not.toContain("10.1.1.2");
}));

test.each([["/", "/reports"], ["/api/v1", "/api-v1-reports"]])("provider add proposes a separate path for %s", (prefix, proposed) => agentFolder(async workspace => {
  const { change, paper } = await gatewayAgent(workspace, "${REPORTS_ADDRESS:-https://example.org}", true, false, prefix);
  vi.spyOn(inquirer, "prompt").mockImplementationOnce((async (questions: unknown) => {
    const path = (questions as { name: string; default: (a: object) => string; validate: (p: string, a: object) => unknown }[]).find(q => q.name === "routePrefix")!;
    const answer = { templateId: "now" };
    expect(path.default(answer)).toBe(proposed);
    expect(path.validate(proposed, answer)).toBe(true);
    expect(path.validate("/other/path_2", answer)).toBe(true);
    expect(path.validate("bad path", answer)).toMatch(/Begin with/);
    if (prefix !== "/") expect(path.validate(prefix + "/child", answer)).toMatch(/belongs to others/);
    return answer;
  }) as unknown as typeof inquirer.prompt).mockResolvedValueOnce({ go: false });
  expect(await change()).toEqual(["The AI of this agent was not changed."]);
  expect(paper.join(" ")).toContain("https://example.org (or the address in REPORTS_ADDRESS, where that is set)");
}));

test.each(["REPORTS_KEY", "none"])("agent add saves the supplied address with key choice %s without a terminal", key => agentFolder(async workspace => {
  process.stdin.isTTY = false;
  const { signedAgentConfig } = await import("../../src/fleet/registry.js");
  const output = await command("add", "--name", "Reports", "--job", "Write reports", "--ai", "openai", "--address", elsewhere, "--key", key);
  expect(output).toContain("Agent added: reports");
  expect(output).toContain(elsewhere);
  expect(output.includes("amc credentials set REPORTS_KEY")).toBe(key !== "none");
  expect(signedAgentConfig(workspace, "reports").config.provider).toMatchObject({ baseUrl: elsewhere,
    auth: key === "none" ? { type: "none" } : { env: key } });
}));

test("provider add keeps private addresses with the old host and chooses an unused route and upstream", () => agentFolder(async workspace => {
  const { config, change } = await gatewayAgent(workspace, here, true, false);
  const taken = "openai-reports";
  initGatewayConfig(workspace, { ...config, routes: [...config.routes, { ...config.routes[0]!, prefix: "/" + taken, upstream: taken }],
    upstreams: { ...config.upstreams, [taken]: config.upstreams.openai! } });
  vi.spyOn(inquirer, "prompt").mockResolvedValueOnce({ templateId: "now", baseUrl: elsewhere, authType: "none" }).mockResolvedValueOnce({ go: true });
  await change();
  const { loadGatewayConfig } = await import("../../src/gateway/config.js");
  const gateway = loadGatewayConfig(workspace);
  expect(gateway.routes.find(route => route.agentId === "reports")).toMatchObject({ prefix: "/openai-reports-2", upstream: "openai-reports-2" });
  expect(gateway.upstreams["openai-reports-2"]?.allowNonPublicAddresses ?? []).toEqual([]);
  expect(gateway.upstreams[taken]?.allowNonPublicAddresses).toEqual(["10.1.1.2"]);
}));

test("provider add keeps the signed files when the limited route has no upstream", () => agentFolder(async workspace => {
  const { config, change, read } = await gatewayAgent(workspace, here, true);
  initGatewayConfig(workspace, { ...config, routes: [{ ...config.routes[0]!, upstream: "missing" }] });
  const before = read();
  vi.spyOn(inquirer, "prompt").mockResolvedValueOnce({ templateId: "now", baseUrl: elsewhere, authType: "none" });
  await expect(change()).rejects.toThrow("gateway has limits (trace)");
  expect(read()).toEqual(before);
}));
