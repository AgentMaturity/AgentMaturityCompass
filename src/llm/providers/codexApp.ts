/** The user's own installed CLI handles its own sign-in. Nothing in AMC
 * imports an account file, token, provider URL or model catalog from it. */
import { execFile } from "node:child_process";
import { lstatSync, mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { checkEgress } from "../../residency/checkEgress.js";
import type { HttpTransport } from "../adapter/transport.js";
import { CODEX_REQUEST, validCodexInput } from "./codexTrialAdapter.js";
import { bundledMacResources } from "./desktopRuntime.js";

const installed = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
const exec = promisify(execFile);

// Passive discovery only. No login, contact with a provider, or process on launch.
export function codexInstalled(): boolean {
  try {
    return !!bundledMacResources() && process.env.HOME === userInfo().homedir && lstatSync(installed).isFile();
  } catch { return false; }
}

function environment() {
  return { HOME: userInfo().homedir, PATH: "/usr/bin:/bin", LC_ALL: "C" };
}

export async function codexReady(signal?: AbortSignal): Promise<boolean> {
  if (!codexInstalled()) return false;
  const opts = { cwd: "/", env: environment(), timeout: 8_000, maxBuffer: 8192, signal };
  try {
    await exec("/usr/bin/codesign", ["--verify", "--strict",
      '--test-requirement==anchor apple generic and identifier "codex" and certificate leaf[subject.OU] = "2DC432GLL2"', installed], opts);
    const { stdout, stderr } = await exec(installed, ["login", "status"], opts);
    return (stdout + stderr).trim() === "Logged in using ChatGPT";
  } catch { return false; }
}

const options = [
  "exec", "--json", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--ignore-user-config",
  ...["apps", "plugins", "remote_plugin", "hooks", "memories", "shell_snapshot", "shell_tool", "unified_exec", "multi_agent"]
    .flatMap(name => ["--disable", name]),
  "--enable", "skip_host_skill_discovery", "-c", "hide_under_development_feature_warnings=true",
  "-c", 'web_search="disabled"', "-c", "project_doc_max_bytes=0", "-"
];

export function codexTrialTransport(workspace: string): HttpTransport {
  let used = false;
  return async ({ signal, body, headers, method, url }) => {
    if (used || signal?.aborted || url !== CODEX_REQUEST || method !== "POST" || headers.authorization || !validCodexInput(body))
      throw new Error("Codex needs a new reviewed example.");
    used = true;
    if (!await codexReady(signal)) throw new Error("Check your ChatGPT sign-in in Codex.");
    // Recheck the stop control and handling policy after the local sign-in check.
    checkEgress({ workspace, channel: "provider", url, providerId: "codex" });
    signal?.throwIfAborted();
    const cwd = mkdtempSync(join(tmpdir(), "amc-codex-"));
    try {
      const child = exec(installed, options, { cwd, env: environment(), maxBuffer: 256 * 1024, encoding: "buffer",
        timeout: 60_000, killSignal: "SIGKILL", signal });
      // No task text on the command line or in a project directory.
      child.child.stdin?.on("error", () => child.child.kill("SIGKILL")).end(body);
      const { stdout } = await child;
      signal?.throwIfAborted();
      return { status: 200, headers: { "content-type": "application/x-ndjson" },
        body: (async function* () { yield stdout; })() };
    } catch {
      // Never forward diagnostic text, user names or output from a failed CLI.
      throw new Error("Codex could not finish. Check your sign-in and plan usage. Review before sending again.");
    } finally {
      try { rmdirSync(cwd); } catch { /* Do not recursively remove anything created by another program. */ }
    }
  };
}
