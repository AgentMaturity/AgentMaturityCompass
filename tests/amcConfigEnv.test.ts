import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAgentEnv } from "../src/config/amcConfigLoader.js";
import { defaultDeclarativeConfig, type AMCDeclarativeConfig } from "../src/config/amcConfigSchema.js";
import { runFromConfig } from "../src/config/amcConfigRunner.js";
import { configValidate } from "../src/config/amcConfigCli.js";

/**
 * The `env` block of amcconfig.yaml describes variables for the agent under evaluation. A workspace file is not a
 * place for AMC's own switches, keys, trust or state roots, nor for the loader, linker or runtime: those keys are
 * refused, and the block is never copied into AMC's own process (`amc config run` used to, before it verified evidence).
 */
const seen: { during?: Record<string, string | undefined> } = {};
vi.mock("../src/diagnostic/runner.js", () => ({
  runDiagnostic: vi.fn(async () => {
    seen.during = { AGENT_CONTEXT: process.env.AGENT_CONTEXT, AMC_LOG_LEVEL: process.env.AMC_LOG_LEVEL };
    throw new Error("fixture: stop after the environment was observed");
  })
}));

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });

const withEnv = (env: Record<string, string>): AMCDeclarativeConfig =>
  ({ ...defaultDeclarativeConfig(), agents: [{ id: "x", runtime: "any", riskTier: "med", env }] });
const refusal = (key: string) => `amcconfig.yaml env may not set ${key}: a workspace file is not where AMC's own settings, the loader, `
  + "the runtime or this machine's state roots are chosen. Set it in the environment of the shell or CI job that runs amc, "
  + "or, where AMC has a setting for it, in the signed workspace config (.amc/amc.config.yaml).";

describe("amcconfig.yaml env refuses AMC's own settings and the loader, runtime and state-root families", () => {
  it.each([
    "AMC_NO_SIGN", "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_CREDENTIALS_FILE", "AMC_SESSION_STORE", "AMC_VAULT_PASSPHRASE", "AMC_VAULT_REMEMBER",
    "AMC_IDENTITY_ALLOW_INSECURE_LOOPBACK", "AMC_TRUSTED_PROXY_CIDRS", "AMC_HOME", "AMC_CONTROL_CHECKPOINT_DIR", "AMC_SOME_FUTURE_SWITCH", "amc_no_sign",
    "NODE_OPTIONS", "NODE_PATH", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "PATH", "Path", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
    "XDG_CONFIG_HOME", "TMPDIR", "TEMP", "TMP", "HTTPS_PROXY", "http_proxy", "NO_PROXY", "SSL_CERT_FILE", "GIT_SSH_COMMAND", "SSH_AUTH_SOCK"
  ])("refuses %s, names it and says where it belongs", key => {
    const scoped = withEnv({ AGENT_CONTEXT: "ward", [key]: "x" });
    expect(() => resolveAgentEnv(scoped, scoped.agents[0]!)).toThrow(refusal(key));
    const global = { ...defaultDeclarativeConfig(), env: { [key]: "x" } } as AMCDeclarativeConfig;
    expect(() => resolveAgentEnv(global, { id: "x", runtime: "any", riskTier: "med" })).toThrow(refusal(key));
  });

  it("allows the agent's own variables and the documented AMC_LOG_LEVEL", () => {
    const allowed = withEnv({ AGENT_CONTEXT: "hospital-inpatient", COMPLIANCE_MODE: "strict", AMC_LOG_LEVEL: "info" });
    expect(resolveAgentEnv(allowed, allowed.agents[0]!))
      .toEqual({ AGENT_CONTEXT: "hospital-inpatient", COMPLIANCE_MODE: "strict", AMC_LOG_LEVEL: "info" });
  });
});

describe("amc config run never copies the env block into AMC's own process", () => {
  it("the verification step sees none of the block's variables", async () => {
    const ws = mkdtempSync(join(tmpdir(), "amc-config-env-"));
    dirs.push(ws);
    writeFileSync(join(ws, "amcconfig.yaml"), [
      "version: \"1.0\"", "agents:", "  - id: ward-bot", "    runtime: any", "    env:", "      AGENT_CONTEXT: ward", "env:", "  AMC_LOG_LEVEL: debug", ""
    ].join("\n"));
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubEnv("AGENT_CONTEXT", undefined);
    vi.stubEnv("AMC_LOG_LEVEL", undefined);
    seen.during = undefined;
    await runFromConfig({ workspace: ws });
    expect(seen.during).toEqual({ AGENT_CONTEXT: undefined, AMC_LOG_LEVEL: undefined });
    vi.unstubAllEnvs();
  });
});

describe("amc config validate refuses what amc config run refuses", () => {
  const validate = (envBlock: string[]): { exit: number | undefined; errors: string } => {
    const ws = mkdtempSync(join(tmpdir(), "amc-config-validate-"));
    dirs.push(ws);
    writeFileSync(join(ws, "amcconfig.yaml"), ["version: \"1.0\"", "agents:", "  - id: my-agent", "    runtime: any", "env:", ...envBlock, ""].join("\n"));
    const errors: string[] = [];
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation((line: unknown) => { errors.push(String(line)); });
    let exit: number | undefined;
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => { exit = code; return undefined as never; }) as typeof process.exit);
    configValidate({ workspace: ws });
    return { exit, errors: errors.join("\n") };
  };

  it("an AMC setting an earlier build let the env block carry fails validation with the refusal run gives", () => {
    const result = validate(["  AMC_LOG_LEVEL: debug", "  AMC_STUDIO_PORT: \"4471\""]);
    expect(result.exit).toBe(1);
    expect(result.errors).toContain(refusal("AMC_STUDIO_PORT"));
  });

  it("the block the config init template documents stays valid", () => {
    expect(validate(["  AMC_LOG_LEVEL: debug", "  MY_CUSTOM_VAR: value"])).toEqual({ exit: undefined, errors: "" });
  });
});
