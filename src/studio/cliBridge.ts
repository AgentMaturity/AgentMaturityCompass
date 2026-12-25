/**
 * CLI-to-Studio Bridge
 *
 * Runs `amc <argv>` from a Studio request as a child process.
 *
 * Endpoints (routes in studioServer.ts, banner "CLI BRIDGE"):
 * - POST /cli/exec      — run one command, get structured output
 * - POST /cli/batch     — run several commands in sequence
 * - GET  /cli/commands  — list the commands this caller may run
 * - POST /cli/validate  — answer what /cli/exec would answer, without running
 *
 * Security:
 * - Only CLI_BRIDGE_ROLES pass the route gate; within it, the admin token and an OWNER have the full bridge and every
 *   other caller (an OPERATOR) may run only RESTRICTED_CLI_COMMANDS, parsed strictly.
 * - No shell: argv is passed directly. Interactive commands are refused; destructive ones need confirm:true.
 * - A bridged child gets bridgedCliChildEnv: no vault unlock, credential store, provider key or unrelated secret.
 * - Timeout and batch length are capped on the server.
 */
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { asAmcCalls } from "../cli/otherNames.js";
import { quietly } from "../net/companyNetwork.js";
import { bridgedCliChildEnv } from "../utils/providerKeys.js";

/**
 * WHO MAY DRIVE THE CLI, and why it is not "anyone authenticated".
 *
 * `execCliCommand` spawns `amc <argv>` in the workspace. Studio's global `authenticate()` accepts
 * `x-amc-agent-token` and returns roles `["AGENT"]`, and an agent token is the credential AMC hands to the agents it
 * governs. An agent here could sign configs, rewrite policy, issue leases or start another agent around the signed
 * handoff packet, so the routes require one of these roles. `confirm: true` is not a substitute: the caller supplies it.
 */
export const CLI_BRIDGE_ROLES = ["OPERATOR", "OWNER"] as const;

/**
 * `full`: the admin token or an OWNER. `restricted`: any other caller that passed the role gate. The server derives it
 * from the authenticated principal; every entry point takes it explicitly, so no caller can forget it.
 */
export type CliBridgeAccess = "full" | "restricted";

/**
 * Host mode: one process serves every workspace with one environment, so a Studio the host router started has no CLI
 * bridge (`/cli` and everything under `/cli/`): it answers 404 to every caller, and a signed-in caller gets the same answer as
 * for an unknown path.
 */
function isCliBridgePath(pathname: string): boolean {
  return pathname === "/cli" || pathname.startsWith("/cli/");
}

/**
 * The paths a Studio the host router started answers 404 for every caller: the CLI bridge, every identity path (the same
 * prefix test the identity router uses) and the adapter run. They act on the host (its folder, its sign-in configuration, a
 * process of its operating-system user), and a workspace role is scoped to one workspace.
 */
export function isHostModeRefusedPath(pathname: string): boolean {
  return isCliBridgePath(pathname) || pathname.startsWith("/api/v1/identity") || pathname === "/api/v1/adapters/run";
}

/** The answer of Studio's fixed score runs (onboarding run, full score) behind the host router: they run with Studio's whole environment. */
export const HOST_MODE_SCORE_REFUSAL = "This action is not available in host mode. Run the score from a terminal in the workspace folder.";

export const CLI_BRIDGE_MAX_TIMEOUT_MS = 300_000;
export const CLI_BRIDGE_MAX_BATCH = 20;
const DEFAULT_TIMEOUT_MS = 120_000;

/* ── Types ────────────────────────────────────────── */
export interface CliExecRequest {
  command: string;          // e.g. "score formal-spec default"
  args?: Record<string, string>;  // extra --key value pairs
  confirm?: boolean;        // required for destructive commands (full bridge only)
  format?: "json" | "text"; // prefer --json output
  timeout?: number;         // ms, default 120000, at most CLI_BRIDGE_MAX_TIMEOUT_MS
}

export interface CliExecResult {
  ok: boolean;
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  structured?: unknown;     // parsed JSON if output is JSON
}

export interface CliBatchRequest {
  commands: CliExecRequest[];
  stopOnError?: boolean;
}

export interface CliBatchResult {
  ok: boolean;
  results: CliExecResult[];
  totalDurationMs: number;
}

/** Why a request was refused before anything ran: 400 for a malformed request, 403 for a role or allow-list rule. */
export interface CliBridgeRefusal {
  status: 400 | 403;
  error: string;
}

/**
 * What a restricted caller (an OPERATOR) may run: exact command paths and the boolean options each accepts. Each entry
 * writes nothing, opens no connection, changes no state and prints no secret. `status` (it calls Studio's /readyz),
 * `doctor` (it can record a ledger row and spawns probes) and every writing option (`commands --out`) are left out.
 */
export const RESTRICTED_CLI_COMMANDS: ReadonlyArray<{ path: string; options: readonly string[] }> = [
  { path: "help", options: ["--all"] },
  { path: "commands", options: ["--json", "--markdown", "--include-internal"] },
];

/** Never open to a restricted caller, whatever RESTRICTED_CLI_COMMANDS says: these families and any signing command. */
const RESTRICTED_NEVER = /^(user|lease|host|vault|mode|agent-loop)( |$)|sign/;

/**
 * Commands that destroy, revoke, restore, rotate or disable something: a full-bridge caller must send confirm:true.
 * This guards an OWNER against an accident; the role check is the control. Every phrase is a real command path.
 */
export const DANGEROUS_COMMANDS = [
  "agent remove", "connect hooks remove", "esign policy remove", "evolve trust remove", "integrations remove",
  "mcp remove", "mcp logout", "mcp off", "native-schedule remove", "plugin remove", "rules remove", "rules folders remove", "run-alias remove", "marketplace uninstall", "pack uninstall",
  "api key revoke", "assurance waiver revoke", "cert revoke", "host membership revoke", "keys revoke", "lease revoke",
  "trace hosted-read revoke", "user revoke",
  "host workspace delete", "host workspace purge", "spill erase", "vault dsar erase", "vault forget",
  "backup restore", "enforce resources restore", "resource restore", "spill restore",
  "blobs key rotate", "keys rotate", "vault rotate-keys", "vault passphrase",
  "firewall disable", "guardrails disable", "host user disable", "native-schedule disable", "studio rotate-admin-token", "studio lan disable",
  "assurance scheduler disable", "audit scheduler disable", "forecast scheduler disable", "prompt scheduler disable",
  "value scheduler disable", "budgets reset",
  "a4 rollback", "audit monitoring canary rollback", "dataset rollback", "enforce resources rollback", "imports rollback",
  "resource rollback", "strategy rollback",
  "eval online cancel", "eval online schedule cancel", "runtime cancel", "trace research-schedule cancel",
  "down",
  "uninstall", // it only says how, but its name stands for removing
  "credentials unset", "dataset remove-case", "fleet trust-remove-edge", "native-schedule reset-failures",
  "ops circuit-breaker-reset", "native-extension hooks untrust", "native-extension hooks off", "plugin off", "skills plugin",
  "workorder expire", "a4 retire", "session rewind", "session delete", "me forget", "settings reset", "models address", "credentials agent", "sandbox downloads empty",
  "sandbox sites remove", "sandbox servers off", "sandbox servers remove",
];

/** The other spellings of a DANGEROUS_COMMANDS path (Commander aliases); a test fails if one is missing. */
const DANGEROUS_COMMAND_ALIASES = ["run-alias rm", "run-name remove", "run-name rm"];

/** Commands that prompt and cannot run headless. Every phrase is a real command path. */
export const INTERACTIVE_COMMANDS = [
  "quickscore",
  "setup",
  "improve",
  "bootstrap",
  "host init",
  "host bootstrap",
  "target set",
  "session delete",
  "backup open",
  "backup try",
  "mcp bring",
  "mcp login",
  "mcp on",
  "mcp review",
];

const UNSAFE_SHELL_FLAG = "--unsafe-unconfined-shell";
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const malformed = (error: string): CliBridgeRefusal => ({ status: 400, error });
const forbidden = (error: string): CliBridgeRefusal => ({ status: 403, error });

function normalizeCliCommand(cmd: string): string {
  const trimmed = cmd.trim();
  if (trimmed === "amc") return "";
  if (trimmed.startsWith("amc ")) return trimmed.slice(4).trim();
  return trimmed;
}

/* ── Validation ───────────────────────────────────── */

/** The shape every caller's request must have; returns null when the request is well-formed. */
function shapeRefusal(req: unknown): CliBridgeRefusal | null {
  if (!isPlainObject(req)) return malformed("request must be a JSON object");
  if (!req.command || typeof req.command !== "string") return malformed("command is required and must be a string");
  const cmd = req.command.trim();
  if (cmd.length === 0) return malformed("command cannot be empty");
  if (cmd.length > 2000) return malformed("command too long (max 2000 chars)");
  if (req.timeout !== undefined
    && (typeof req.timeout !== "number" || !Number.isFinite(req.timeout) || req.timeout <= 0 || req.timeout > CLI_BRIDGE_MAX_TIMEOUT_MS)) {
    return malformed(`timeout must be a positive number of milliseconds, at most ${CLI_BRIDGE_MAX_TIMEOUT_MS}`);
  }
  if (req.args !== undefined && (!isPlainObject(req.args) || Object.values(req.args).some(v => typeof v !== "string"))) {
    return malformed("args must be an object of string values");
  }
  if (req.format !== undefined && req.format !== "json" && req.format !== "text") return malformed('format must be "json" or "text"');
  return null;
}

/** Restricted callers: the allow-listed path as plain words, only its listed boolean options, nothing else. */
function restrictedRefusal(req: CliExecRequest): CliBridgeRefusal | null {
  const refuse = (why: string) => forbidden(`restricted to read-only commands (${why}); the full CLI bridge needs the OWNER role or the admin token`);
  if (!/^[a-z][a-z0-9-]*( [a-z][a-z0-9-]*)*$/.test(req.command)) return refuse("command must be plain lowercase words separated by single spaces");
  const path = req.command === "amc" ? "" : req.command.replace(/^amc /, "");
  const entry = RESTRICTED_CLI_COMMANDS.find(row => row.path === path);
  if (!entry || RESTRICTED_NEVER.test(path)) return refuse(`"${path || "amc"}" is not on the allow list`);
  for (const [key, value] of Object.entries(req.args ?? {})) {
    const option = key.startsWith("--") ? key : `--${key}`;
    if (!entry.options.includes(option)) return refuse(`option ${JSON.stringify(key)} is not allowed for "${path}"`);
    if (value !== "" && value !== "true") return refuse(`option ${option} takes no value`);
  }
  if (req.format === "json" && !entry.options.includes("--json")) return refuse(`"${path}" has no --json output`);
  return null;
}

/** The words that name the command. --agent is the one program option that takes a value, and it takes whatever comes next. */
function commandWords(argv: readonly string[]): string[] {
  const words: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--agent") i += 1;
    else if (!argv[i]!.startsWith("-")) words.push(argv[i]!);
  }
  return words;
}

/** `amc sessions list --json` gives a program the activity of other programs. In every other form it lists a person's chats. */
function listsActivityOnly(argv: readonly string[]): boolean {
  let json = false;
  for (let i = argv.indexOf("list") + 1; i < argv.length; i += 1) {
    if (argv[i] === "--json") json = true;
    else if (/^--(?:agent|limit|sort)=./.test(argv[i]!)) continue;
    else if (["--agent", "--limit", "--sort"].includes(argv[i]!) && argv[i + 1] !== undefined && !argv[i + 1]!.startsWith("-")) i += 1;
    else return false;
  }
  return json;
}

/**
 * The command, when it finds its person by the computer account (terminalPerson). Here that is the account that runs Studio
 * and not the person who signed in, who has their own chats and lines on the page. `told` reads a chat for whoever is at the terminal, and `instructions` writes down that somebody
 * changed a file there.
 */
function ownPersonCommand(argv: readonly string[]): string | null {
  const [command = "", sub = ""] = commandWords(argv);
  if (["me", "settings", "leaves", "told", "account", "editor", "ask", "review"].includes(command)) return command;
  if (command === "instructions" && ["add", "off", "on"].includes(sub)) return `instructions ${sub}`;
  if (command === "sandbox" && sub === "try") return "sandbox try";
  if (command === "session" && ["open", "rename", "away", "back", "find", "project", "commit", "plan", "check"].includes(sub)) return `session ${sub}`;
  if ((command === "models" && sub === "first") || (command === "folders" && sub === "open")) return `${command} ${sub}`;
  if (command === "sessions" && ["bring", "brought"].includes(sub)) return `sessions ${sub}`;
  if (command === "sessions" && sub === "list" && !listsActivityOnly(argv)) return "sessions list";
  return command === "usage" && argv.some(word => /^(--by=)?project$/.test(word)) ? "usage --by project" : null;
}

/** Full-bridge callers: no shell characters, no unconfined-shell opt-in, confirm for destructive and no interactive commands. */
function fullRefusal(req: CliExecRequest): CliBridgeRefusal | null {
  const cmd = req.command.trim();
  if (/[;&|`$(){}\\]/.test(cmd)) return malformed("command contains disallowed shell characters");

  const badKey = Object.keys(req.args ?? {}).find(k => !/^(--)?[A-Za-z][A-Za-z0-9-]*$/.test(k));
  if (badKey !== undefined) return malformed(`args key ${JSON.stringify(badKey)} is not an option name`);

  // Both lists are matched on the argv the spawn receives (buildArgv: quotes removed, whitespace collapsed, args
  // appended) with flags dropped, not on the raw string: `vault  forget`, `"vault" forget`, `--json vault forget` and
  // `--no-color` with args { json: "down" } all reach the same command.
  const argv = buildArgv(req), words = argv.filter(word => !word.startsWith("-"));
  const at = (phrase: string, start: number): boolean => phrase.split(" ").every((word, i) => words[start + i] === word);

  // The phrase as an ordered subsequence of the words, so an option's value ahead of it or inside it
  // (`connect --agent a hooks remove`) cannot hide it. This can over-match, which only asks for confirm.
  const inOrder = (phrase: string): boolean => {
    let from = 0;
    return phrase.split(" ").every(word => { const i = words.indexOf(word, from); from = i + 1; return i >= 0; });
  };
  const personal = ownPersonCommand(argv);
  if (personal !== null) return malformed(`Only the person at the terminal of this computer can use amc ${personal}.`);
  // Only an actual revoke verb can make "protect" an operand here. Never discard option values to decide that.
  if (inOrder("credentials bind-search")) return malformed("Manage private tool credentials from the operator terminal.");
  if (inOrder("user protect") && argv.slice(0, 2).join(" ") !== "user revoke") return malformed("Issue a pairing code from the operator terminal.");
  // First, or after one value of a program-level option (`--agent default quickscore`). Not anywhere: a refusal has no
  // override, and a later argument may legitimately be the word `setup`.
  const interactive = INTERACTIVE_COMMANDS.find(p => at(p, 0) || at(p, 1));
  if (interactive) {
    return malformed(`interactive command "${interactive}" cannot run headless via API — use --non-interactive flag or equivalent API endpoint`);
  }
  const dangerous = [...DANGEROUS_COMMANDS, ...DANGEROUS_COMMAND_ALIASES].find(inOrder);
  if (dangerous && req.confirm !== true) return malformed(`dangerous command "${dangerous}" requires confirm:true`);
  return null;
}

/** Why one request would be refused for this caller, or null when /cli/exec would run it. */
export function cliExecRefusal(req: unknown, access: CliBridgeAccess): CliBridgeRefusal | null {
  const shape = shapeRefusal(req);
  if (shape) return shape;
  const request = req as unknown as CliExecRequest;
  if (normalizeCliCommand(request.command.trim()) === "") return malformed("the request names no command");
  // The unconfined-shell opt-in (P0-06) belongs to an operator at a terminal or in Studio's own environment, never to
  // an HTTP request. Checked in values too, because a value is spliced into argv where Commander may read it as a flag.
  const argParts = Object.entries(request.args ?? {}).flatMap(([k, v]) => [k.startsWith("--") ? k : `--${k}`, v]);
  if ([request.command, ...argParts].some(part => part.includes(UNSAFE_SHELL_FLAG))) {
    return forbidden(`${UNSAFE_SHELL_FLAG} cannot be passed through the Studio API; run the command in a terminal`);
  }
  // The allow-list rule answers a restricted caller first; it already refuses every option value.
  if (access === "restricted") return restrictedRefusal(request);
  // A value that starts with "-" would be read as another option.
  const dashValue = Object.entries(request.args ?? {}).find(([, v]) => v.startsWith("-"));
  if (dashValue) return malformed(`args value for ${JSON.stringify(dashValue[0])} must not start with "-"`);
  return fullRefusal(request);
}

export function validateCliExec(req: unknown, access: CliBridgeAccess): string | null {
  return cliExecRefusal(req, access)?.error ?? null;
}

/** Validates the whole batch before anything runs, so a batch cannot run two commands and stop on a refused third. */
export function cliBatchRefusal(req: unknown, access: CliBridgeAccess): CliBridgeRefusal | null {
  if (!isPlainObject(req)) return malformed("request must be a JSON object");
  if (!Array.isArray(req.commands)) return malformed("commands must be an array");
  if (req.commands.length > CLI_BRIDGE_MAX_BATCH) return malformed(`a batch holds at most ${CLI_BRIDGE_MAX_BATCH} commands`);
  for (const [i, command] of req.commands.entries()) {
    const refusal = cliExecRefusal(command, access);
    if (refusal) return { status: refusal.status, error: `commands[${i}]: ${refusal.error}` };
  }
  return null;
}

/* ── The argv one request spawns: validated and executed from this one function ── */
function buildArgv(req: CliExecRequest): string[] {
  const argv = parseArgv(normalizeCliCommand(req.command.trim()));
  if (req.format === "json" && !argv.includes("--json")) argv.push("--json");
  for (const [k, v] of Object.entries(req.args ?? {})) {
    argv.push(k.startsWith("--") ? k : `--${k}`);
    if (v !== "" && v !== "true") argv.push(String(v));
  }
  return asAmcCalls(argv); // the whole line, so that what is judged is the command that will run
}

/* ── Parse command string into argv ───────────────── */
function parseArgv(cmd: string): string[] {
  const args: string[] = [];
  let current = "";
  let inQuote = false;
  let quoteChar = "";

  for (const ch of cmd) {
    if (inQuote) {
      if (ch === quoteChar) { inQuote = false; }
      else { current += ch; }
    } else if (ch === '"' || ch === "'") {
      inQuote = true;
      quoteChar = ch;
    } else if (ch === " " || ch === "\t") {
      if (current) { args.push(current); current = ""; }
    } else {
      current += ch;
    }
  }
  if (current) args.push(current);
  return args;
}

/* ── Find the amc binary ──────────────────────────── */
/** The running package's own start file (src/studio or dist/studio → <package>/dist/amc.js), never the workspace's (H2). */
const AMC_CLI_ENTRY = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "dist", "amc.js");

/**
 * Spawns `amc <argv>` with a fixed argv and an environment the caller chose. Only Studio's own fixed commands call this
 * directly (the onboarding run and the full score, which sign with the workspace vault); caller-supplied commands go
 * through execCliCommand, which validates them and always uses bridgedCliChildEnv.
 */
export function runAmcCommand(workspace: string, input: {
  argv: string[];
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  label: string;
  /** Ends the command early, for example when Studio closes. */
  signal?: AbortSignal;
}): Promise<CliExecResult> {
  const start = Date.now();
  return new Promise((resolvePromise) => {
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    const child = spawn(process.execPath, [...quietly(input.env), AMC_CLI_ENTRY, ...input.argv], {
      cwd: workspace,
      env: { ...input.env, AMC_NON_INTERACTIVE: "1", NO_COLOR: "1", FORCE_COLOR: "0" },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: input.timeoutMs,
      ...(input.signal && { signal: input.signal }),
    });

    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

    child.on("close", (code) => {
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      const exitCode = code ?? 1;

      let structured: unknown;
      try {
        const trimmed = stdout.trim();
        if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
          structured = JSON.parse(trimmed);
        }
      } catch { /* not JSON */ }

      resolvePromise({
        ok: exitCode === 0,
        command: input.label,
        exitCode,
        stdout,
        stderr,
        durationMs: Date.now() - start,
        structured,
      });
    });

    child.on("error", (e) => {
      resolvePromise({
        ok: false, command: input.label, exitCode: 1,
        stdout: "", stderr: e.message,
        durationMs: Date.now() - start,
      });
    });
  });
}

/* ── Execute a single caller-supplied command ─────── */
export function execCliCommand(
  workspace: string,
  req: CliExecRequest,
  access: CliBridgeAccess,
): Promise<CliExecResult> {
  const cmd = typeof req?.command === "string" ? req.command.trim() : "";
  const err = validateCliExec(req, access);
  if (err) {
    return Promise.resolve({ ok: false, command: cmd, exitCode: 1, stdout: "", stderr: err, durationMs: 0 });
  }
  return runAmcCommand(workspace, {
    argv: buildArgv(req),
    env: bridgedCliChildEnv(process.env),
    timeoutMs: req.timeout ?? DEFAULT_TIMEOUT_MS,
    label: cmd,
  });
}

/* ── Batch execution ──────────────────────────────── */
export async function execCliBatch(
  workspace: string,
  req: CliBatchRequest,
  access: CliBridgeAccess,
): Promise<CliBatchResult> {
  const start = Date.now();
  const refusal = cliBatchRefusal(req, access);
  if (refusal) {
    return { ok: false, results: [{ ok: false, command: "", exitCode: 1, stdout: "", stderr: refusal.error, durationMs: 0 }], totalDurationMs: 0 };
  }
  const results: CliExecResult[] = [];
  for (const cmd of req.commands) {
    const result = await execCliCommand(workspace, cmd, access);
    results.push(result);
    if (!result.ok && req.stopOnError) break;
  }

  return {
    ok: results.every(r => r.ok),
    results,
    totalDurationMs: Date.now() - start,
  };
}

/* ── List available commands ──────────────────────── */
/** A restricted caller gets the allow list and nothing is spawned; a full-bridge caller gets the top-level commands. */
export async function listCliCommands(workspace: string, access: CliBridgeAccess): Promise<string[]> {
  if (access === "restricted") return RESTRICTED_CLI_COMMANDS.map(row => row.path);
  const result = await execCliCommand(workspace, { command: "help", format: "text", timeout: 10_000 }, access);
  const lines = result.stdout.split("\n");
  const commands: string[] = [];
  let inCommands = false;
  for (const line of lines) {
    if (line.includes("Commands:")) { inCommands = true; continue; }
    if (inCommands && line.trim() === "") { inCommands = false; continue; }
    if (inCommands) {
      const match = line.trim().match(/^(\S+)/);
      if (match && match[1]) commands.push(match[1]);
    }
  }
  return commands;
}
