import inquirer from "inquirer";
import { fixtureLogin } from "./helpers/ownerFactor.js";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * P1-40: `amc init --coding` and `amc init --regulated`. The platform and both shell backends are pinned where the
 * shell decision is asserted, so those rows do not depend on the host (as tests/nativeShellComposition.test.ts does).
 */
const backend = vi.hoisted(() => ({ bwrap: { ok: true } as { ok: true } | { ok: false; reason: string },
  seatbelt: { ok: true } as { ok: true } | { ok: false; reason: string } }));
vi.mock("../src/sandbox/bwrapBackend.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/sandbox/bwrapBackend.js")>()),
  bwrapBackend: () => ({ kind: "bwrap", available: () => backend.bwrap, run: vi.fn() })
}));
vi.mock("../src/sandbox/seatbeltNativeShell.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/sandbox/seatbeltNativeShell.js")>()),
  seatbeltNativeShell: () => ({ kind: "seatbelt", available: () => backend.seatbelt, run: vi.fn() })
}));

import { checkToolsetReadiness } from "../src/agent/agentToolset.js";
import { verifyApprovalPolicySignature } from "../src/approvals/approvalPolicyEngine.js";
import { activeUserRecord } from "../src/auth/authApi.js";
import { verifyBudgetsConfigSignature } from "../src/budgets/budgets.js";
import { activeControlPlan } from "../src/catalog/compiler/activate.js";
import { assertSignedPlan } from "../src/catalog/compiler/sign.js";
import { loadCatalog } from "../src/catalog/loader.js";
import { verifyAmcConfigSignature } from "../src/config/amcConfigSignature.js";
import { readPresets, resolvePreset } from "../src/presets/agentPresets.js";
import { inspectRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { AMCNativeClient } from "../src/sdk/nativeAgentClient.js";
import { applyStarterProfile, runStarterInit, starterProfileFlag } from "../src/setup/starterProfiles.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { SECRET_PATHS } from "../src/toolhub/closedPaths.js";
import { loadVerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import { lockVault } from "../src/vault/vault.js";
import { freePort } from "./helpers/piHookFixtures.js";
import { initWorkspace, loadAMCConfig } from "../src/workspace.js";

const OWNER = { username: "starter-owner", password: "starter-owner-password" };
const PASSPHRASE = "starter-profile-passphrase";
const CLI = resolve("dist/cli.js");
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const dirs: string[] = [];

afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  backend.bwrap = { ok: true };
  backend.seatbelt = { ok: true };
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) {
    try { lockVault(dir); } catch { /* not a workspace */ }
    rmSync(dir, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

/** An empty directory with the operator's passphrase and a control checkpoint root outside it. */
function emptyDir(): string {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", PASSPHRASE);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(tempDir("amc-starter-ckpt-"), "checkpoints"));
  return tempDir("amc-starter-");
}

function workspace(): string {
  const root = emptyDir();
  initWorkspace({ workspacePath: root });
  return root;
}

function bash(ws: string) {
  return loadVerifiedToolsConfigSnapshot(ws).config?.tools.allowedTools.find((tool) => tool.name === "bash");
}

describe("amc init --coding (P1-40)", () => {
  it("signs fs.read, fs.write, fs.edit and a contained bash with no egress, a warn firewall, profile dev and an active owner", () => {
    const ws = workspace();
    const report = applyStarterProfile(ws, "coding", OWNER);

    const tools = loadVerifiedToolsConfigSnapshot(ws);
    expect(tools.signatureValid).toBe(true);
    expect(tools.config?.tools.allowedTools.map((tool) => tool.name)).toEqual(["fs.read", "fs.write", "fs.edit", "ls", "glob", "grep", "bash", "skill.load", "session.spill_read", "job_start", "job_list", "job_output", "job_kill", "todo", "plan", "plan_exit", "ask_user", "amc_look", "delegate"]);
    expect(tools.config?.tools.allowedTools.find(tool => tool.name === "delegate")).toMatchObject({ actionClass: "READ_ONLY" });
    expect(bash(ws)?.questions).toEqual({ looking: true });
    expect(bash(ws)?.nativeSandbox).toEqual({ kind: "os-native", writableDirectories: ["."], homeReading: "closed", hiddenNames: SECRET_PATHS });
    const text = readFileSync(join(ws, ".amc", "tools.yaml"), "utf8");
    expect(text).toContain("#       egress: { allowHosts: [registry.npmjs.org, pypi.org, files.pythonhosted.org] }");
    expect(text).toContain("# then run: amc tools sign");

    const firewall = inspectRuntimeFirewallPolicy(ws);
    expect([firewall.integrity, firewall.policy?.mode]).toEqual(["trusted", "warn"]);
    expect(loadAMCConfig(ws).profile).toBe("dev");
    expect(verifyAmcConfigSignature(ws).valid, "saveAMCConfig was followed by a re-sign").toBe(true);
    expect(verifyBudgetsConfigSignature(ws).valid).toBe(true);
    expect(activeUserRecord(ws, report.owner.userId)?.roles).toEqual(["OWNER"]);
    const presets = readPresets(ws);
    expect(presets.ok && presets.presets.length).toBe(0);
    expect(report.plan).toBeNull();
    expect(report.readiness.ready, report.readiness.blockers.join("; ")).toBe(true);
    expect(report.nextCommand).toBe("amc chat");
    expect(report.monitorFingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each([["linux", "linux-bwrap"], ["darwin", "macos-seatbelt"]] as const)("offers bash confined on %s", (os, boundary) => {
    const ws = workspace();
    applyStarterProfile(ws, "coding", OWNER);
    Object.defineProperty(process, "platform", { ...platform, value: os });
    expect(checkToolsetReadiness(ws).shell).toMatchObject({ offered: true, enforcement: "enforced", boundary });
  });

  it("never replaces an existing users.yaml", () => {
    const ws = workspace();
    const first = applyStarterProfile(ws, "coding", OWNER);
    expect(() => applyStarterProfile(ws, "regulated", { username: "intruder", password: "intruder-password" })).toThrow("users.yaml exists");
    expect(activeUserRecord(ws, first.owner.userId)?.username).toBe(OWNER.username);
    expect(inspectRuntimeFirewallPolicy(ws).policy?.mode, "nothing was rewritten").toBe("warn");
  });

  it("reports the broken signature when tools.yaml is edited after init without re-signing", () => {
    const ws = workspace();
    applyStarterProfile(ws, "coding", OWNER);
    appendFileSync(join(ws, ".amc", "tools.yaml"), "# edited after signing\n");
    const readiness = checkToolsetReadiness(ws);
    expect(readiness.ready).toBe(false);
    expect(readiness.blockers.join("\n")).toContain("tool allowlist is not verifiable");
  });
});

describe("S8 web tools through the starter profiles (P2-13)", () => {
  const web = (ws: string) => loadVerifiedToolsConfigSnapshot(ws).config?.tools.allowedTools.filter((tool) => ["web_fetch", "web_search"].includes(tool.name));

  it("--coding grants web_fetch and web_search only the named hosts, in the signed policy; without hosts they stay off", () => {
    const ws = workspace();
    applyStarterProfile(ws, "coding", OWNER, ["docs.example.org", "https://registry.example.org:8443"]);
    expect(loadVerifiedToolsConfigSnapshot(ws).signatureValid).toBe(true);
    expect(checkToolsetReadiness(ws).ready, checkToolsetReadiness(ws).blockers.join("; ")).toBe(true);
    expect(web(ws)?.map((tool) => [tool.name, tool.actionClass, tool.allow?.hostAllowlist])).toEqual([
      ["web_fetch", "NETWORK_EXTERNAL", ["docs.example.org", "https://registry.example.org:8443"]],
      ["web_search", "NETWORK_EXTERNAL", ["docs.example.org", "https://registry.example.org:8443"]]]);
    const plain = workspace();
    applyStarterProfile(plain, "coding", OWNER);
    expect(web(plain)).toEqual([]);
    expect(loadVerifiedToolsConfigSnapshot(plain).config?.tools.allowedTools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["ask_user", "todo", "plan", "plan_exit", "amc_look"]));
  });

  it("--regulated keeps them off, and a malformed host or a host without --coding is refused before anything is written", () => {
    const ws = workspace();
    expect(() => applyStarterProfile(ws, "regulated", OWNER, ["docs.example.org"])).toThrow("--regulated keeps web_fetch and web_search off.");
    expect(existsSync(join(ws, ".amc", "users.yaml")), "nothing was written").toBe(false);
    expect(() => starterProfileFlag({ regulated: true, webAllowHost: ["docs.example.org"] })).toThrow("--web-allow-host enables web_fetch and web_search in --coding only");
    expect(() => starterProfileFlag({ webAllowHost: ["docs.example.org"] })).toThrow("--coding only");
    for (const bad of ["*.example.org", "https://docs.example.org/path", "user:pass@docs.example.org", "ftp://docs.example.org"]) {
      expect(() => starterProfileFlag({ coding: true, webAllowHost: [bad] })).toThrow("is not a hostname or an http(s) origin");
    }
  });
});

describe("amc init --regulated (P1-40)", () => {
  it("blocks at the firewall, signs the regulated approval preset, isolates the config and leaves egress denied", () => {
    const ws = workspace();
    const report = applyStarterProfile(ws, "regulated", OWNER);

    expect(inspectRuntimeFirewallPolicy(ws).policy?.mode).toBe("block");
    const preset = resolvePreset(ws, "regulated");
    expect(preset.ok && preset.preset).toMatchObject({ approveTools: "WRITE_HIGH", tools: "workspace", providerId: "stub" });
    expect(verifyApprovalPolicySignature(ws).valid).toBe(true);
    const config = loadAMCConfig(ws);
    expect([config.profile, config.security.trustBoundaryMode]).toEqual(["prod", "isolated"]);
    expect(verifyAmcConfigSignature(ws).valid).toBe(true);
    expect(bash(ws)?.nativeSandbox).toEqual({ kind: "os-native", writableDirectories: ["."], homeReading: "closed", hiddenNames: SECRET_PATHS });
    expect(bash(ws)?.nativeSandbox?.egress, "deny-by-default egress").toBeUndefined();
    expect(activeUserRecord(ws, report.owner.userId)).not.toBeNull();
    expect(report.readiness.ready, report.readiness.blockers.join("; ")).toBe(true);
    expect(report.nextCommand).toBe(`amc agent-loop run '{"tool":"fs.write","arguments":{"path":"hello.txt","content":"hi"}}' --provider stub --tools workspace --preset regulated`);
  });

  it("compiles and signs a Layer 0 plan, names the facts it waits for and activates nothing", () => {
    const ws = workspace();
    const { plan } = applyStarterProfile(ws, "regulated", OWNER);
    expect(plan?.status, "no deployment fact is guessed, so the plan waits for them").toBe("blocked");
    const compiled = JSON.parse(readFileSync(join(plan!.outDir, "plan.json"), "utf8"));
    const signature = JSON.parse(readFileSync(join(plan!.outDir, "plan.sig.json"), "utf8")).signature;
    expect(() => assertSignedPlan(ws, { plan: compiled, signature })).not.toThrow();
    const layer0 = [...loadCatalog().controls.keys()].filter((id) => id.startsWith("L0-")).sort();
    expect(layer0.length).toBeGreaterThan(0);
    expect(compiled.requirements.map((r: { controlId: string }) => r.controlId).sort()).toEqual(expect.arrayContaining(layer0));
    expect(plan!.unresolved.length).toBeGreaterThan(0);
    // Layer 0 waits for useCases and jurisdictions. Wealth adds stations because an unknown station may include
    // wealth; Technology adds domains, Governance adds dataClasses/entityTypes/roles, and Environment also needs entityTypes/roles.
    const facts = new Set(plan!.unresolved.flatMap((r) => r.missingFacts));
    expect(facts).toEqual(new Set(["useCases", "jurisdictions", "stations", "domains", "dataClasses", "entityTypes", "roles"]));
    // The SDK page names exactly the facts this plan waits for.
    const page = readFileSync(join(import.meta.dirname, "..", "docs", "sdk", "TYPESCRIPT_SDK.md"), "utf8").replace(/\s+/g, " ");
    const stated = /plan stays blocked until you state (.+?) in the profile/.exec(page)?.[1] ?? "";
    expect(new Set([...stated.matchAll(/`([A-Za-z]+)`/g)].map((m) => m[1]))).toEqual(facts);
    expect(existsSync(plan!.profilePath)).toBe(true);
    expect(activeControlPlan(ws), "activation needs stated facts and two other approvers").toBeNull();
  });
});

describe("init flag refusals (P1-40)", () => {
  it("refuses combinations before anything is written", () => {
    expect(starterProfileFlag({})).toBeNull();
    expect(starterProfileFlag({ coding: true })).toBe("coding");
    expect(() => starterProfileFlag({ coding: true, regulated: true })).toThrow("--coding and --regulated are mutually exclusive.");
    expect(() => starterProfileFlag({ regulated: true, minimal: true })).toThrow("--regulated cannot be combined with --minimal.");
    expect(() => starterProfileFlag({ coding: true, trustBoundary: "shared" })).toThrow("--coding sets the trust boundary; drop --trust-boundary.");
    expect(() => starterProfileFlag({ regulated: true, skipVault: true }))
      .toThrow("A regulated workspace needs a real vault passphrase; set AMC_VAULT_PASSPHRASE or run interactively.");
    expect(() => starterProfileFlag({ coding: true, skipVault: true }))
      .toThrow("A coding workspace needs a real vault passphrase; set AMC_VAULT_PASSPHRASE or run interactively.");
  });

  it("the installed CLI refuses --regulated --skip-vault and leaves no workspace", () => {
    const dir = tempDir("amc-starter-cli-");
    const env = { ...process.env, AMC_VAULT_PASSPHRASE: "" };
    const r = spawnSync(process.execPath, [CLI, "init", "--regulated", "--skip-vault"], { cwd: dir, env, encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("A regulated workspace needs a real vault passphrase; set AMC_VAULT_PASSPHRASE or run interactively.");
    expect(existsSync(join(dir, ".amc"))).toBe(false);
  });
});

describe("runStarterInit (P1-40)", () => {
  it("asks twice for a masked vault passphrase and leaves the folder alone when the entries differ", async () => {
    const dir = emptyDir();
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    try {
      const prompt = vi.spyOn(inquirer, "prompt")
        .mockResolvedValueOnce({ value: PASSPHRASE })
        .mockResolvedValueOnce({ value: "a-different-entry" });
      await expect(runStarterInit(dir, "coding")).rejects.toThrow("Vault passphrase: the two entries differ");
      expect(prompt).toHaveBeenCalledTimes(2);
      expect(prompt).toHaveBeenLastCalledWith([expect.objectContaining({ type: "password", mask: "*", message: "Vault passphrase (again)" })]);
      expect(existsSync(join(dir, ".amc"))).toBe(false);
      expect(process.env.AMC_VAULT_PASSPHRASE).toBeUndefined();
    } finally {
      if (tty) Object.defineProperty(process.stdin, "isTTY", tty);
      else Reflect.deleteProperty(process.stdin, "isTTY");
    }
  });

  it("never generates a passphrase: a non-interactive shell without one is refused", async () => {
    const dir = emptyDir();
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
    await expect(runStarterInit(dir, "regulated")).rejects.toThrow("A regulated workspace needs a real vault passphrase");
    expect(existsSync(join(dir, ".amc"))).toBe(false);
  });

  it("needs the owner's credentials from the operator and refuses an existing workspace", async () => {
    const dir = emptyDir();
    await expect(runStarterInit(dir, "coding")).rejects.toThrow("AMC_BOOTSTRAP_OWNER_PASSWORD");
    mkdirSync(join(dir, ".amc"));
    vi.stubEnv("AMC_BOOTSTRAP_OWNER_USERNAME", OWNER.username);
    vi.stubEnv("AMC_BOOTSTRAP_OWNER_PASSWORD", OWNER.password);
    // UX-01: --coding over an existing .amc is the in-place move, which needs a person at a terminal (tests/codingAdoption.test.ts).
    await expect(runStarterInit(dir, "coding")).rejects.toThrow("Nothing was changed.");
    await expect(runStarterInit(dir, "regulated")).rejects.toThrow("already has an .amc directory");
  });

  it("collects the secrets before --force deletes anything", async () => {
    const dir = emptyDir();
    mkdirSync(join(dir, ".amc"));
    writeFileSync(join(dir, ".amc", "keep"), "an existing workspace");
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
    await expect(runStarterInit(dir, "coding", true)).rejects.toThrow("needs a real vault passphrase");
    expect(existsSync(join(dir, ".amc", "keep")), "a refused --force leaves the workspace alone").toBe(true);
  });

  it("refuses an owner password the account policy refuses before anything is written (skeptic SK-5)", async () => {
    const dir = emptyDir();
    vi.stubEnv("AMC_BOOTSTRAP_OWNER_USERNAME", OWNER.username);
    vi.stubEnv("AMC_BOOTSTRAP_OWNER_PASSWORD", "elevenchar1");
    await expect(runStarterInit(dir, "coding")).rejects.toThrow("The owner's Studio password is refused: password must be at least 12 characters; nothing was written.");
    vi.stubEnv("AMC_BOOTSTRAP_OWNER_PASSWORD", OWNER.username.toUpperCase());
    await expect(runStarterInit(dir, "coding")).rejects.toThrow("password must not be the username");
    expect(existsSync(join(dir, ".amc"))).toBe(false);
  });

  it("names the cause when a phase fails after the workspace was initialized (skeptic SK-5)", async () => {
    const dir = emptyDir();
    vi.stubEnv("AMC_BOOTSTRAP_OWNER_USERNAME", OWNER.username);
    vi.stubEnv("AMC_BOOTSTRAP_OWNER_PASSWORD", OWNER.password);
    await expect(runStarterInit(dir, "regulated", false, ["example.com"])).rejects.toThrow("starter profile did not complete (starter-init: --regulated keeps web_fetch and web_search off.)");
  });

  it("initializes a ready workspace and prints no secret", async () => {
    const dir = emptyDir();
    vi.stubEnv("AMC_BOOTSTRAP_OWNER_USERNAME", OWNER.username);
    vi.stubEnv("AMC_BOOTSTRAP_OWNER_PASSWORD", OWNER.password);
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { lines.push(args.join(" ")); });
    const report = (await runStarterInit(dir, "coding"))!;
    const out = lines.join("\n");
    expect(report.readiness.ready).toBe(true);
    expect(out).not.toContain(PASSPHRASE);
    expect(out).not.toContain(OWNER.password);
    expect(out).toContain(report.monitorFingerprint);
    expect(out).toContain("Confirm the key of this folder once: amc trust pin-monitor. AMC then notices when somebody puts other records here.\n"
      + `  For scripts, keep this line outside the folder: export AMC_EXPECTED_MONITOR_FINGERPRINT=${report.monitorFingerprint}`);
    expect(out).toContain("Next: amc chat\n  AMC asks which AI you want. To try the chat with made-up answers first: amc chat --provider stub");
    expect(out).not.toMatch(/\b(certified|compliant)\b/i);
    // T-107: a starter workspace has no public log configured, so init points at the anchoring guide.
    expect(out).toContain("This ledger has no public log anchor");
    expect(out).toContain("docs/PUBLIC_ANCHORING.md");
  });
});

describe("ACP and Studio still start in each starter workspace (P1-40)", () => {
  it.each(["coding", "regulated"] as const)("%s", async (kind) => {
    const ws = workspace();
    applyStarterProfile(ws, kind, OWNER);
    const client = await AMCNativeClient.start({ workspace: ws, provider: "stub", tools: "workspace", command: [process.execPath, CLI] });
    try {
      expect((await client.newSession()).sessionId).toMatch(/\S/);
    } finally {
      await client.close();
    }
    const token = "starter-profile-admin-token";
    const studio = await startStudioApiServer({ workspace: ws, host: "127.0.0.1", port: await freePort(), token });
    try {
      const login = await fetch(`${studio.url}/auth/login`, { method: "POST", body: JSON.stringify({ ...OWNER, ...fixtureLogin(ws, OWNER.username) }),
        headers: { "x-amc-admin-token": token, "content-type": "application/json" } });
      expect(login.status, "the owner signs in to Studio with the login init recorded").toBe(200);
    } finally {
      await studio.close();
    }
  }, 60_000);
});

it("a coding starter suggests the package sites used here without granting access", async () => {
  const dir = emptyDir();
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  vi.stubEnv("AMC_BOOTSTRAP_OWNER_USERNAME", OWNER.username);
  vi.stubEnv("AMC_BOOTSTRAP_OWNER_PASSWORD", OWNER.password);
  writeFileSync(join(dir, "package.json"), "{}");
  writeFileSync(join(dir, "requirements.txt"), "");
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { lines.push(args.join(" ")); });
  await runStarterInit(dir, "coding");
  expect(lines.join("\n")).toContain("This folder uses npm and Python. Commands can load from there after: amc sandbox sites add npm python");
  expect(lines.join("\n")).not.toContain("npm python rust");
});
