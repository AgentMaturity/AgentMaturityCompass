import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { addUser, createSession, initUsersConfig } from "../src/auth/authApi.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { issueAgentToken } from "../src/studio/studioState.js";
import {
  CLI_BRIDGE_MAX_BATCH, CLI_BRIDGE_MAX_TIMEOUT_MS, DANGEROUS_COMMANDS, INTERACTIVE_COMMANDS, RESTRICTED_CLI_COMMANDS,
  cliExecRefusal, validateCliExec
} from "../src/studio/cliBridge.js";
import { PROVIDER_KEY_ENV_NAMES, bridgedCliChildEnv } from "../src/utils/providerKeys.js";
import type { CliCommandInventoryEntry } from "../src/cliUx.js";

/**
 * Studio's CLI bridge, least privilege (T-002): an OPERATOR runs only the read-only allow list, a bridged child holds
 * no secret, the confirm and interactive lists name real commands, and the server caps timeout and batch length.
 *
 * Every `amc` child spawned in this file is recorded and answered by a stand-in, so "nothing spawned" is a count.
 */
const spawns = vi.hoisted(() => [] as { argv: string[]; env: NodeJS.ProcessEnv }[]);
vi.mock("node:child_process", async importOriginal => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn(file: string, args: readonly string[], options: { env: NodeJS.ProcessEnv }) {
      if (!String(args[0] ?? "").endsWith("amc.js")) return (actual.spawn as (...a: unknown[]) => unknown)(file, args, options);
      spawns.push({ argv: args.slice(1), env: options.env });
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
      setImmediate(() => { child.stdout.emit("data", Buffer.from('{"ok":true}')); child.emit("close", 0); });
      return child;
    },
  };
});

const FAMILIES = ["user", "lease", "host", "vault", "mode", "agent-loop"] as const;
// One real command per family the restricted caller must never reach, and one signing command.
const REFUSED_SAMPLES = ["user list", "lease issue", "host list", "vault status", "mode owner", "agent-loop run", "tools sign"];
const FAKE_SECRETS = { GITHUB_TOKEN: "ghp_fixture_not_real", OPENAI_API_KEY: "sk-fixture-not-real" };

/** cli.ts parses argv when imported, so the live tree comes from the built CLI's own inventory, internal commands included. */
let inventoryCache: CliCommandInventoryEntry[] | undefined;
function liveInventory(): CliCommandInventoryEntry[] {
  inventoryCache ??= (JSON.parse(execFileSync(process.execPath, [resolve("dist/cli.js"), "commands", "--json", "--include-internal"],
    { cwd: tmpdir(), encoding: "utf8", maxBuffer: 16 * 1024 * 1024, env: { ...process.env, NO_COLOR: "1" } })) as { commands: CliCommandInventoryEntry[] }).commands;
  return inventoryCache;
}

/** Every way to type `path`: at each level the command's name or one of its own aliases (cliUx lists those bare). */
function spellings(path: string): string[] {
  const words = path.split(" ");
  let out = [""];
  for (let i = 0; i < words.length; i++) {
    const entry = liveInventory().find(command => command.path === words.slice(0, i + 1).join(" "));
    const names = [words[i]!, ...(entry?.aliases ?? []).filter(alias => !alias.includes(" "))];
    out = out.flatMap(prefix => names.map(name => (prefix ? `${prefix} ${name}` : name)));
  }
  return out;
}

let workspace: string;
let api: Awaited<ReturnType<typeof startStudioApiServer>>;
let operatorCookie: string;
let ownerCookie: string;
let viewerCookie: string;
let agentToken: string;

beforeAll(async () => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "cli-bridge-least-privilege-fixture");
  for (const [key, value] of Object.entries(FAKE_SECRETS)) vi.stubEnv(key, value);
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-cli-least-privilege-")));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  const owner = initUsersConfig({ workspace, username: "owner", password: "fixture-owner-password" }).owner;
  const operator = addUser({ workspace, username: "operator", password: "fixture-operator-password", roles: ["OPERATOR"] });
  ownerCookie = `amc_session=${createSession({ workspace, user: owner }).token}`;
  operatorCookie = `amc_session=${createSession({ workspace, user: operator }).token}`;
  const viewer = addUser({ workspace, username: "viewer", password: "fixture-viewer-password", roles: ["VIEWER", "AUDITOR"] });
  viewerCookie = `amc_session=${createSession({ workspace, user: viewer }).token}`;
  agentToken = issueAgentToken(workspace, "default").token;
  api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "admin-secret" });
}, 60_000);

afterAll(async () => {
  try { await api?.close(); } finally { rmSync(workspace, { recursive: true, force: true }); vi.unstubAllEnvs(); }
});

beforeEach(() => { spawns.length = 0; });

const admin = { "x-amc-admin-token": "admin-secret" };
const as = (who: "operator" | "owner" | "admin"): Record<string, string> =>
  who === "admin" ? admin : { cookie: who === "operator" ? operatorCookie : ownerCookie };
const post = (path: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${api.url}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

describe("S1: an OPERATOR cannot run owner commands through the bridge", () => {
  it.each(REFUSED_SAMPLES)("refuses %s on /cli/exec and /cli/batch with 403, spawning nothing", async (command) => {
    const exec = await post("/cli/exec", { command }, as("operator"));
    expect(exec.status).toBe(403);
    expect((await exec.json()).error).toContain("restricted to read-only commands");
    const batch = await post("/cli/batch", { commands: [{ command: "help" }, { command }] }, as("operator"));
    expect(batch.status).toBe(403);
    expect((await batch.json()).error).toContain("commands[1]: restricted to read-only commands");
    expect(spawns).toEqual([]);
  });

  it.each(REFUSED_SAMPLES)("does not refuse %s by the role rule for an OWNER session or the admin token", async (command) => {
    for (const who of ["owner", "admin"] as const) {
      const response = await post("/cli/validate", { command }, as(who));
      expect(response.status).toBe(200);
      expect(await response.json(), who).toEqual({ valid: true, error: null, status: 200 });
    }
    expect(spawns).toEqual([]);
  });

  it("runs an allow-listed command for an OPERATOR and answers /cli/validate as /cli/exec would", async () => {
    const ran = await post("/cli/exec", { command: "commands", format: "json", args: { "include-internal": "" } }, as("operator"));
    expect(ran.status).toBe(200);
    expect(spawns.map(s => s.argv)).toEqual([["commands", "--json", "--include-internal"]]);
    const verdict = await post("/cli/validate", { command: "user list" }, as("operator"));
    expect(await verdict.json()).toMatchObject({ valid: false, status: 403, error: expect.stringContaining("restricted to read-only commands") });
  });

  it("lists only the allow list for an OPERATOR, spawning nothing", async () => {
    const response = await fetch(`${api.url}/cli/commands`, { headers: as("operator") });
    expect(await response.json()).toEqual({ commands: RESTRICTED_CLI_COMMANDS.map(row => row.path) });
    expect(spawns).toEqual([]);
  });
});

describe("S1: the restricted validator over the whole live command tree", () => {
  it("refuses every path and alias that is not on the allow list, with and without an amc prefix", () => {
    const allowed = new Set(RESTRICTED_CLI_COMMANDS.map(row => row.path));
    const spellings = liveInventory().flatMap(entry => [entry.path, ...entry.aliases]);
    const opened = spellings.filter(path => !allowed.has(path))
      .filter(path => validateCliExec({ command: path }, "restricted") === null || validateCliExec({ command: `amc ${path}` }, "restricted") === null);
    expect(opened).toEqual([]);
    for (const family of FAMILIES) expect(spellings.filter(path => path.startsWith(`${family} `)).length, family).toBeGreaterThan(0);
    expect(spellings.filter(path => /sign/.test(path)).length).toBeGreaterThan(0);
  });

  it("allow-lists only real commands and real options, and none from a forbidden family or a signing command", () => {
    for (const row of RESTRICTED_CLI_COMMANDS) {
      const entry = liveInventory().find(command => command.path === row.path);
      expect(entry, row.path).toBeDefined();
      const flags = entry!.options.map(flag => flag.split(/[ ,]/)[0]);
      for (const option of row.options) expect(flags, `${row.path} ${option}`).toContain(option);
      expect(row.path).not.toMatch(/^(user|lease|host|vault|mode|agent-loop)( |$)|sign/);
      expect(validateCliExec({ command: row.path }, "restricted")).toBeNull();
    }
  });

  it("refuses a forbidden family or a signing command even when it is put on the allow list", () => {
    const list = RESTRICTED_CLI_COMMANDS as { path: string; options: readonly string[] }[];
    const added = ["vault status", "user list", "tools sign"].map(path => ({ path, options: [] }));
    list.push(...added);
    try {
      for (const { path } of added) expect(validateCliExec({ command: path }, "restricted"), path).toContain("is not on the allow list");
    } finally {
      list.splice(list.length - added.length, added.length);
    }
  });
});

describe("S1: a restricted caller cannot reach a refused command by another spelling", () => {
  it.each([
    "user  list", " user list", "user list ", "user\tlist", '"user" list', "'vault' status", "--json user list", "--agent x help",
    "help user", "help --all", "help --all user", "commands --out x", "amc user list", "amc  help", "amc amc help",
    "HELP", "Help", "USER LIST", "help;user", "help\nuser",
  ])("refuses the command %j", (command) => {
    expect(validateCliExec({ command }, "restricted")).toContain("restricted to read-only commands");
  });

  it("refuses the name of the program alone", () => {
    expect(validateCliExec({ command: "amc" }, "restricted")).toBe("the request names no command");
  });

  it("refuses options, values and formats the entry does not list", () => {
    const refused = [
      { command: "commands", args: { out: "x" } }, { command: "commands", args: { "--out": "x" } },
      { command: "commands", args: { json: "user" } }, { command: "help", args: { agent: "default" } },
      { command: "help", format: "json" }, { command: "help", args: { all: "--json" } },
    ];
    for (const req of refused) expect(validateCliExec(req, "restricted"), JSON.stringify(req)).not.toBeNull();
    expect(cliExecRefusal({ command: "vault status", args: { x: "-y" } }, "restricted")).toMatchObject({ status: 403 });
    expect(validateCliExec({ command: "amc help", args: { all: "true" } }, "restricted")).toBeNull();
    expect(validateCliExec({ command: "commands", format: "json", args: { "--include-internal": "" }, confirm: true }, "restricted")).toBeNull();
  });

  it("refuses a batch element by any of those spellings before anything runs", async () => {
    const response = await post("/cli/batch", { commands: [{ command: "help" }, { command: "commands" }, { command: '"vault" status' }] }, as("operator"));
    expect(response.status).toBe(403);
    expect(spawns).toEqual([]);
  });
});

describe("S4: a bridged child holds no secret", () => {
  const parent: NodeJS.ProcessEnv = {
    PATH: "/usr/bin", HOME: "/home/fixture", AMC_HOME: "/home/fixture/.amc", AMC_AGENT_ID: "default",
    AMC_VAULT_PASSPHRASE: "x", AMC_VAULT_PASSPHRASE_FILE: "/run/secrets/pass", AMC_CREDENTIALS_FILE: "/home/fixture/creds",
    AMC_POSTGRES_URL_FILE: "/run/secrets/pg", AMC_PRIVACY_HASH_SALT: "salt", AMC_STUDIO_ADMIN_TOKEN: "t",
    AMC_PKCS11_PIN: "1234", AMC_PKCS11_PIN_FILE: "/run/secrets/pin",
    GITHUB_TOKEN: "g", AWS_SECRET_ACCESS_KEY: "a",
    ...Object.fromEntries(PROVIDER_KEY_ENV_NAMES.map(name => [name, "k"])),
  };
  const leaked = (env: NodeJS.ProcessEnv) => [...PROVIDER_KEY_ENV_NAMES, "AMC_VAULT_PASSPHRASE", "AMC_VAULT_PASSPHRASE_FILE",
    "AMC_CREDENTIALS_FILE", "AMC_STUDIO_ADMIN_TOKEN", "AMC_PKCS11_PIN", "AMC_PKCS11_PIN_FILE", "GITHUB_TOKEN",
    "AWS_SECRET_ACCESS_KEY"].filter(name => name in env);

  it("bridgedCliChildEnv keeps the base, the evidence store and the salt, and nothing secret", () => {
    const env = bridgedCliChildEnv(parent);
    expect(leaked(env)).toEqual([]);
    expect(env).toMatchObject({ PATH: "/usr/bin", HOME: "/home/fixture", AMC_HOME: "/home/fixture/.amc", AMC_AGENT_ID: "default",
      AMC_POSTGRES_URL_FILE: "/run/secrets/pg", AMC_PRIVACY_HASH_SALT: "salt" });
  });

  it("the child spawned for a restricted and for a full-bridge caller gets that environment", async () => {
    expect((await post("/cli/exec", { command: "help" }, as("operator"))).status).toBe(200);
    expect((await post("/cli/exec", { command: "status" }, as("owner"))).status).toBe(200);
    expect((await post("/cli/batch", { commands: [{ command: "status" }] }, as("admin"))).status).toBe(200);
    expect(spawns).toHaveLength(3);
    for (const { env } of spawns) {
      expect(leaked(env)).toEqual([]);
      expect(env).toMatchObject({ AMC_NON_INTERACTIVE: "1", NO_COLOR: "1", FORCE_COLOR: "0" });
    }
  });
});

describe("S5: every guarded phrase names a real command", () => {
  it.each([["confirm", () => DANGEROUS_COMMANDS], ["interactive", () => INTERACTIVE_COMMANDS]] as const)("the %s list", (_name, phrases) => {
    const paths = new Set(liveInventory().map(command => command.path));
    expect(phrases().filter(phrase => !paths.has(phrase))).toEqual([]);
  });

  it("guards every alias spelling of a guarded command", () => {
    const unguarded = [
      ...DANGEROUS_COMMANDS.flatMap(spellings).filter(s => validateCliExec({ command: `${s} x` }, "full") === null),
      ...INTERACTIVE_COMMANDS.flatMap(spellings).filter(s => !validateCliExec({ command: s }, "full")?.includes("interactive command")),
    ];
    expect(spellings("run-alias remove")).toEqual(expect.arrayContaining(["run-alias rm", "run-name remove", "run-name rm"]));
    expect(unguarded).toEqual([]);
  });

  it("asks for confirm on every command in the tree that removes, revokes, restores, rotates, disables, rolls back or cancels", () => {
    // The last word is a destructive verb, or holds remove or reset as a hyphen-separated part (`fleet trust-remove-edge`).
    const destructive = /^(remove|uninstall|revoke|delete|purge|erase|forget|restore|rotate|rotate-keys|disable|rollback|cancel|reset|unset|expire|retire|untrust|rewind)$/;
    const missing = liveInventory().map(command => command.path).filter(path => {
      const last = path.split(" ").at(-1)!;
      return (destructive.test(last) || last.split("-").some(part => part === "remove" || part === "reset")) && !DANGEROUS_COMMANDS.includes(path);
    });
    expect(missing).toEqual([]);
  });
});

describe("S16: the server caps timeout and batch length", () => {
  it.each([
    ["/cli/exec", { command: "status", timeout: CLI_BRIDGE_MAX_TIMEOUT_MS + 1 }, "timeout must be"],
    ["/cli/exec", { command: "status", timeout: 0 }, "timeout must be"],
    ["/cli/exec", { command: "status", timeout: "1000" }, "timeout must be"],
    ["/cli/exec", { command: "status", timeout: null }, "timeout must be"],
    ["/cli/batch", { commands: Array.from({ length: CLI_BRIDGE_MAX_BATCH + 1 }, () => ({ command: "status" })) }, "at most"],
    ["/cli/batch", { commands: "status" }, "commands must be an array"],
    ["/cli/batch", { commands: [{ command: "status" }, { command: "status" }, { command: "status", timeout: -5 }] }, "commands[2]: timeout"],
    ["/cli/exec", [], "JSON object"],
    ["/cli/exec", '"status"', "JSON object"],
    ["/cli/batch", "7", "JSON object"],
    ["/cli/exec", { command: "status", args: { agent: "-x" } }, "must not start with"],
  ] as const)("%s refuses %j with 400 for the admin token, running nothing", async (path, body, message) => {
    const response = await post(path, body, as("admin"));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain(message);
    expect(spawns).toEqual([]);
  });

  it("accepts the cap itself", async () => {
    const response = await post("/cli/exec", { command: "status", timeout: CLI_BRIDGE_MAX_TIMEOUT_MS }, as("admin"));
    expect(response.status).toBe(200);
    expect(spawns).toHaveLength(1);
  });
});

describe("D7: the console's full score has its own typed route", () => {
  it("refuses an agent token and an unauthenticated caller", async () => {
    expect((await post("/agents/default/full-score", {}, { "x-amc-agent-token": agentToken })).status).toBe(403);
    expect((await post("/agents/default/full-score", {}, {})).status).toBe(401);
    expect(spawns).toEqual([]);
  });

  it("refuses a VIEWER or AUDITOR session on the score route and on the bridge", async () => {
    const viewer = { cookie: viewerCookie };
    expect((await post("/agents/default/full-score", {}, viewer)).status).toBe(403);
    expect((await post("/cli/exec", { command: "help" }, viewer)).status).toBe(403);
    expect(spawns).toEqual([]);
  });

  it.each(["Default", "-default", "a%20b", "%20", "%E0%A4%A"])("refuses the agent id %j with 400", async (id) => {
    const response = await post(`/agents/${id}/full-score`, {}, as("operator"));
    expect(response.status).toBe(400);
    expect(spawns).toEqual([]);
  });

  it("runs the fixed score for the named agent for an OPERATOR, with Studio's own environment", async () => {
    const response = await post("/agents/default/full-score", { command: "vault status", args: { x: "y" } }, as("operator"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, stdout: '{"ok":true}', stderr: "" });
    expect(spawns.map(s => s.argv)).toEqual([["--json", "--agent", "default"]]);
    expect(spawns[0]!.env.AMC_VAULT_PASSPHRASE, "the score is signed with the workspace vault").toBe("cli-bridge-least-privilege-fixture");
  });
});
