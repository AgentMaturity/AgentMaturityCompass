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

/** A local check can time out even while the plan is signed in. No diagnostic text leaves the process. */
export async function codexConnectionIssue(signal?: AbortSignal): Promise<string | null> {
  if (!codexInstalled()) return "Open AMC Preview on the Mac with your Codex sign-in.";
  const opts = { cwd: "/", env: environment(), timeout: 12_000, killSignal: "SIGKILL" as const, maxBuffer: 8192, signal };
  let signatureChecked = false;
  try {
    await exec("/usr/bin/codesign", ["--verify", "--strict",
      '--test-requirement==anchor apple generic and identifier "codex" and certificate leaf[subject.OU] = "2DC432GLL2"', installed], opts);
    signatureChecked = true;
    const { stdout, stderr } = await exec(installed, ["login", "status"], opts);
    if ((stdout + stderr).trim() === "Logged in using ChatGPT") return null;
    return "Open Codex and sign in with ChatGPT. Return to AMC and review again.";
  } catch (error) {
    signal?.throwIfAborted();
    if ((error as { killed?: boolean })?.killed)
      return "It took too long to check Codex. Wait a moment and review again.";
    return signatureChecked
      ? "AMC couldn’t confirm your ChatGPT plan. Check your sign-in in Codex and review again."
      : "AMC couldn’t verify the installed Codex app. Update the app or choose another connection.";
  }
}

export async function codexReady(signal?: AbortSignal): Promise<boolean> {
  return await codexConnectionIssue(signal) === null;
}

const options = [
  "exec", "--json", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--ignore-user-config",
  ...["apps", "plugins", "remote_plugin", "hooks", "memories", "shell_snapshot", "shell_tool", "unified_exec", "multi_agent"]
    .flatMap(name => ["--disable", name]),
  "--enable", "skip_host_skill_discovery", "-c", "suppress_unstable_features_warning=true",
  "-c", 'web_search="disabled"', "-c", "project_doc_max_bytes=0", "-"
];

export function codexTrialTransport(workspace: string): HttpTransport {
  let used = false;
  return async ({ signal, body, headers, method, url }) => {
    if (used || signal?.aborted || url !== CODEX_REQUEST || method !== "POST" || headers.authorization || !validCodexInput(body))
      throw new Error("Codex needs a new reviewed example.");
    used = true;
    const issue = await codexConnectionIssue(signal);
    if (issue) throw new Error(issue);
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
