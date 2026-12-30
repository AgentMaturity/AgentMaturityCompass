/**
 * LIVE-VAULT-01 (S3): who the remembered vault passphrase unlocks for, and the confirmation governance signing from it
 * needs. An interactive operator is a process whose stdin is a terminal, in a workspace that is not in agent mode, with
 * none of AGENT_ENV_MARKERS set. The two checks cover different harnesses: Claude Code and hooks run commands without a
 * terminal, so the terminal check stops them; Gemini CLI runs them in a pseudo-terminal, so for it the marker is the only
 * guard. stdout is not checked: `amc shell` and operators pipe it. AMC_AGENT_ID is not a marker: the global `--agent`
 * flag writes it for the operator's own commands.
 * ponytail: a harness outside the list that runs commands in a pseudo-terminal passes both checks (docs/VAULT.md says
 * so); naming it here is the upgrade.
 */
import { resolve } from "node:path";
import chalk from "chalk";
import inquirer from "inquirer";
import { getMode, OWNER_ONLY_COMMAND_PATHS } from "../mode/mode.js";
import { STARTED_BY_AI } from "../utils/providerKeys.js";
import { forgetRememberedUnlock, rememberedUnlockLocation } from "./passphraseStore.js";
import { lockVault, unlockVault, vaultExists, vaultOpensWith, vaultStatus } from "./vault.js";
import { isVaultLockedError } from "./vaultLockedError.js";

/**
 * Set by an AMC-launched agent (AMC_LEASE, AMC_TOKEN, AMC_EVALUATED_AGENT), by AMC in the commands and hooks it runs for
 * an AI (AMC_STARTED_BY_AI), or by a coding-agent harness in the commands it runs: Claude Code (CLAUDECODE,
 * CLAUDE_CODE_ENTRYPOINT), Codex (CODEX_*), Gemini CLI (GEMINI_CLI), pi (PI_CODING_AGENT).
 */
export const AGENT_ENV_MARKERS: readonly string[] = [
  "AMC_LEASE", "AMC_TOKEN", "AMC_EVALUATED_AGENT", STARTED_BY_AI, "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CODEX_SANDBOX",
  "CODEX_SANDBOX_NETWORK_DISABLED", "CODEX_CI", "CODEX_THREAD_ID", "CODEX_TOOL_CALL_ID", "GEMINI_CLI", "PI_CODING_AGENT"
];

type OperatorRefusal = { ok: false; reason: "no-tty" | "agent-mode" | "agent-marker" | "declined"; marker?: string };

/** The first agent marker set to a non-empty value, else null. */
export function agentMarker(env: NodeJS.ProcessEnv = process.env): string | null {
  return AGENT_ENV_MARKERS.find((name) => (env[name] ?? "").length > 0) ?? null;
}

let declined = false;

/** The operator answered N to the governance confirmation: no remembered unlock for the rest of this process. */
export function declineRememberedStore(): void {
  declined = true;
}

export function rememberedStoreDeclined(): boolean {
  return declined;
}

/** Checked in this order: declined, agent mode, marker, terminal on stdin. */
export function interactiveOperator(input: { workspace: string; env?: NodeJS.ProcessEnv; stdin?: { isTTY?: boolean } }): { ok: true } | OperatorRefusal {
  if (declined) return { ok: false, reason: "declined" };
  if (getMode(input.workspace) === "agent") return { ok: false, reason: "agent-mode" };
  const marker = agentMarker(input.env ?? process.env);
  if (marker !== null) return { ok: false, reason: "agent-marker", marker };
  return (input.stdin ?? process.stdin).isTTY === true ? { ok: true } : { ok: false, reason: "no-tty" };
}

/** Why the gate refused, as an operator reads it. */
export function operatorRefusalText(refusal: OperatorRefusal): string {
  switch (refusal.reason) {
    case "agent-marker": return `this shell carries the agent marker ${refusal.marker ?? "(unknown)"}`;
    case "agent-mode": return "this workspace is in agent mode";
    case "declined": return "it was declined earlier in this command";
    default: return "stdin is not a terminal";
  }
}

const DSAR_SIGNING_PATHS = [
  "vault dsar open", "vault dsar search", "vault dsar review", "vault dsar request-erasure-approval",
  "vault dsar export", "vault dsar erase", "vault dsar rectification-note", "vault dsar close"
];

const GOVERNANCE_PREFIXES = [
  ...DSAR_SIGNING_PATHS,
  "watch profiler-start", "compliance init", "compliance regulatory-check", "budgets sign", "guardrails enable", "guardrails disable", "guardrails profile",
  "account", "user", "trust", "rules", "sandbox sites", "sandbox servers", "firewall", "policy", "tools", "keys", "identity", "sso", "scim", "ops sign", "studio lan", "connect hooks install",
  "connect hooks remove", "native-extension hooks trust", "native-extension hooks untrust", "lease issue", "gateway", "ticket issue", "workorder", "notary sign",
  "mcp add", "mcp bring", "bring", "mcp sign", "mcp review", "mcp on", "mcp remove", "mcp test", "mcp login", "mcp logout", "skills by-itself", "skills plugin", "plugin off", "plugin on", "pass"
];

/** D4: the owner-only commands plus the signing prefixes; an entry's command part is the text before any ` --`. */
export const GOVERNANCE_SIGNING_PATHS: readonly string[] = [
  ...new Set([...OWNER_ONLY_COMMAND_PATHS, ...GOVERNANCE_PREFIXES].map((entry) => entry.split(" --")[0]!.trim()))
];

export function isGovernancePath(path: string): boolean {
  return GOVERNANCE_SIGNING_PATHS.some((entry) => path === entry || path.startsWith(`${entry} `));
}

/** Governance paths that sign nothing (reads, checks, `down`): they run without the question (skeptic SK-6). */
const READS = new Set(["sandbox sites", "sandbox servers", "rules folders", "rules show", "rules try", "rules propose", "vault status", "vault lock", "vault forget", "user list", "user verify", "keys list", "down", "connect hooks health",
  "firewall status", "firewall events", "tools list", "tools verify", "gateway status", "gateway verify-config", "trust status", "trust workspace", "trust freshness", "identity verify",
  "identity workload-trust show", "identity workload-trust verify", "policy controls", "policy simulate", "policy test", "policy pack list",
  "policy pack describe", "policy pack diff", "policy scope list", "policy scope compile", "policy action verify", "policy action logic show", "policy action logic compile", "policy approval verify",
  "workorder list", "workorder show", "workorder verify", "integrations source observe", "pass list"]);

/** Governance paths that first look what is there. They ask when something will be signed (askBeforeSigning), so a look needs no keys. */
const LATER = new Set(["bring", "mcp bring", "mcp review", ...["bring", "update", "never", "ask", "allow", "only", "remove", "folders add", "folders remove"].map(name => `rules ${name}`),
  "sandbox sites add", "sandbox sites remove", ...["on", "off", "add", "remove"].map(word => `sandbox servers ${word}`)]);

/** Someone who typed `amc account` asked for exactly this signature and never saw a passphrase: plain words, and Enter goes on. */
const ACCOUNT_DECLINED = "AMC left your account unchanged. Type amc account again. Then answer y to continue.";
const ACCOUNT_QUESTION = { message: "AMC signs your account with the keys of this folder. Go on?", default: true } as const;
/** Nobody ever saw a passphrase that AMC made, so the question says what a yes does, and a no says how to go on. */
const openWith = (path: string, place: string): string => `amc ${path} signs with the keys of this folder. Open them with the passphrase saved in ${place}?`;
const answerYes = (path: string): string => `AMC signed nothing, because you answered no. To go on, type amc ${path} again and answer y.`;

/**
 * D4: a governance command whose vault was opened from the remembered store (not from AMC_VAULT_PASSPHRASE or a prompt)
 * runs only after a y/N answer, default N. N locks the vault, clears the remembered-unlock mark and declines the store for
 * the rest of the process, so a command that unlocks itself when it finds the vault locked reaches its normal refusal or
 * prompt instead. Without a terminal on stdin the question cannot be asked; that counts as N. The question goes to stderr,
 * so it reaches the operator when stdout is piped and never lands in a command's output.
 */
export async function confirmRememberedUnlock(workspace: string, path: string, now = false): Promise<void> {
  const location = rememberedUnlockLocation(workspace);
  if (location === null || !isGovernancePath(path) || READS.has(path) || OWN_FACTOR.has(path) || (LATER.has(path) && !now)) return;
  let confirmed = false;
  try {
    const ask = inquirer.createPromptModule({ input: process.stdin, output: process.stderr });
    confirmed = interactiveOperator({ workspace }).ok && (await ask<{ sign: boolean }>([{
      type: "confirm", name: "sign", default: false,
      message: openWith(path, location), ...(path === "account" && ACCOUNT_QUESTION)
    }])).sign === true;
    if (confirmed) return;
  } finally {
    if (!confirmed) {
      lockVault(workspace);
      forgetRememberedUnlock(workspace);
      declineRememberedStore();
    }
  }
  if (path === "account") throw new Error(ACCOUNT_DECLINED);
  saidNo = true;
  if (now) stopBeforeQuestions(path);
  process.stderr.write(`${chalk.gray("Vault left locked.")}\n`);
}

/** Governance paths that take the passphrase at their own prompt (confirmOperatorFactor); asking first would ask twice. */
const OWN_FACTOR = new Set(["trust pin-monitor", "skills by-itself", "skills plugin", "plugin off", "plugin on"]);

/** The signing prefixes (not every owner-only path: init, vault and keys commands collect their own passphrase). */
function signsWithVault(path: string): boolean {
  return GOVERNANCE_PREFIXES.some((entry) => path === entry || path.startsWith(`${entry} `)) && !READS.has(path) && !path.startsWith("keys")
    && !OWN_FACTOR.has(path) && !LATER.has(path);
}

/**
 * A read-only check (agent-loop verify) opens the vault with the passphrase AMC saved for this workspace, for an
 * interactive operator only, so encrypted payloads are checked instead of reported as failed. Nothing is signed.
 */
export async function unlockSavedForReading(workspace: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if ((env.AMC_VAULT_PASSPHRASE ?? "").length > 0 || !vaultExists(workspace) || vaultStatus(workspace).unlocked) return;
  if (asked.has(resolve(workspace)) || !interactiveOperator({ workspace, env }).ok) return;
  const scratch: NodeJS.ProcessEnv = { ...env, AMC_VAULT_PASSPHRASE: "" };
  const { loadLocalVaultPassphrase } = await import("./localPassphrase.js");
  const saved = loadLocalVaultPassphrase(workspace, scratch).loaded ? scratch.AMC_VAULT_PASSPHRASE ?? "" : "";
  if (saved.length > 0 && vaultOpensWith(workspace, saved)) unlockVault(workspace, saved);
}

/**
 * These commands collect more answers for a signed change, or can only sign and explain a closed key in words of their own.
 * A preview can still run with closed keys.
 */
const SIGNED_QUESTIONS = new Set([
  "user init", "user add", "user revoke", "workorder create", "target set", "studio lan enable", "studio lan disable",
  "backup create", "backup restore", "backup open", "vault passphrase", "vault rotate-keys", "keys rotate", "keys revoke",
  "pass make", "pass end", "budgets sign", "tools sign", "compliance init", "compliance regulatory-check", "watch profiler-start", ...DSAR_SIGNING_PATHS
]);

type SigningOptions = { dryRun?: boolean; spareCode?: boolean };
function stopBeforeQuestions(path: string, options: SigningOptions = {}): void {
  if (!saidNo) return;
  // Password recovery explains why a spare code needs the keys before it asks for the code.
  if (SIGNED_QUESTIONS.has(path) || (path === "user password" && !options.spareCode)
    || ((path === "connect hooks install" || path === "connect hooks remove") && !options.dryRun)) throw new Error(answerYes(path));
}

/**
 * A governance command that signs, run by an interactive operator whose vault is still locked (nothing in the environment,
 * nothing remembered, or the remembered one declined is excluded: declined stays locked), asks for the passphrase once
 * instead of failing with the locked-vault refusal. Only a passphrase that opens the vault is accepted; an empty answer
 * continues locked, so a command that signs nothing still runs. The vault is unlocked in this process only, never through
 * the environment. Agents (marker or agent mode) and shells without a terminal keep the refusal.
 */
export async function askToUnlockForSigning(workspace: string, path: string, env: NodeJS.ProcessEnv = process.env, options?: SigningOptions): Promise<void> {
  if (signsWithVault(path)) await askForSigning(workspace, path, env);
  stopBeforeQuestions(path, options);
}

/**
 * A command that stopped because it could not sign. Most commands learn only while they work whether they sign, so they
 * are not in the list above. The same person is asked the same question then, once, and the answer says whether the
 * command may start again, which is what the refusal tells them to do by hand.
 */
export async function opensAfterRefusal(error: unknown, workspace: string, path: string): Promise<boolean> {
  if (!causes(error).some(stoppedAtTheLock)) return false;
  const first = !asked.has(resolve(workspace));
  if (first) await askForSigning(workspace, path, process.env);
  if (saidNo) throw new Error(answerYes(path));
  return first && vaultStatus(workspace).unlocked;
}

/**
 * For a command that puts questions to a person and signs their answers at the end. One that stops at the lock starts again
 * from its beginning (opensAfterRefusal), so the passphrase comes before the first question. Without it nothing is asked.
 * Also for a command that answers closed keys in its own words, because opensAfterRefusal never hears of those.
 */
export async function unlockBeforeQuestions(workspace: string, path: string, unchanged: string): Promise<void> {
  const { env, stdin } = process;
  if (!saidNo) await askForSigning(workspace, path, env, true);
  if (stdin.isTTY !== true || !vaultExists(workspace) || vaultStatus(workspace).unlocked) return;
  if ((env.AMC_VAULT_PASSPHRASE ?? "") !== "" || (env.AMC_VAULT_PASSPHRASE_FILE ?? "").trim() !== "" || env.AMC_NO_SIGN === "1") return;
  throw new Error(`${unchanged} ${saidNo ? answerYes(path) : `AMC signs it with the keys of this folder, and they are locked. Type amc ${path} again when you have the vault passphrase.`}`);
}

/** A measurement also works without keys, but then it shows no level. A person is asked once, and an empty answer goes on without. True: the keys are open. */
export async function askBeforeMeasuring(workspace: string, path: string): Promise<boolean> {
  await askForSigning(workspace, path, process.env);
  return vaultStatus(workspace).unlocked;
}

/** The question for the keys at the moment when one of those commands (LATER) has something to sign. Once, and a no ends the command. */
export async function askBeforeSigning(workspace: string, path: string, unchanged: string): Promise<void> {
  if (!agreed && LATER.has(path)) await confirmRememberedUnlock(workspace, path, true);
  if (!saidNo) agreed = true;
  await unlockBeforeQuestions(workspace, path, unchanged);
}

/** Nothing was signed, or the words of the records are locked, so a command that checks them first went no further. */
const stoppedAtTheLock = (error: unknown): boolean => isVaultLockedError(error) || (error instanceof Error && error.message.includes("payload authentication failed"));

function causes(error: unknown, depth = 0): unknown[] {
  return error instanceof Error && depth < 8 ? [error, ...causes(error.cause, depth + 1)] : [];
}

const asked = new Set<string>();
let saidNo = false, agreed = false;

async function askForSigning(workspace: string, path: string, env: NodeJS.ProcessEnv, needed = false): Promise<void> {
  if ((env.AMC_VAULT_PASSPHRASE ?? "").length > 0 || (env.AMC_VAULT_PASSPHRASE_FILE ?? "").trim().length > 0) return;
  if (!vaultExists(workspace) || vaultStatus(workspace).unlocked || !interactiveOperator({ workspace, env }).ok) return;
  const root = resolve(workspace);
  if (asked.has(root)) return;
  asked.add(root);
  const ask = inquirer.createPromptModule({ input: process.stdin, output: process.stderr });
  // A folder set up by bare `amc` keeps its passphrase in .amc/local-vault-passphrase, which the person never saw. It is
  // offered by name (same gates as loadLocalVaultPassphrase: not an agent, and only a vault this machine created), with
  // "no" as the default like the remembered-store question, and read into a scratch environment, never this process's.
  const scratch: NodeJS.ProcessEnv = { ...env, AMC_VAULT_PASSPHRASE: "" };
  const { loadLocalVaultPassphrase } = await import("./localPassphrase.js");
  const saved = loadLocalVaultPassphrase(workspace, scratch).loaded ? scratch.AMC_VAULT_PASSPHRASE ?? "" : "";
  if (saved.length > 0 && vaultOpensWith(workspace, saved)) {
    const { useSaved } = await ask<{ useSaved: boolean }>([{ type: "confirm", name: "useSaved", default: false,
      message: openWith(path, ".amc/local-vault-passphrase"), ...(path === "account" && ACCOUNT_QUESTION) }]);
    if (useSaved === true) { unlockVault(workspace, saved); return; }
    declineRememberedStore();
    if (path === "account") throw new Error(ACCOUNT_DECLINED);
    saidNo = true;
    return; // it is the one passphrase that opens this vault, so there is nothing else to type
  }
  const { passphrase } = await ask<{ passphrase: string }>([{
    type: "password", name: "passphrase", mask: "*",
    message: `amc ${path} signs with the vault keys. Vault passphrase${needed ? "" : " (empty to continue without)"}:`,
    validate: (value: string) => value.length === 0 || vaultOpensWith(workspace, value) || "That passphrase does not open this workspace's vault."
  }]);
  if (passphrase.length > 0) unlockVault(workspace, passphrase);
}

/**
 * What a trust-state-changing person command (`amc session accept-head`, `amc session verify --quarantine` and
 * `--unquarantine`, `amc memory show --accept|--reject`, `amc memory retrieve --record-existing`, `amc skills review`)
 * established about who ran it, recorded in its signed row. It is not proof of a person: any same-user process that
 * can type into a pseudo-terminal and knows the vault passphrase passes it (HP-49 names a factor it could not hold).
 */
export interface OperatorFactor {
  readonly user: string;
  readonly host: string;
  /** How the signing vault was unlocked for this command. */
  readonly how: "typed-passphrase" | "owner-sign-in" | "owner-password" | "no-vault";
  /** What was checked, in words. */
  readonly checked: string;
}

export interface OperatorFactorIo {
  /** Asks for the vault passphrase at a hidden prompt; defaults to the terminal prompt. */
  readonly ask?: (message: string) => Promise<string>;
  /** An owner sign-in (`amc approvals login`) token file: replaces the typed passphrase. */
  readonly sessionTokenFile?: string;
}

const CHECKED = "interactive terminal, no agent marker, workspace not in agent mode";

/**
 * The shared gate for trust-state-changing person commands: the terminal check, then a factor taken at this command, never
 * from the environment: the vault passphrase typed at its own hidden prompt (refused while AMC_VAULT_PASSPHRASE or
 * AMC_VAULT_PASSPHRASE_FILE is set, and asked even when the vault is already open), or an owner sign-in session.
 */
export async function confirmOperatorFactor(workspace: string, command: string, io: OperatorFactorIo = {}): Promise<OperatorFactor> {
  const gate = interactiveOperator({ workspace });
  if (!gate.ok) throw new Error(`${command} must be run at an interactive terminal. Refused because ${operatorRefusalText(gate)}.`);
  const { hostname, userInfo } = await import("node:os");
  const who = { user: userInfo().username, host: hostname() };
  if (io.sessionTokenFile !== undefined) {
    const { readNativeApprovalSession } = await import("../setup/nativeApprovalIdentity.js");
    const { payload } = readNativeApprovalSession(workspace, io.sessionTokenFile);
    if (!payload.roles.includes("OWNER")) throw new Error(`${command} needs an owner sign-in; this session's roles are ${payload.roles.join(", ") || "none"}.`);
    return { ...who, how: "owner-sign-in", checked: `${CHECKED}, owner sign-in session of ${payload.username}` };
  }
  if (!vaultExists(workspace)) return { ...who, how: "no-vault", checked: CHECKED };
  if ((process.env.AMC_VAULT_PASSPHRASE ?? "").length > 0 || (process.env.AMC_VAULT_PASSPHRASE_FILE ?? "").trim().length > 0) {
    throw new Error(`${command} takes the vault passphrase typed at its own prompt, never from AMC_VAULT_PASSPHRASE or AMC_VAULT_PASSPHRASE_FILE. `
      + "Unset them and run the command again, or pass an owner sign-in with --session-token-file.");
  }
  const ask = io.ask ?? (async (message: string) => (await inquirer.createPromptModule({ input: process.stdin, output: process.stderr })<{ passphrase: string }>([
    { type: "password", name: "passphrase", mask: "*", message }])).passphrase);
  // Nobody ever saw a passphrase that AMC made for this folder, so the question alone would lead nowhere.
  const made = async (): Promise<string | null> => (await import("./localPassphrase.js")).loadLocalVaultPassphrase(workspace, { ...process.env, AMC_VAULT_PASSPHRASE: "" }).loaded ? ".amc/local-vault-passphrase" : null;
  const kept = rememberedUnlockLocation(workspace) ?? await made();
  if (kept !== null) process.stderr.write(`AMC remembers the passphrase of this folder in ${kept}.\nLook it up there, or choose one that you know: amc vault passphrase\n`);
  const typed = await ask("Vault passphrase, typed for this command:");
  if (!vaultOpensWith(workspace, typed)) throw new Error(`The passphrase does not open this workspace's vault. ${command} changed nothing.`);
  unlockVault(workspace, typed);
  return { ...who, how: "typed-passphrase", checked: `${CHECKED}, vault passphrase typed at this command's prompt` };
}
