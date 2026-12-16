/** The user's own installed CLI handles its own sign-in. Nothing in AMC
 * imports an account file, token, provider URL or model catalog from it. */
import { execFile } from "node:child_process";
import { lstatSync, mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { checkEgress } from "../../residency/checkEgress.js";
import type { LlmRouteConfig } from "../adapter/adapterRegistry.js";
import type { HttpTransport } from "../adapter/transport.js";
import { CODEX_MODEL, CODEX_ORIGIN, CODEX_REQUEST, codexBoardExchange, codexTrialAdapter, validCodexInput } from "./codexTrialAdapter.js";
import { bundledMacResources } from "./desktopRuntime.js";

const installed = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
const exec = promisify(execFile);
const checkTimeoutMs = 12_000;
const answerTimeoutMs = 60_000;

// Unlike an HTTP server the CLI supplies no headers until the complete answer
// and exit status are known. Allow both local checks and a single bounded turn.
export const CODEX_REQUEST_TIMEOUT_MS = 2 * checkTimeoutMs + answerTimeoutMs + 6_000;

export function codexTrialRoute(): LlmRouteConfig {
  return { providerId: "codex", adapter: codexTrialAdapter, baseUrl: CODEX_ORIGIN,
    credentialRef: null, models: [CODEX_MODEL], retry: { mode: "normal", maxRetries: 0 },
    connectTimeoutMs: CODEX_REQUEST_TIMEOUT_MS };
}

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
  const opts = { cwd: "/", env: environment(), timeout: checkTimeoutMs, killSignal: "SIGKILL" as const, maxBuffer: 8192, signal };
  const signIn = "Open Codex and sign in with ChatGPT. Return to AMC and review again.";
  const uncertain = "AMC couldn’t confirm your ChatGPT plan. Check your sign-in in Codex and review again.";
  let signatureChecked = false;
  try {
    await exec("/usr/bin/codesign", ["--verify", "--strict",
      '--test-requirement==anchor apple generic and identifier "codex" and certificate leaf[subject.OU] = "2DC432GLL2"', installed], opts);
    signatureChecked = true;
    const { stdout, stderr } = await exec(installed, ["login", "status"], opts);
    const status = (stdout + "\n" + stderr).trim();
    if (status === "Logged in using ChatGPT") return null;
    return status === "Not logged in" || /^Logged in using an API key\b/.test(status) ? signIn : uncertain;
  } catch (error) {
    signal?.throwIfAborted();
    const failure = error as { killed?: boolean, code?: number, stdout?: string, stderr?: string };
    if (failure?.killed) return "It took too long to check Codex. Wait a moment and review again.";
    if (!signatureChecked) return "AMC couldn’t verify the installed Codex app. Update the app or choose another connection.";
    if (failure?.code === 1 && ((failure.stdout ?? "") + "\n" + (failure.stderr ?? "")).trim() === "Not logged in") return signIn;
    return uncertain;
  }
}

const options = [
  "exec", "--json", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--ignore-user-config",
  ...["apps", "plugins", "remote_plugin", "hooks", "memories", "shell_snapshot", "shell_tool", "unified_exec", "multi_agent"]
    .flatMap(name => ["--disable", name]),
  "--enable", "skip_host_skill_discovery", "-c", "suppress_unstable_features_warning=true",
  "-c", 'web_search="disabled"', "-c", "project_doc_max_bytes=0", "-"
];

// Only callers with a reviewed board get the two-turn gate. All other drafts remain one submission.
export function codexStation(workspace: string, system: string, prompts: readonly string[], assertCurrent: () => void) {
  return codexBoardExchange(system, prompts, execute(workspace, assertCurrent));
}

export function codexTrialTransport(workspace: string): HttpTransport {
  let used = false;
  const send = execute(workspace);
  return async input => {
    if (used || !validCodexInput(input.body)) throw new Error("Codex needs a new reviewed example.");
    used = true;
    return send(input);
  };
}

function execute(workspace: string, assertCurrent?: () => void): HttpTransport {
  return async ({ signal, body, headers, method, url }) => {
    if (signal?.aborted || url !== CODEX_REQUEST || method !== "POST" || headers.authorization)
      throw new Error("Codex needs a new reviewed request.");
    const issue = await codexConnectionIssue(signal);
    if (issue) throw new Error(issue);
    assertCurrent?.();
    // Recheck the stop control and handling policy after the local sign-in check.
    checkEgress({ workspace, channel: "provider", url, providerId: "codex" });
    signal?.throwIfAborted();
    const cwd = mkdtempSync(join(tmpdir(), "amc-codex-"));
    try {
      const child = exec(installed, options, { cwd, env: environment(), maxBuffer: 256 * 1024, encoding: "buffer",
        timeout: answerTimeoutMs, killSignal: "SIGKILL", signal });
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
