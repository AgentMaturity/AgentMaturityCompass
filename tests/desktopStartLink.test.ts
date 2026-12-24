import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { ensureAdminToken, writeStudioState } from "../src/studio/studioState.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

test.skipIf(process.platform !== "darwin")("the packaged helper opens only a limited chat on the verified listener", async () => {
  const root = mkdtempSync(join(tmpdir(), "desktop-link-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  mkdirSync(join(root, "node_modules"));
  symlinkSync(process.cwd(), join(root, "node_modules", "agent-maturity-compass"));
  const helper = resolve("scripts/desktop/startLink.mjs");
  for (const key of [...AGENT_ENV_MARKERS, "CI", "GITHUB_ACTIONS"]) vi.stubEnv(key, undefined);
  vi.stubEnv("HOME", root);
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(root, "credentials"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  const run = async (action: string, port = 0) => {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, ["--no-warnings", helper, action, root, String(port)], {
      cwd: workspace, timeout: 20_000
    });
    expect(stderr.includes("#start=")).toBe(false);
    return stdout;
  };
  try {
    initWorkspace({workspacePath:workspace, trustBoundaryMode:"isolated"});
    pinWorkspaceMonitor(workspace);
    await run("first");
    expect(await run("state")).toBe("first");
    await expect(run("first")).rejects.toThrow();
    const { startStudioApiServer } = await import(pathToFileURL(resolve("dist/studio/studioServer.js")).href) as typeof import("../src/studio/studioServer.js");
    const token = ensureAdminToken(workspace);
    const server = await startStudioApiServer({workspace, token, host:"127.0.0.1", port:0});
    try {
      writeStudioState(workspace, {pid:process.pid, host:"127.0.0.1", apiPort:server.port, startedTs:Date.now(),
        gatewayPort:0, proxyPort:0, dashboardPort:0, currentAgent:"default", vaultUnlocked:true, untrustedConfig:false, logFile:""});
      await expect(run("chat", 0)).rejects.toMatchObject({
        stdout: "", stderr: "AMC could not open this workspace. Quit AMC and open it again on this Mac.\n"
      });
      expect(await run("verify", server.port)).toBe("");
      const code = await run("chat", server.port);
      expect(/^[\w-]{32}$/.test(code)).toBe(true);
      const use = () => fetch(server.url + "/auth/start", {method:"POST", redirect:"error",
        headers:{origin:server.url, "content-type":"application/json"}, body:JSON.stringify({code})});
      const session = await use();
      expect(session.status).toBe(200);
      expect((await use()).status).toBe(403);
      const cookie = session.headers.get("set-cookie")!.split(";")[0]!;
      const me = await fetch(server.url + "/auth/me", {headers:{cookie}});
      expect(await me.json()).toMatchObject({thisComputer:true, roles:["OPERATOR"]});
    } finally { await server.close(); }
  } finally { vi.unstubAllEnvs(); }
}, 120_000);

test.skipIf(process.platform === "win32")("Windows and Linux: the helper hands the chat to the browser once and keeps its link out of the output", async () => {
  const root = mkdtempSync(join(tmpdir(), "desktop-open-"));
  const workspace = join(root, "workspace"), stubs = join(root, "stubs"), opened = join(root, "opened");
  for (const dir of [workspace, stubs, join(root, "node_modules")]) mkdirSync(dir);
  symlinkSync(process.cwd(), join(root, "node_modules", "agent-maturity-compass"));
  // Stand-ins for the programs that open a browser. The Mac one reads its address from standard input.
  writeFileSync(join(stubs, "osascript"), `#!/bin/sh\n[ ! -e "${root}/no-browser" ] || exit 1\ncat >>"${opened}"\n`, { mode: 0o755 });
  writeFileSync(join(stubs, "xdg-open"), `#!/bin/sh\n[ ! -e "${root}/no-browser" ] || exit 1\necho "$1" >>"${opened}"\n`, { mode: 0o755 });
  for (const key of [...AGENT_ENV_MARKERS, "CI", "GITHUB_ACTIONS", "SSH_CONNECTION", "SSH_TTY", "SSH_CLIENT"]) vi.stubEnv(key, undefined);
  vi.stubEnv("HOME", root);
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(root, "credentials"));
  vi.stubEnv("AMC_VAULT_REMEMBER_FILE", join(root, "remembered.json"));
  vi.stubEnv("PATH", stubs + delimiter + process.env.PATH);
  const passphrase = randomUUID();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", passphrase);
  const open = (port: number, env: NodeJS.ProcessEnv = {}) => new Promise<{ code: unknown; stdout: string; stderr: string }>((done) => {
    execFile(process.execPath, ["--no-warnings", resolve("scripts/desktop/startLink.mjs"), "open", root, String(port)],
      { cwd: workspace, timeout: 20_000, env: { ...process.env, ...env } },
      (error, stdout, stderr) => done({ code: error ? error.code : 0, stdout, stderr }));
  });
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    pinWorkspaceMonitor(workspace);
    const { startStudioApiServer } = await import(pathToFileURL(resolve("dist/studio/studioServer.js")).href) as typeof import("../src/studio/studioServer.js");
    const server = await startStudioApiServer({ workspace, token: ensureAdminToken(workspace), host: "127.0.0.1", port: 0 });
    const users = join(workspace, ".amc", "users.yaml");
    try {
      writeStudioState(workspace, { pid: process.pid, host: "127.0.0.1", apiPort: server.port, startedTs: Date.now(),
        gatewayPort: 0, proxyPort: 0, dashboardPort: 0, currentAgent: "default", vaultUnlocked: true, untrustedConfig: false, logFile: "" });
      // No passphrase here: it says what to do and makes nobody.
      expect(await open(server.port, { AMC_VAULT_PASSPHRASE: undefined })).toEqual({ code: 1, stdout: "",
        stderr: "AMC cannot open the keys of this workspace here. Start AMC in your own terminal.\n" });
      // Another program at that address, and a workspace that needs a named owner.
      expect((await open(server.port + 1)).code).toBe(1);
      expect(await open(server.port, { AMC_TRUSTED_PROXY_HOPS: "1", AMC_TRUSTED_PROXY_CIDRS: "127.0.0.1/32" })).toMatchObject({ code: 4, stdout: "" });
      expect(existsSync(users)).toBe(false);
      expect(existsSync(opened)).toBe(false);

      expect(await open(server.port)).toEqual({ code: 0, stdout: "AMC opens in your browser now.\n", stderr: "" });
      const code = /\/console\/chat#start=([\w-]{32})/.exec(readFileSync(opened, "utf8"))![1]!;
      const use = () => fetch(server.url + "/auth/start", { method: "POST", redirect: "error",
        headers: { origin: server.url, "content-type": "application/json" }, body: JSON.stringify({ code }) });
      const session = await use();
      expect(session.status).toBe(200);
      expect((await use()).status).toBe(403);
      const me = await fetch(server.url + "/auth/me", { headers: { cookie: session.headers.get("set-cookie")!.split(";")[0]! } });
      expect(await me.json()).toMatchObject({ thisComputer: true, roles: ["OPERATOR"] });

      // No browser and no terminal: the link goes nowhere.
      rmSync(opened);
      writeFileSync(join(root, "no-browser"), "");
      const closed = await open(server.port);
      expect(closed).toEqual({ code: 0, stdout: "No browser opened. Start AMC in your own terminal to see the address.\n", stderr: "" });
    } finally { await server.close(); }
  } finally { vi.unstubAllEnvs(); }
}, 120_000);
