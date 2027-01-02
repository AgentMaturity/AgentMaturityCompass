import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, test, vi } from "vitest";
import { registerApiCommands } from "../src/api/apiCli.js";
import { createApiKeyForCli, listApiKeysForCli, revokeApiKeyForCli } from "../src/auth/apiKeyCli.js";
import { buildCommandInventory, flattenCommandPaths, suggestCommandPaths } from "../src/cliUx.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { initWorkspace } from "../src/workspace.js";

const ADMIN = "credential-help-test-admin-token";
const roots: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-api-credential-help-"));
  roots.push(dir);
  return dir;
}

function apiProgram(): Command {
  const program = new Command("amc");
  program.exitOverride();
  registerApiCommands(program);
  return program;
}

/** Runs `amc <args>` in process and returns what it printed, without colour codes. */
async function run(args: string[], cwd?: string): Promise<string> {
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => { lines.push(parts.join(" ")); });
  if (cwd) vi.spyOn(process, "cwd").mockReturnValue(cwd);
  try {
    await apiProgram().parseAsync(["node", "amc", ...args]);
  } finally {
    vi.restoreAllMocks();
  }
  // eslint-disable-next-line no-control-regex
  return lines.join("\n").replace(/\u001b\[[0-9;]*m/g, "");
}

/** Every `amc <words>` the text prints as a command, without the leading `amc`. */
function printedCommands(text: string): string[] {
  return [...new Set([...text.matchAll(/(?<![\w./-])amc ([a-z]+(?: [a-z]+)*)/g)].map((match) => match[1]!))].sort();
}

function apiPaths(): string[] {
  return buildCommandInventory(apiProgram()).map((entry) => entry.path);
}

async function withStudio<T>(use: (studio: { url: string; workspace: string }) => Promise<T>): Promise<T> {
  const workspace = tempDir();
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const server = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: ADMIN });
  try {
    return await use({ url: server.url, workspace });
  } finally {
    await server.close();
  }
}

describe("amc api names credentials that Studio accepts", () => {
  test("api routes names only credentials Studio accepts", async () => {
    const out = await run(["api", "routes"]);
    expect(out).not.toContain("user token");
    expect(out).not.toContain("Bearer");
    expect(out).toContain("x-amc-admin-token");
    expect(out).toContain("the cookie of the sign-in");
    expect(out).toContain(".amc/studio/admin.token");
    expect(out).toMatch(/accepts only a console session[\s\S]*some routes accept only a console session/);
    expect(printedCommands(out)).toEqual(["api docs"]);
    expect(apiPaths()).toContain("api docs");
  });

  test("api docs names only credentials Studio accepts and commands that exist", async () => {
    const out = await run(["api", "docs"]);
    expect(out).not.toContain("user token");
    expect(out).not.toContain("Bearer");
    expect(out).toContain("x-amc-admin-token");
    expect(out).toContain("the cookie of the sign-in");
    expect(out).toContain(".amc/studio/admin.token");
    expect(out).toMatch(/no scoped service credential/);
    // Studio does not re-check the mode of a token file it reuses, so the help instructs rather than asserts privacy.
    expect(out).not.toMatch(/Its file is private/);
    expect(out).toMatch(/Keep its file private to the account\s+that runs Studio \(Studio creates it with mode 600\)/);
    expect(out).toMatch(/accepts only a console session[\s\S]*some routes accept only a console session/);
    // The token must not reach curl's argument list, where other local accounts can read it.
    expect(out).not.toMatch(/curl[^\n]*\$\(/);
    expect(out).toMatch(/\| curl -H @- /);
    // `amc up` is registered outside the api group; `api routes` is checked against the registered tree.
    expect(printedCommands(out)).toEqual(["api routes", "up"]);
    expect(apiPaths()).toContain("api routes");
  });

  test("api status, routes, docs and start are listed", () => {
    expect(apiPaths()).toEqual(expect.arrayContaining(["api status", "api routes", "api docs", "api start"]));
    const help = apiProgram().commands.find((command) => command.name() === "api")!.helpInformation();
    for (const name of ["status", "routes", "docs", "start"]) expect(help).toMatch(new RegExp(`^\\s+${name}\\b`, "m"));
  });

  test("the admin token header gets 200 on the route the api docs example prints", async () => {
    const out = await run(["api", "docs"]);
    const example = /http:\/\/localhost:3212(\/api\/v1\/[\w/-]+)/.exec(out);
    expect(example).not.toBeNull();
    await withStudio(async ({ url }) => {
      const admitted = await fetch(`${url}${example![1]}`, { headers: { "x-amc-admin-token": ADMIN } });
      expect(admitted.status).toBe(200);
      const anonymous = await fetch(`${url}${example![1]}`);
      expect(anonymous.status).toBe(401);
    });
  });
});

const NOT_ACCEPTED = /Studio does not accept (API|these) keys/;

describe("the api key commands say that Studio accepts no such key", () => {
  function keyGroup(): Command {
    const api = apiProgram().commands.find((command) => command.name() === "api")!;
    return api.commands.find((command) => command.name() === "key")!;
  }

  test("the api key descriptions say Studio accepts no such key", () => {
    const group = keyGroup();
    expect(group.description()).toMatch(NOT_ACCEPTED);
    expect(group.commands.find((command) => command.name() === "create")!.description()).toMatch(NOT_ACCEPTED);
  });

  test("create says Studio accepts no such key before it shows the key", async () => {
    const out = await run(["api", "key", "create", "--label", "local service"], tempDir());
    const secret = /amc_key_\S+/.exec(out);
    expect(secret).not.toBeNull();
    const sentence = out.search(NOT_ACCEPTED);
    expect(sentence).toBeGreaterThanOrEqual(0);
    expect(sentence).toBeLessThan(secret!.index);
    // The existing note is still printed after the key.
    expect(out.indexOf("Note: Studio HTTP routes do not accept API keys yet")).toBeGreaterThan(secret!.index);
  });

  test("list says once under its heading that Studio accepts no such key", async () => {
    const dir = tempDir();
    createApiKeyForCli({ workspace: dir, scope: "read-only", label: "first" });
    createApiKeyForCli({ workspace: dir, scope: "write", label: "second" });
    const out = await run(["api", "key", "list"], dir);
    expect(out.match(new RegExp(NOT_ACCEPTED, "g"))).toHaveLength(1);
    expect(out.search(NOT_ACCEPTED)).toBeLessThan(out.indexOf("first"));
  });

  test("create --json output parses and keeps its fields", async () => {
    const out = await run(["api", "key", "create", "--json"], tempDir());
    const parsed = JSON.parse(out) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(["apiKey", "keyId", "note", "record", "storePath"]);
    expect(parsed.apiKey).toMatch(/^amc_key_/);
  });

  test("a store written by the helper is listed and revoked by the registered commands", async () => {
    const dir = tempDir();
    const created = createApiKeyForCli({ workspace: dir, scope: "write", label: "existing store" });
    const listed = await run(["api", "key", "list"], dir);
    expect(listed).toContain(created.keyId);
    expect(listed).toContain("existing store");
    expect(listed).not.toContain(created.apiKey);
    const revoked = await run(["api", "key", "revoke", created.keyId], dir);
    expect(revoked).toContain(`API key revoked: ${created.keyId}`);
    expect(listApiKeysForCli({ workspace: dir }).keys[0]!.status).toBe("revoked");
  });

  test("ordinary API help omits the unsupported local store and preserves explicit compatibility paths", () => {
    const api = apiProgram().commands.find(command => command.name() === "api")!;
    expect(api.helpInformation()).not.toMatch(/^\s+key\b/m);
    expect(apiPaths().filter(path => path.startsWith("api key"))).toEqual([]);
    const visible = flattenCommandPaths(apiProgram());
    expect(suggestCommandPaths("api ke", visible).filter(path => path.startsWith("api key"))).toEqual([]);
    const internal = buildCommandInventory(apiProgram(), { includeInternal: true });
    expect(internal.map(item => item.path).filter(path => path.startsWith("api key"))).toEqual(
      ["api key", "api key create", "api key list", "api key revoke"]
    );
  });

  test("a minted API key authenticates no Studio route", async () => {
    await withStudio(async ({ url, workspace }) => {
      const route = `${url}/api/v1/config/status`;
      const active = createApiKeyForCli({ workspace, scope: "admin", label: "active" });
      const revoked = createApiKeyForCli({ workspace, scope: "admin", label: "revoked" });
      revokeApiKeyForCli({ workspace, keyId: revoked.keyId });
      // The route is protected and reachable: the admin token gets 200 on it.
      expect((await fetch(route, { headers: { "x-amc-admin-token": ADMIN } })).status).toBe(200);
      for (const key of [active.apiKey, revoked.apiKey, "amc_key_unknown_made_up_value"]) {
        const carriers: Record<string, string>[] = [
          { "x-api-key": key },
          { "api-key": key },
          { authorization: `Bearer ${key}` },
          { "x-amc-api-key": key }
        ];
        for (const headers of carriers) {
          const response = await fetch(route, { headers });
          expect({ carrier: Object.keys(headers)[0], status: response.status }).toEqual({ carrier: Object.keys(headers)[0], status: 401 });
        }
      }
    });
  });
});
