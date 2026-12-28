import { isAbsolute, resolve } from "node:path";
import { networkNames, QUIET } from "../net/companyNetwork.js";

export const PROVIDER_KEY_ENV_NAMES = [
  "OPENAI_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "XAI_API_KEY",
  "OPENROUTER_API_KEY",
  "GROQ_API_KEY",
  "MISTRAL_API_KEY",
  "COHERE_API_KEY",
  "TOGETHER_API_KEY",
  "FIREWORKS_API_KEY",
  "PERPLEXITY_API_KEY",
  "DEEPSEEK_API_KEY",
  "QWEN_API_KEY",
  // The remaining provider templates' default key names (providerTemplates.ts). An operator may name another variable
  // for a provider; that name is not on this list.
  "BEDROCK_API_KEY",
  "VERTEX_API_KEY",
  "LOCAL_OPENAI_API_KEY",
  "CUSTOM_API_KEY",
  // Quick setup's Gemini key name, and the default name for an "Other" upstream (the quickstart wizard, amc gateway init).
  "GOOGLE_AI_KEY",
  "OTHER_API_KEY"
] as const;

/**
 * AMC's own secrets read from the environment (vault, notary, backup and bootstrap passphrases, signing, private,
 * license and API keys, admin and session tokens, auth secrets, credential files, a parent's lease, the Postgres
 * connection string, hash salts, the PKCS#11 user PIN of the signing key) and the `_FILE` variants that point at them.
 * No launched agent needs them; the one agent-facing name is AGENT_FACING_AMC_ENV.
 */
const AMC_SECRET_ENV_PATTERN =
  /^AMC_[A-Z0-9_]*(PASSPHRASE|PASSWORD|SECRET|SIGNING_KEY|PRIVATE_KEY|API_KEY|LICENSE_KEY|TOKEN|AUTH|CREDENTIAL|LEASE|POSTGRES_URL|SALT|PKCS11_PIN(?![A-Z0-9]))[A-Z0-9_]*$/;

/**
 * Deliberately inherited by a wrapped agent: AMC_TOKEN is the agent's own bridge bearer token (sdk/amcClient.ts reads
 * it). AMC_LEASE and the gateway base URLs are not inherited; the launcher sets the child's own explicitly.
 */
const AGENT_FACING_AMC_ENV: readonly string[] = ["AMC_TOKEN"];

/** Whether `name` is one of AMC's secret variables (AMC_TOKEN included: only a wrapped agent is meant to hold it). */
export function isAmcSecretEnv(name: string): boolean {
  return AMC_SECRET_ENV_PATTERN.test(name);
}

const PASSWORD_STORE_ENV_PATTERN = /^(?:BW_(?:SESSION|PASSWORD|CLIENTID|CLIENTSECRET)|OP_SESSION[\s\S]*|OP_SERVICE_ACCOUNT_TOKEN|OP_CONNECT_TOKEN)$/i;
/**
 * Names that open a person's password store: a session, a password or a token of Bitwarden or 1Password. AMC itself keeps
 * them to ask the password program for a key (src/credentials/keyProgram.ts). No program that AMC starts for an AI gets
 * them from AMC's own environment: the two functions below take them out, commandEnv never lists them, and AMC's key store
 * answers for none of them (src/credentials/credentialsSnapshot.ts). A tool program gets such a name only with a value that a
 * person gave it under another name (`envRefs`, src/setup/nativeMcpConfig.ts).
 */
export const opensPasswordStore = (name: string): boolean => PASSWORD_STORE_ENV_PATTERN.test(name);

/**
 * The environment minus AMC's own secrets and the names that open a person's password store: for a launched agent that
 * legitimately holds its own provider key.
 */
export function stripAmcSecrets(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !opensPasswordStore(key) && (!isAmcSecretEnv(key) || AGENT_FACING_AMC_ENV.includes(key))));
}

/** The keys that an owner of a workspace names (src/llm/workspaceAis.ts): one agent's own, `AGENT_SHOP_ANTHROPIC_API_KEY`, and the one of a server of the firm, `FIRM_AI_API_KEY`. */
export const isAiKeyName = (name: string): boolean =>
  /^FIRM_AI_(?:\w+_)?API_KEY$/.test(name) || PROVIDER_KEY_ENV_NAMES.some(known => name === known || name.endsWith(`_${known}`) || name.startsWith(`${known}_`));

/** The parent environment minus the provider keys AMC holds, AMC's own secrets and the names that open a person's password store: for launched agents and probes. */
export function stripProviderKeys(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(stripAmcSecrets(env)).filter(([key]) => !isAiKeyName(key)));
}

/**
 * What a model-run command needs to work and nothing else: the confined shells' PATH/HOME/TMPDIR/LANG plus the
 * identity, terminal, locale and timezone names commands read. An allow-list, so a secret AMC has never heard of
 * (a cloud or GitHub token, an operator passphrase) is not inherited either.
 */
const COMMAND_ENV_ALLOW = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TERM", "TMPDIR", "TMP", "TEMP", "TZ",
  "LANG", "LANGUAGE", "LC_ALL", "LC_CTYPE", "LC_MESSAGES", "LC_COLLATE", "LC_NUMERIC", "LC_TIME", "LC_MONETARY",
  "USERPROFILE", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT"] as const;

export function commandEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of COMMAND_ENV_ALLOW) {
    const value = env[key];
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

/** Set in every command that AMC runs for an AI, so an `amc` in it knows that no person typed it (AGENT_ENV_MARKERS). */
export const STARTED_BY_AI = "AMC_STARTED_BY_AI";

/**
 * Set for every model-run shell: git and pagers print instead of paging, `git commit` without -m fails at once instead
 * of opening an editor that has no terminal (amend and rebase --continue keep their message), git never waits on
 * a credential prompt, and the command carries the mark of an AI. Not in commandEnv: the runtime child and ACP delegates
 * are not model shells.
 */
export const NON_INTERACTIVE_ENV: Readonly<Record<string, string>> =
  Object.freeze({ PAGER: "cat", GIT_PAGER: "cat", GIT_EDITOR: "true", GIT_TERMINAL_PROMPT: "0", [STARTED_BY_AI]: "1" });

export function dummyProviderKeyEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of PROVIDER_KEY_ENV_NAMES) {
    out[key] = "amc_dummy";
  }
  return out;
}

/**
 * AMC secrets the runtime child itself needs: it signs its evidence with the workspace key (the vault, or a PKCS#11 token
 * and its PIN) and reads AMC's credential store. The child is AMC, not a model command; its shells get an allow-listed
 * environment without these.
 */
const RUNTIME_CHILD_AMC_SECRETS: readonly string[] = ["AMC_VAULT_PASSPHRASE", "AMC_VAULT_PASSPHRASE_FILE", "AMC_CREDENTIALS_PASSPHRASE_FILE", "AMC_CREDENTIALS_STORE_KEY", "AMC_CREDENTIALS_FILE",
  "AMC_PKCS11_PIN", "AMC_PKCS11_PIN_FILE",
  "AMC_POSTGRES_URL_FILE", "AMC_PRIVACY_HASH_SALT"]; // its evidence store, and the salt its own trace hashes use

/** Dropped from a Studio CLI-bridge child: the vault unlock variables, the credential store's key and pointer and the HSM PIN. */
const BRIDGED_CLI_CHILD_DROPS: readonly string[] = ["AMC_VAULT_PASSPHRASE", "AMC_VAULT_PASSPHRASE_FILE", "AMC_CREDENTIALS_PASSPHRASE_FILE", "AMC_CREDENTIALS_STORE_KEY", "AMC_CREDENTIALS_FILE",
  "AMC_PKCS11_PIN", "AMC_PKCS11_PIN_FILE"];

/**
 * The environment of a child Studio spawns for a caller-supplied CLI command: the allow-listed base and AMC's non-secret
 * settings, plus the evidence-store pointer and hash salt so it reads Studio's store the same way, but no vault unlock,
 * credential store, HSM PIN, provider key or unrelated secret. The child has no terminal, so it cannot unlock the vault: a
 * command that signs is refused with the CLI's own signing refusal and must be run in a terminal.
 */
export function bridgedCliChildEnv(parent: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(runtimeChildEnv(parent, false)).filter(([key]) => !BRIDGED_CLI_CHILD_DROPS.includes(key)));
}

/**
 * The SDK child changes to its workspace. Anchor inherited home settings in the caller's cwd before that change.
 * This child is AMC itself: with `inheritAll` it keeps the names that open a person's password store, because it is the
 * one that asks the password program. No program that it starts for an AI gets them from it.
 */
export function runtimeChildEnv(parent: NodeJS.ProcessEnv, inheritAll = false): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = inheritAll ? { ...parent } : commandEnv(parent);
  if (!inheritAll) {
    for (const [key, value] of Object.entries(parent)) {
      if (key.startsWith("AMC_") && value !== undefined && (!isAmcSecretEnv(key) || RUNTIME_CHILD_AMC_SECRETS.includes(key))) env[key] = value;
    }
  }
  // The way out through a company's proxy. Commands of an AI (commandEnv) get none of it.
  Object.assign(env, networkNames(inheritAll ? env : parent));
  if (env.NODE_USE_ENV_PROXY === "1" && !env.NODE_OPTIONS?.includes(QUIET)) env.NODE_OPTIONS = [env.NODE_OPTIONS, QUIET].filter(Boolean).join(" ");
  if (env.NODE_TLS_REJECT_UNAUTHORIZED !== undefined) env.NODE_TLS_REJECT_UNAUTHORIZED = undefined;
  for (const key of ["HOME", "USERPROFILE", "AMC_HOME", "AMC_CONTROL_CHECKPOINT_DIR",
    "AMC_CREDENTIALS_FILE", "AMC_CREDENTIALS_PASSPHRASE_FILE", "AMC_VAULT_PASSPHRASE_FILE", "AMC_VAULT_REMEMBER_FILE"]) {
    const path = env[key]?.trim();
    if (path && !isAbsolute(path)) env[key] = resolve(path);
  }
  return env;
}
