import { execFileSync, spawn } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect } from "vitest";
import { readStudioState } from "../../src/studio/studioState.js";
import { freePort } from "../helpers/nativeContainment.js";

/** Only the isolated, synthetic workspace that the calling journey initialized. */
export async function startRecoveryFromCli(workspace: string, mode: "up" | "start") {
  const port = await freePort();
  const env = { ...process.env, AMC_STUDIO_PORT: String(port), AMC_BIND: "127.0.0.1", NO_COLOR: "1" };
  const entry = resolve("dist/amc.js");
  const child = spawn(process.execPath, [entry, ...(mode === "up" ? ["up", "--no-open", "--no-remember"] :
    ["studio", "start", "--bind", "127.0.0.1", "--port", String(port)])], { cwd: workspace, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", bytes => { output += String(bytes); });
  child.stderr.on("data", bytes => { output += String(bytes); });
  const exited = new Promise<void>(resolveExit => { child.once("exit", () => resolveExit()); });
  let daemon: number | undefined;
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    if (daemon && daemon !== child.pid && readStudioState(workspace)?.pid === daemon) {
      try { process.kill(daemon, "SIGTERM"); } catch { /* already stopped */ }
    }
    await exited;
    await expect.poll(() => readStudioState(workspace), { timeout: 15_000 }).toBeNull();
  };
  try {
    const deadline = Date.now() + 80_000;
    while (Date.now() < deadline) {
      const state = readStudioState(workspace);
      if (state && state.apiPort === port) {
        daemon = state.pid;
        if (mode === "up") await exited;
        if (!output.includes("/console/a4") && mode === "start") await delay(500);
        expect(state).toMatchObject({ host: "127.0.0.1", gatewayPort: 0, proxyPort: 0, dashboardPort: 0, metricsPort: 0 });
        expect(output.includes("/console/a4")).toBe(true);
        expect(output.includes("Gateway: http")).toBe(false);
        const status = execFileSync(process.execPath, [entry, "status"], { cwd: workspace, env, encoding: "utf8", timeout: 25_000 });
        expect(status).toContain("Normal configuration checks have not run");
        expect(status).toContain(`:${port}/console/a4`);
        expect(status).not.toMatch(/:0[\/\s]|in order when AMC started|Ready for work: yes/);
        return { url: `http://127.0.0.1:${port}`, close };
      }
      if (child.exitCode !== null || child.signalCode !== null) break;
      await delay(125);
    }
    const why = output.match(/(?:active_policy_unverifiable|registry_missing|EgressBlocked|[A-Z_]{8,})/g)?.slice(-4);
    throw new Error(`AMC ${mode} did not start the isolated review listener. Exit ${child.exitCode}, ${why?.join(" ")}`);
  } catch (error) {
    await close();
    throw error;
  }
}
