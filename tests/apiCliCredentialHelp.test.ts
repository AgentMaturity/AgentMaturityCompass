import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, test, vi } from "vitest";
import { registerApiCommands } from "../src/api/apiCli.js";
import { buildCommandInventory } from "../src/cliUx.js";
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
    expect(out).toContain("amc_session");
    expect(out).toContain(".amc/studio/admin.token");
    expect(printedCommands(out)).toEqual(["api docs"]);
    expect(apiPaths()).toContain("api docs");
  });

  test("api docs names only credentials Studio accepts and commands that exist", async () => {
    const out = await run(["api", "docs"]);
    expect(out).not.toContain("user token");
    expect(out).not.toContain("Bearer");
    expect(out).toContain("x-amc-admin-token");
    expect(out).toContain("amc_session");
    expect(out).toContain(".amc/studio/admin.token");
    expect(out).toMatch(/no scoped service credential/);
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
