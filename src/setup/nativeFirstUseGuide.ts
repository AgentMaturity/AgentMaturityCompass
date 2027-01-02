import { statSync } from "node:fs";
import { resolveAgentId } from "../fleet/paths.js";
import { join, resolve } from "node:path";
import { credentialRef } from "../credentials/credentialRef.js";
import type { CredentialDescription } from "../credentials/credentialSources.js";
import { CredentialsFileParseError, CredentialsFilePermissionsError } from "../credentials/credentialsStoreErrors.js";
import { CredentialVaultLockedError } from "../credentials/credentialsVault.js";
import { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { projectEnvAdmitted, skippedProjectEnvWords } from "../security/workspaceTrust.js";
import { STUB_PROVIDER_MODEL } from "../agent/stubProvider.js";
import { OLLAMA_DEFAULT_BASE_URL } from "../llm/providers/ollamaContract.js";
import { credentialOptionalOrigin, OPENAI_COMPATIBLE_ROUTES, openaiCompatibleRouteFor } from "../llm/providers/openaiCompatibleRoutes.js";
import { AI_COMPANIES, keyOfAnotherCompany } from "../llm/aiCompanies.js";
import { defaultCredentialRefFor, nativeRouteDefaults } from "../llm/nativeRouteDefaults.js";
import { agentKeys, type AiPlace, type AisUnreadable, hostOf, keyAtOwnAddress, keyForAgent, ownPlace } from "../llm/workspaceAis.js";
import { aiName } from "../you/aboutYouCompanies.js";

const COMPATIBLE = OPENAI_COMPATIBLE_ROUTES.map(route => route.providerId);
/** Every provider the native CLI/ACP route inventory admits (see cli-agent-options.ts), in the order the guide offers them. */
export const NATIVE_FIRST_USE_PROVIDERS: readonly string[] = Object.freeze(["openai", "openai-responses", "anthropic", "deepseek", "gemini", "gemini-audio", "ollama", ...COMPATIBLE, "stub"]);
export type NativeFirstUseProvider = string;
export const NATIVE_FIRST_USE_PROVIDER_LIST = `openai (Chat Completions), openai-responses, anthropic, deepseek, gemini, gemini-audio, ollama (local model server), ${COMPATIBLE.join(", ")} (OpenAI-compatible), or stub`;
/** The AIs that a chat can use, by the names that a person knows. */
export const chatAiNames = (): string => [...new Set(NATIVE_FIRST_USE_PROVIDERS.filter(id => id !== "stub").map(aiName))].join(", ");
/** The company as a person writes it: AMC's own name for it, the name of its AI, or the name of the company, also as "LM-Studio" or "lm studio". Null: AMC does not know it. */
export function companyNamed(written: string): string | null {
  const bare = (name: string): string => name.toLowerCase().replace(/[-_.\s]/g, ""), word = bare(written), all = NATIVE_FIRST_USE_PROVIDERS.filter(id => id !== "stub");
  return all.find(id => bare(id) === word) ?? all.find(id => bare(aiName(id)) === word) ?? AI_COMPANIES.find(({ name }) => bare(name) === word)?.id ?? null;
}
function isNativeFirstUseProvider(value: string): value is NativeFirstUseProvider {
  return NATIVE_FIRST_USE_PROVIDERS.includes(value);
}
/** The origin a route will call: the override, else the provider's documented default (null: the operator must name one). */
function effectiveOrigin(provider: string, baseUrl: string | null): string | null {
  return baseUrl ?? (provider === "ollama" ? OLLAMA_DEFAULT_BASE_URL : nativeRouteDefaults(provider)?.defaultBaseUrl ?? null);
}
/** Ollama, and an OpenAI-compatible local server on a plain-http loopback origin, need no credential reference. */
function credentialOptional(provider: string, origin: string | null): boolean {
  return provider === "stub" || provider === "ollama" || (openaiCompatibleRouteFor(provider) !== null && origin !== null && credentialOptionalOrigin(origin));
}
export function choiceLabel(provider: string): string {
  if (provider === "stub") return "Local recording demonstration (no model answer)";
  if (provider === "ollama") return "ollama: real task with a local model server (no credential reference; supply --credential only for an authenticated origin)";
  const compat = openaiCompatibleRouteFor(provider);
  if (compat !== null && compat.defaultBaseUrl === null) return `${provider}: real task on your ${compat.displayName} resource (--base-url and --credential required)`;
  if (compat !== null && credentialOptionalOrigin(compat.defaultBaseUrl ?? "")) return `${provider}: real task with a local ${compat.displayName.replace(/ \(local\)$/, "").replace(/ server$/, "")} server (no credential reference on loopback)`;
  return `${provider === "openai" ? "openai (Chat Completions)" : provider}: real task with your model and credential reference`;
}
export interface NativeFirstUseOptions {
  readonly workspace: string;
  readonly agentId?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly baseUrl?: string;
  readonly credential?: string;
  readonly credentialsHome?: string;
  readonly credentialsFile?: string;
  /** Explicit fixture boundaries; the CLI uses the runtime's default layers. */
  readonly env?: NodeJS.ProcessEnv;
  readonly userEnvPath?: string;
}
export interface NativeGuideAction {
  readonly cwd: string;
  /** Executable followed by arguments. Never executed by the guide. */
  readonly argv: readonly string[];
}
export interface NativeFirstUseGuide {
  readonly schemaVersion: "2026-09-08";
  readonly status: "choose-provider" | "needs-setup" | "needs-model" | "needs-credential" | "blocked" | "ready";
  readonly code: string;
  readonly message: string;
  readonly agentId: string;
  readonly provider: NativeFirstUseProvider | null;
  readonly model: string | null;
  readonly baseUrl: string | null;
  readonly credential: ({ readonly ref: string } & CredentialDescription) | null;
  readonly workspace: { readonly path: string; readonly directoryPresent: boolean | null; readonly configPresent: boolean | null };
  readonly choices: readonly { readonly provider: NativeFirstUseProvider; readonly label: string; readonly action: NativeGuideAction }[];
  readonly nextAction: NativeGuideAction | null;
  readonly recheck: NativeGuideAction | null;
  readonly boundary: string;
}

const BOUNDARY = "Local inspection only. No provider authentication, model access, signing, or task completion has been tested. The selected agent is pinned in native task commands; existing signed policy and budgets still apply.";
const TASK = "Draft three acceptance tests for a CLI that imports JSONL, rejects malformed records, and reports partial failures.";

/** A POSIX shell display, with argv retained separately for other shells. */
export function renderNativeGuideCommand(action: NativeGuideAction): string {
  return action.argv.map(arg => /^[A-Za-z0-9_./:=@+-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, "'\\''")}'`).join(" ");
}

/**
 * Smoke L-2: the evidence-verification command in the form that works. Without an operator pin the verdict is
 * UNANCHORED and exits 1, so unless AMC_EXPECTED_MONITOR_FINGERPRINT is set the hint carries --expect-monitor and the
 * documented way to obtain it (docs/EVIDENCE_TRUST.md). The fingerprint is never read from the workspace here.
 */
export function renderNativeVerifyHint(cwd: string, sessionId: string): string {
  const command = renderNativeGuideCommand({ cwd, argv: ["amc", "agent-loop", "verify", sessionId] });
  return process.env.AMC_EXPECTED_MONITOR_FINGERPRINT?.trim() ? command
    : `${command} --expect-monitor <monitor sha256>\n  (<monitor sha256>: shasum -a 256 .amc/keys/monitor_ed25519.pub, recorded outside this workspace when it was created; or set AMC_EXPECTED_MONITOR_FINGERPRINT or a trust list)`;
}

function pathKind(path: string): "missing" | "directory" | "file" | "other" {
  try {
    const stats = statSync(path);
    return stats.isDirectory() ? "directory" : stats.isFile() ? "file" : "other";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw error;
  }
}

/** Reads path presence and credential metadata only; never opens an AMC session. */
export async function inspectNativeFirstUse(options: NativeFirstUseOptions): Promise<NativeFirstUseGuide> {
  const cwd = resolve(options.workspace);
  let baseUrl: string | null = null;
  let endpointError = false;
  // OpenAI-compatible bases may carry a path (Groq `/openai`, Azure `/openai`): the adapter appends `/v1/chat/completions`.
  const pathAllowed = options.provider !== undefined && openaiCompatibleRouteFor(options.provider) !== null;
  if (options.baseUrl !== undefined) {
    try {
      const url = new URL(options.baseUrl);
      if (/[\x00-\x20\x7f]/.test(options.baseUrl) || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || (!pathAllowed && url.pathname !== "/")) throw new Error("invalid origin");
      baseUrl = `${url.origin}${url.pathname}`.replace(/\/+$/, "");
    } catch { endpointError = true; }
  }
  const endpointArgs = baseUrl === null ? [] : ["--base-url", baseUrl];
  let agentId = "default";
  let identityError = false;
  try { agentId = resolveAgentId(cwd, options.agentId); } catch { identityError = true; }
  const action = (...argv: string[]): NativeGuideAction => ({ cwd, argv });
  const nativeAction = (...argv: string[]): NativeGuideAction => action("amc", "--agent", agentId, "agent-loop", ...argv);
  const homeArgs = options.credentialsHome === undefined ? [] : ["--credentials-home", options.credentialsHome];
  const overrides = [...homeArgs,
    ...(options.credentialsFile === undefined ? [] : ["--credentials-file", options.credentialsFile])];
  let result: NativeFirstUseGuide = {
    schemaVersion: "2026-09-08", status: "choose-provider", code: "PROVIDER_REQUIRED",
    message: "Choose a provider for a real task, or choose the local recording demonstration.",
    agentId, provider: null, model: null, baseUrl, credential: null,
    workspace: { path: cwd, directoryPresent: null, configPresent: null },
    choices: [],
    nextAction: null, recheck: null, boundary: BOUNDARY
  };
  const finish = (status: NativeFirstUseGuide["status"], code: string, message: string, nextAction: NativeGuideAction | null = null): NativeFirstUseGuide =>
    ({ ...result, status, code, message, nextAction });
  if (endpointError || identityError) result = { ...result, choices: [] };
  if (endpointError) return finish("blocked", "PROVIDER_ORIGIN_INVALID", "Use an HTTP(S) server origin without a path, query, fragment or embedded credentials. Set secrets through a credential reference.");
  if (identityError) return finish("blocked", "AGENT_SELECTION_INVALID", "Could not read a valid selected agent. Inspect --agent, AMC_AGENT_ID and .amc/current-agent before continuing.");
  if (options.provider !== undefined && !isNativeFirstUseProvider(options.provider)) {
    return finish("blocked", "PROVIDER_UNSUPPORTED", `Choose ${NATIVE_FIRST_USE_PROVIDER_LIST} with --provider.`);
  }
  // Terminal control characters cannot form useful copyable model/path inputs.
  if ([options.model, options.credentialsHome, options.credentialsFile, cwd].some(value => value !== undefined && /[\x00-\x1f\x7f]/.test(value))) {
    return finish("blocked", "ARGUMENT_INVALID", "Model and path arguments must not contain control characters.");
  }
  let requestedRef: ReturnType<typeof credentialRef> | undefined;
  try {
    if (options.provider !== "stub" && options.credential !== undefined) requestedRef = credentialRef(options.credential);
  } catch {
    return finish("blocked", "AMC_CREDENTIAL_REF_INVALID", "Use a credential reference name, such as OPENAI_API_KEY; never pass a key value.");
  }
  if (options.provider === undefined) return {
    ...result,
    choices: NATIVE_FIRST_USE_PROVIDERS.map(provider => ({
      provider,
      label: choiceLabel(provider),
      // Choosing a provider must not discard setup already supplied. A deliberate
      // stub choice keeps local paths but does not inherit unused live-route data.
      action: nativeAction("guide", "--provider", provider, ...(provider === "stub" ? [] : [
        ...endpointArgs, ...(options.model?.trim() ? ["--model", options.model] : []),
        ...(requestedRef === undefined ? [] : ["--credential", requestedRef])
      ]), ...overrides)
    }))
  };
  const provider = options.provider as NativeFirstUseProvider;
  // An owner may have given this company another address, with a key of its own. Both count together (src/llm/workspaceAis.ts).
  let own: AiPlace | null = null;
  if (provider !== "stub") {
    try { own = ownPlace(cwd, provider); } catch (error) { return finish("blocked", (error as AisUnreadable).code, (error as AisUnreadable).message); }
    if (own !== null && baseUrl !== null && baseUrl !== own.baseUrl) return finish("blocked", "OTHER_ADDRESS", `Questions for ${provider} go to ${hostOf(own)} in this workspace. Leave out --base-url.`);
    if (own !== null && requestedRef !== undefined && requestedRef !== own.keyName && !agentKeys(cwd).some(one => one.keyName === requestedRef && one.baseUrl === own!.baseUrl)) return finish("blocked", "OTHER_ADDRESS", keyAtOwnAddress(own));
  }
  // The run's own rule: a default reference goes only to the provider's own origin, never to an --base-url override.
  // ollama keeps an explicit reference only for an operator-configured authenticated origin; it is never assumed.
  const defaultRef = own === null ? defaultCredentialRefFor(provider, baseUrl ?? undefined) : own.keyName;
  let ref = provider === "stub" ? null : requestedRef ?? (defaultRef === null ? null : credentialRef(defaultRef));
  if (provider === "stub" && (options.baseUrl !== undefined || options.credential !== undefined || (options.model !== undefined && options.model !== STUB_PROVIDER_MODEL))) {
    return finish("blocked", "STUB_OPTIONS_UNUSED", `The local demonstration uses ${STUB_PROVIDER_MODEL} without a credential reference. Omit --base-url, --credential and --model.`);
  }
  const origin = own?.baseUrl ?? effectiveOrigin(provider, baseUrl);
  if (ref !== null && origin !== null) {
    try { ref = credentialRef(keyForAgent(cwd, agentId, { providerId: provider, baseUrl: origin, credentialRef: ref })!); }
    catch (error) { return finish("blocked", "AGENT_KEY", (error as Error).message); }
  }
  const model = provider === "stub" ? STUB_PROVIDER_MODEL : options.model?.trim() ? options.model : null;
  result = { ...result, provider, model, choices: [], recheck: nativeAction("guide", "--provider", provider, ...endpointArgs,
    ...(model === null ? [] : ["--model", model]), ...(ref === null ? [] : ["--credential", ref]), ...overrides) };
  if (provider !== "stub" && origin === null) {
    return finish("blocked", "PROVIDER_ORIGIN_REQUIRED", `${provider} has no default origin: rerun with --base-url (Azure OpenAI: https://<resource>.openai.azure.com/openai) and --credential <reference>.`);
  }
  if (ref === null && !credentialOptional(provider, origin)) {
    const usual = nativeRouteDefaults(provider);
    return finish("blocked", "CREDENTIAL_REF_REQUIRED", usual?.defaultCredentialRef && usual.defaultBaseUrl
      ? `${provider} uses its default reference ${usual.defaultCredentialRef} only against its own origin (${usual.defaultBaseUrl}). Name the reference for ${origin} explicitly with --credential.`
      : `${provider} has no default credential reference for ${origin}; rerun with --credential <reference>.`);
  }
  const foreign = requestedRef === undefined || provider === "stub" || own !== null ? null : keyOfAnotherCompany(provider, baseUrl ?? undefined, requestedRef);
  if (foreign !== null) return finish("blocked", "CREDENTIAL_OF_ANOTHER_COMPANY", foreign);
  let store: LocalCredentialsService | undefined;
  try {
    const directory = pathKind(join(cwd, ".amc"));
    const config = directory === "directory" ? pathKind(join(cwd, ".amc", "amc.config.yaml")) : "missing";
    result = { ...result, workspace: { path: cwd, directoryPresent: directory === "directory", configPresent: config === "file" } };
    if (directory === "missing") return finish("needs-setup", "WORKSPACE_MISSING", "Initialize this workspace explicitly, then rerun the guide. This is a setup recommendation; the guide has created nothing.", action("amc", "init", "--minimal"));
    if (directory !== "directory" || config !== "file") return finish("blocked", "WORKSPACE_INCOMPLETE", "The existing .amc path lacks the expected directory or config file. Inspect it before changing setup; the guide will not overwrite it.", action("amc", "doctor"));
    store = new LocalCredentialsService({
      watch: false, projectDir: cwd, projectEnvAdmitted, needs: [ref],
      ...(options.credentialsHome === undefined ? {} : { homeDir: options.credentialsHome }),
      ...(options.credentialsFile === undefined ? {} : { path: options.credentialsFile }),
      ...(options.env === undefined ? {} : { env: options.env }),
      ...(options.userEnvPath === undefined ? {} : { userEnvPath: options.userEnvPath })
    });
    if (ref !== null) result = { ...result, credential: { ref, ...store.describe(ref) } };
    if (model === null) {
      // The rerun line carries --model, with MODEL standing for the name the person picks (QA M-08).
      result = { ...result, recheck: result.recheck === null ? null : { ...result.recheck, argv: [...result.recheck.argv, "--model", "MODEL"] } };
      return finish("needs-model", "MODEL_REQUIRED", provider === "ollama"
        ? "Choose a model: ollama list shows the ones on this machine (ollama pull <name> adds one). Rerun the guide with MODEL replaced by that name. No model default is implied."
        : "Choose a model ID you can access and rerun the guide with MODEL replaced by it. No model default or remote access check is implied.");
    }
    // Pin the exact inspected file in both actions. The same project and user
    // .env layers still apply, and environment values still have precedence.
    const file = store.paths.file;
    const home = options.credentialsHome === undefined ? [] : ["--home", options.credentialsHome];
    const skipped = skippedProjectEnvWords(store); // HL-24: say so when the folder's .env was not read
    if (result.credential?.configured === false) return finish("needs-credential", "CREDENTIAL_MISSING", `${SET_CREDENTIAL_WORDS}${skipped === null ? "" : ` ${skipped}`}`, action("amc", "credentials", "set", ref!, ...home, "--file", file, "--project-dir", cwd));
    return finish("ready", "LOCAL_CONFIGURATION_PRESENT", provider === "stub"
      ? "Run a local recording demonstration. Its canned response is not a real model answer."
      : provider === "ollama" || ref === null
        ? `Local setup markers are present. Run this bounded task against your local model server (${origin}); the server must be running with the model ${provider === "ollama" ? "pulled" : "loaded"}, and no credential is used${ref === null ? "" : " beyond the supplied reference"}. Provider errors remain possible.`
        : "Local setup markers and credential metadata are present. Run this bounded task to request a real model answer; provider errors remain possible.",
    nativeAction("run", provider === "stub" ? "Check recording with a local demonstration." : TASK,
      "--provider", provider, ...endpointArgs, "--model", model, ...(ref === null ? [] : ["--credential", ref]),
      ...homeArgs, "--credentials-file", file, "--tools", provider === "stub" ? "echo" : "none", "--max-steps", provider === "stub" ? "2" : "1", "--max-tokens", "512"));
  } catch (error) {
    if (error instanceof CredentialsFilePermissionsError) return finish("blocked", error.code,
      `The credentials ${error.kind} permissions allow other users access. Review the exposure and restrict permissions, then rerun the guide.`,
      action("chmod", error.kind === "file" ? "600" : "700", error.path));
    if (error instanceof CredentialsFileParseError) return finish("blocked", error.code,
      `Repair the credentials file ${JSON.stringify(error.path)}${error.position ? ` at line ${error.position.line}, column ${error.position.column}` : ""}, then rerun the guide. File content is withheld.`);
    if (error instanceof CredentialVaultLockedError) return finish("blocked", "CREDENTIAL_LOCKED", error.message);
    return finish("blocked", "LOCAL_INSPECTION_FAILED", "Could not read local setup. Check workspace and credential-file access, then rerun the guide.");
  } finally {
    if (store !== undefined) await store.close();
  }
}

const SET_CREDENTIAL_WORDS = "Set the reference using the masked terminal prompt (or stdin), then rerun the guide. Never add the key value to the command.";

/**
 * Smoke L-1: when the selected credential reference is not configured, the guide's own fix (the reference and its masked
 * `amc credentials set` command) so a run can refuse before opening a session; otherwise null.
 */
export async function missingCredentialGuidance(options: NativeFirstUseOptions): Promise<string | null> {
  try {
    const guide = await inspectNativeFirstUse(options);
    if (guide.code === "AGENT_KEY" || guide.code === "CREDENTIAL_LOCKED") return guide.message;
    if (guide.status !== "needs-credential" || guide.credential === null || guide.nextAction === null) return null;
    const ref = guide.credential.ref;
    const skipped = guide.message.slice(SET_CREDENTIAL_WORDS.length).trim(); // HL-24: the skipped-.env sentence, if any
    return `MISSING_CREDENTIAL: credential reference ${ref} for provider ${guide.provider} is not configured; no session was opened. `
      + `Set ${ref} in the environment, or store it with the masked prompt (POSIX shell, in ${JSON.stringify(guide.nextAction.cwd)}):\n  ${renderNativeGuideCommand(guide.nextAction)}`
      + (skipped === "" ? "" : `\n${skipped}`);
  } catch {
    return null; // The runtime still refuses an unresolvable reference with its recorded MISSING_CREDENTIAL.
  }
}

export function renderNativeFirstUseGuide(guide: NativeFirstUseGuide): string {
  const lines = [`Native first task · agent ${guide.agentId}`, "", guide.message, "", guide.boundary];
  if (guide.baseUrl !== null) lines.push(`Provider origin: ${guide.baseUrl} (not contacted by this guide).`);
  if (guide.credential !== null) lines.push(`Credential reference ${guide.credential.ref}: ${guide.credential.configured ? `configured in ${guide.credential.source}` : "not configured"}.`);
  for (const choice of guide.choices) lines.push("", choice.label, `  ${renderNativeGuideCommand(choice.action)}`);
  if (guide.nextAction !== null) lines.push("", `Next action (POSIX shell, in ${JSON.stringify(guide.nextAction.cwd)}):`, `  ${renderNativeGuideCommand(guide.nextAction)}`);
  if (guide.recheck !== null && guide.status !== "ready") lines.push("", "After addressing the requirement, rerun:", `  ${renderNativeGuideCommand(guide.recheck)}`);
  lines.push("", "Use --json for structured argv and local inspection status.");
  return lines.join("\n");
}
