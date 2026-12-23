import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
}, 60_000);
