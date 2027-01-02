/** The user's own installed CLI handles its own sign-in. Nothing in AMC
 * imports an account file, token, provider URL or model catalog from it. */
import { execFile } from "node:child_process";
import { lstatSync, mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, win32 } from "node:path";
import { promisify } from "node:util";
import { checkEgress } from "../../residency/checkEgress.js";
import type { LlmRouteConfig } from "../adapter/adapterRegistry.js";
import type { HttpTransport } from "../adapter/transport.js";
import { CODEX_MODEL, CODEX_ORIGIN, CODEX_REQUEST, codexBoardExchange, codexTrialAdapter, validCodexInput } from "./codexTrialAdapter.js";
import { bundledMacResources, bundledWindowsRuntime } from "./desktopRuntime.js";
import { WINDOWS_CODEX_VERSION, checkWindowsCodex, windowsCodexCandidate } from "./codexWindows.js";

export const installed = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
const exec = promisify(execFile);
export const codexRequirement = '--test-requirement==anchor apple generic and identifier "codex" and certificate leaf[subject.OU] = "2DC432GLL2"';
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
function installation() {
  try {
    const home = userInfo().homedir;
    if (process.env.HOME !== home) return null;
    if (bundledMacResources() && lstatSync(installed).isFile()) return {
      windows: false, home, executable: installed, env: { HOME: home, PATH: "/usr/bin:/bin", LC_ALL: "C" } as NodeJS.ProcessEnv
    };
    if (!bundledWindowsRuntime() || process.env.USERPROFILE !== home) return null;
    const root = process.env.SystemRoot;
    if (!root || !/^[a-z]:\\/i.test(root) || root.includes(";")) return null;
    const executable = windowsCodexCandidate(home);
    if (executable) return { windows: true, home, executable, env: {
      HOME: home, USERPROFILE: home, SystemRoot: root, WINDIR: root, PATH: win32.join(root, "System32"),
      LOCALAPPDATA: win32.join(home, "AppData", "Local"), TEMP: tmpdir(), TMP: tmpdir()
    } as NodeJS.ProcessEnv };
  } catch { /* A missing installation is not a provider connection. */ }
  return null;
}

export function codexInstalled(): boolean {
  return installation() !== null;
}

interface CheckedCodex {
  executable: string;
  env: NodeJS.ProcessEnv;
  assertCurrent?: () => void;
}

/** The checked command belongs to this review only. No diagnostic text leaves the process. */
async function checkAccount(signal?: AbortSignal): Promise<CheckedCodex | string> {
  const app = installation();
  if (!app) return "Open AMC Preview on the computer with your Codex sign-in.";
  const { executable, env } = app;
  const signIn = "Open Codex and sign in with ChatGPT. Return to AMC and review again.";
  const uncertain = "AMC couldn’t confirm your ChatGPT plan. Check your sign-in in Codex and review again.";
  const unavailable = app.windows
    ? "This Windows preview can verify only the complete OpenAI Codex " + WINDOWS_CODEX_VERSION + " installation. Use Continue with ChatGPT or choose another connection."
    : "AMC couldn’t verify the installed Codex app. Update the app or choose another connection.";
  let signatureChecked = false;
  let checkDir: string | undefined;
  try {
    signal?.throwIfAborted();
    if (app.windows) checkDir = mkdtempSync(join(tmpdir(), "amc-codex-check-"));
    const opts = { cwd: checkDir ?? "/", env, windowsHide: true, shell: false as const,
      timeout: checkTimeoutMs, killSignal: "SIGKILL" as const, maxBuffer: 8192, signal };
    let assertCurrent: (() => void) | undefined;
    if (app.windows) {
      const timeout = AbortSignal.timeout(checkTimeoutMs);
      const checked = await checkWindowsCodex(app.home, process.arch, signal ? AbortSignal.any([signal, timeout]) : timeout);
      if (checked.executable !== executable) return unavailable;
      assertCurrent = checked.assertCurrent;
      assertCurrent();
    } else {
      await exec("/usr/bin/codesign", ["--verify", "--strict",
        codexRequirement, executable], opts);
    }
    signatureChecked = true;
    const { stdout, stderr } = await exec(executable, ["login", "status"], opts);
    const status = (stdout + "\n" + stderr).trim();
    if (status === "Logged in using ChatGPT") return { executable, env, ...(assertCurrent ? { assertCurrent } : {}) };
    return status === "Not logged in" || /^Logged in using an API key\b/.test(status) ? signIn : uncertain;
  } catch (error) {
    signal?.throwIfAborted();
    const failure = error as { killed?: boolean, code?: number, stdout?: string, stderr?: string };
    if (failure?.killed || (error instanceof Error && error.name === "TimeoutError")) return "It took too long to check Codex. Wait a moment and review again.";
    if (!signatureChecked) return unavailable;
    if (failure?.code === 1 && ((failure.stdout ?? "") + "\n" + (failure.stderr ?? "")).trim() === "Not logged in") return signIn;
    return uncertain;
  } finally {
    if (checkDir) try { rmdirSync(checkDir); } catch { /* Only remove an empty working directory. */ }
  }
}

export async function codexConnectionIssue(signal?: AbortSignal): Promise<string | null> {
  const result = await checkAccount(signal);
  return typeof result === "string" ? result : null;
}

/** Use the same destination check before review and immediately before each signed-in request. */
export function codexRouteIssue(workspace: string): string | null {
  try {
    checkEgress({ workspace, channel: "provider", url: CODEX_REQUEST, providerId: "codex" });
    return null;
  } catch {
    return "This workspace does not allow Codex to handle the connection. Check workspace controls or choose another available connection.";
  }
}

export const codexReadOnlyArgs: readonly string[] = Object.freeze([
  "exec", "--json", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--ignore-user-config",
  ...["apps", "plugins", "remote_plugin", "hooks", "memories", "shell_snapshot", "shell_tool", "unified_exec", "multi_agent"]
    .flatMap(name => ["--disable", name]),
  "--enable", "skip_host_skill_discovery", "-c", "suppress_unstable_features_warning=true",
  "-c", 'web_search="disabled"', "-c", "project_doc_max_bytes=0", "-"
]);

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
    const client = await checkAccount(signal);
    if (typeof client === "string") throw new Error(client);
    assertCurrent?.();
    // Recheck the stop control and handling policy after the local sign-in check.
    const blocked = codexRouteIssue(workspace);
    if (blocked) throw new Error(blocked);
    signal?.throwIfAborted();
    const cwd = mkdtempSync(join(tmpdir(), "amc-codex-"));
    try {
      client.assertCurrent?.();
      const child = exec(client.executable, codexReadOnlyArgs, { cwd, env: client.env, windowsHide: true, shell: false,
        maxBuffer: 256 * 1024, encoding: "buffer", timeout: answerTimeoutMs, killSignal: "SIGKILL", signal });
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
