import type { Entry } from "./nativeTaskEntry.js";
import { agentKeyName, agentKeys, AisUnreadable, placeOf, readAis, shownHost } from "../llm/workspaceAis.js";
import { companyKeyName } from "../llm/aiCompanies.js";
import { chosenCompany } from "../tools/companySearch.js";
import { onDeviceModel } from "../llm/providers/onDevice.js";
import { defaultCredentialRefFor } from "../llm/nativeRouteDefaults.js";
import { CHATGPT_ACCESS_REF } from "../llm/providers/chatgptTrialAdapter.js";
import { TRUST_WORKSPACE_ENV } from "../security/workspaceTrust.js";
import { controlCheckpointRoot } from "../lifecycle/controlCheckpointStorage.js";
import { networkNames } from "../net/companyNetwork.js";
import { valuesForChat } from "../sandbox/commandNames.js";
import { findToolDefinition, loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { opensPasswordStore, runtimeChildEnv } from "../utils/providerKeys.js";
import { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { KeyProgramError, programName, type PasswordProgram } from "../credentials/keyProgram.js";
import { patchCredentialsFile } from "../credentials/credentialsFileFormat.js";
import { CredentialsFilePermissionsError } from "../credentials/credentialsStoreErrors.js";
import { keyStoreWords, openCredentialDocument, writeCredentialDocument } from "../credentials/credentialsVault.js";
import { isCredentialValuePresent } from "../credentials/credentialValue.js";
import { STORE_KEY_ENV } from "../credentials/rememberedStoreKey.js";
import type { ChatMcp } from "../mcp/chatMcpRecord.js";
import { mcpKeysOf } from "../mcp/mcpRemove.js";
import { findScopedMcp, scopedMcpDirs } from "../mcp/mcpScopes.js";
import { chatProxyEnv } from "./firmProxy.js";
import { nativeTaskInputCapabilities } from "./nativeTaskInput.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { isTrialOnlyProvider, STUDIO_KEY_PROVIDERS, STUDIO_LOCAL_PROVIDERS, NativeTaskServiceError, type NativeTaskActor, type NativeTaskConfiguration, type NativeTaskKeys } from "./nativeTaskTypes.js";

/** Refuses an AI that this person cannot choose: the same for a new chat and for a chat that goes on with another AI. */
export function assertChosenAi(actor: NativeTaskActor, chosen: { readonly provider: NativeTaskDescriptor["provider"]; readonly model?: string | undefined;
  readonly tools: "none" | "workspace" | "web" }, reviewed = false): void {
  const { provider, model, tools } = chosen;
  if (actor.demo && (provider !== "stub" || tools !== "none")) throw new NativeTaskServiceError("SCOPE_REFUSED", 403, "The demo has only the stand-in model, without tools. Sign in to use an AI.");
  if (provider !== "stub" && (!model?.trim() || /[\x00-\x1f\x7f]/.test(model))) throw new NativeTaskServiceError("MODEL_REQUIRED", 400, "Choose a model for this AI, then try again.");
  if (provider === "stub" && model !== undefined) throw new NativeTaskServiceError("STUB_MODEL_UNUSED", 400, "The stand-in model has no other models to choose from. Leave the model out, then try again.");
  if (!reviewed && isTrialOnlyProvider(provider)) throw new NativeTaskServiceError("REVIEW_REQUIRED", 403, "Open the draft in A4 and review the example before using this AI.");
}

/** The place that counts for this AI, or the reason in words. */
function placeFor(workspace: string, provider: NativeTaskDescriptor["provider"]): ReturnType<typeof placeOf> {
  try { return placeOf(workspace, provider); }
  catch (error) { throw new NativeTaskServiceError(error instanceof AisUnreadable ? error.code : "AIS_UNREADABLE", 409, (error as Error).message); }
}
/** The name of the key for this AI: the one of the company, the one of the address that an owner named, or the one of this agent alone. */
export function operatorRef(workspace: string, provider: NativeTaskDescriptor["provider"], agentId?: string): string | null {
  if (provider === "chatgpt") return CHATGPT_ACCESS_REF;
  const local = (STUDIO_LOCAL_PROVIDERS as readonly string[]).includes(provider);
  if (!local && !(STUDIO_KEY_PROVIDERS as readonly string[]).includes(provider)) return null;
  const place = placeFor(workspace, provider);
  if (place === null || (place.keyName === null && !local && !place.own)) throw new NativeTaskServiceError("PROVIDER_DEFAULT", 409, "This provider has no approved default credential.");
  if (!place.own && local) return null;
  try { return agentKeyName(workspace, provider, agentId) ?? place.keyName; }
  catch (error) { throw new NativeTaskServiceError("AGENT_KEY", 409, (error as Error).message); }
}
/** The key of the company that searches for the agents here (src/tools/companySearch.ts), beside the key of the chat's own AI. Null: a server searches, or nothing does. */
function searchRef(workspace: string, agentId?: string): string | null {
  const company = chosenCompany(workspace);
  try { return company && (agentKeyName(workspace, company, agentId) ?? companyKeyName(company)); } catch { return null; } // the search itself says what is wrong with this key
}
/** Address and key together, to see whether a program that runs still has the ones that count. */
export function placeStamp(workspace: string, { provider, agentId }: Pick<NativeTaskDescriptor, "provider" | "agentId">): string {
  try { const place = placeOf(workspace, provider); return `${place?.baseUrl ?? ""} ${agentKeyName(workspace, provider, agentId) ?? place?.keyName ?? ""} ${JSON.stringify(readAis(workspace).file.ais.search)}`; } catch { return "unreadable"; }
}

/** The name of the key for a program that starts now. The entry keeps the place, so a change of the address starts the program again (nativeTaskWake.ts). */
export function placeForStart(workspace: string, entry: Entry): string | null {
  entry.place = placeStamp(workspace, entry.descriptor);
  return operatorRef(workspace, entry.descriptor.provider, entry.descriptor.agentId);
}
export function assertUsualPlace(offered: { readonly address?: string } | undefined): void {
  if (offered?.address) throw new NativeTaskServiceError("OTHER_ADDRESS", 409, `Questions for this AI go to ${offered.address} in this workspace. An example cannot use another address yet. Nothing was sent.`);
}

/** OP_CONNECT_HOST opens nothing alone: it says where the server of OP_CONNECT_TOKEN stands. */
const isOpener = (name: string): boolean => opensPasswordStore(name) || name === "OP_CONNECT_HOST";
/** Which of these names a password program needs, by its kind. AMC cannot know what an own command asks, so that one gets them all. */
const NEEDS: Readonly<Record<PasswordProgram, (opener: string) => boolean>> = {
  "1password": opener => opener.startsWith("OP_"), bitwarden: opener => opener === "BW_SESSION", own: () => true, pass: () => false, keychain: () => false
};

/** Configuration and runtime dispatch share one credential home, provider reference and environment allowlist. */
export function taskConnections(workspace: string, environment: NodeJS.ProcessEnv, paths: { amcHome: string; file: string }, queuedInputCap: () => number) {
  const inputCapabilities = (id: Parameters<typeof nativeTaskInputCapabilities>[0]) => ({ ...nativeTaskInputCapabilities(id),
    maxSerializedPartsBytes: Math.max(1, queuedInputCap() - 512) });
  function environmentOf(provider: NativeTaskDescriptor["provider"], agentId?: string): NodeJS.ProcessEnv {
    // Erase every ambient key before the fixed allowlist: this is also the credential store's environment, and an
    // inheritEnv SDK launch would otherwise merge them back.
    const env: NodeJS.ProcessEnv = Object.fromEntries(Object.keys(process.env).map(key => [key, undefined]));
    const permitted = ["HOME", "USERPROFILE", "SystemRoot", "WINDIR", "PATH", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL",
      "AMC_VAULT_PASSPHRASE", "AMC_VAULT_PASSPHRASE_FILE", "AMC_CREDENTIALS_PASSPHRASE_FILE", STORE_KEY_ENV, "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_CONTROL_CHECKPOINT_DIR",
      // The chat reads nothing there (AMC_VAULT_REMEMBER below). Its fence closes this file for every command (src/sandbox/shellSecretPaths.ts).
      "AMC_VAULT_REMEMBER_FILE",
      // Where a password program finds the person's own store (src/credentials/keyProgram.ts). These names open nothing.
      "BITWARDENCLI_APPDATA_DIR", "OP_ACCOUNT", "PASSWORD_STORE_DIR", "GNUPGHOME",
      // SH-SANDBOX-07: the operator's workspace-trust consent at Studio start; the child records it in the AMC home below.
      TRUST_WORKSPACE_ENV];
    const ref = operatorRef(workspace, provider, agentId), search = searchRef(workspace, agentId);
    if (ref && provider !== "chatgpt") permitted.push(ref);
    if (search !== null) permitted.push(search);
    for (const name of permitted) if (environment[name] !== undefined) env[name] = environment[name];
    env.AMC_HOME = paths.amcHome; env.AMC_CREDENTIALS_FILE = paths.file; env.AMC_VAULT_REMEMBER = "0";
    // As they are now: an owner may have saved a certificate after Studio started.
    Object.assign(env, networkNames(process.env));
    const checkpoints = controlCheckpointRoot(environment.AMC_HOME?.trim() || environment.AMC_CONTROL_CHECKPOINT_DIR?.trim() ? environment : process.env, workspace);
    if (!env.AMC_CONTROL_CHECKPOINT_DIR?.trim() && controlCheckpointRoot(env) !== checkpoints) env.AMC_CONTROL_CHECKPOINT_DIR = checkpoints;
    // The certificate stands in `env` already, as it is now. `environment` holds the one of Studio's start.
    const { NODE_EXTRA_CA_CERTS: _atStart, ...proxy } = chatProxyEnv(workspace, environment, chosenCompany(workspace) ?? provider);
    return runtimeChildEnv({ ...env, ...proxy }, true);
  }
  /**
   * The environment of the program of a chat. That program asks the password programs itself, so it gets the names that open
   * their stores: for the kinds that a key of this chat comes from, and for no other. No command of an AI gets them from it.
   * `mcp`: the tool programs in the signed record of this chat, because a key of theirs can come from a password program too.
   */
  function childEnvironment(provider: NativeTaskDescriptor["provider"], agentId?: string, mcp: ChatMcp = []): NodeJS.ProcessEnv {
    const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace), signed = !signatureValid || config === null ? undefined : findToolDefinition(config, "bash")?.nativeSandbox?.environmentNames;
    // What an owner lets commands have goes along under one name of AMC, so no other program of an AI gets it.
    const env = { ...environmentOf(provider, agentId), ...valuesForChat(signed, environment) }, openers = Object.keys(environment).filter(name => environment[name] !== undefined && isOpener(name));
    if (openers.length === 0) return env;
    const kinds = programsOf(env, provider, agentId, mcp);
    return { ...env, ...Object.fromEntries(openers.filter(name => kinds.some(kind => NEEDS[kind](name))).map(name => [name, environment[name]])) };
  }
  /** The kinds of password program that the keys of this chat come from: the key of its AI, the one that pays its searches, and those of its tool programs. Where AMC cannot look, it counts none. */
  function programsOf(env: NodeJS.ProcessEnv, provider: NativeTaskDescriptor["provider"], agentId: string | undefined, mcp: ChatMcp): readonly PasswordProgram[] {
    try {
      const store = openKeyStore(env); // With the environment of the chat, where a key goes first, as it will there.
      try {
        const ofAi = provider === "chatgpt" ? null : operatorRef(workspace, provider, agentId), dirs = scopedMcpDirs(workspace, paths.amcHome);
        const ofTools = mcp.flatMap(({ id, sha256 }) => { const saved = findScopedMcp(workspace, id, dirs); return saved.sha256 === sha256 && saved.here === "allowed" ? mcpKeysOf(saved) : []; });
        const ofSearch = searchRef(workspace, agentId);
        return [...(ofAi === null ? [] : [ofAi]), ...(ofSearch === null ? [] : [ofSearch]), ...ofTools].flatMap(name => store.program(credentialRef(name))?.from ?? []);
      } finally { void store.close(); }
    } catch { return []; }
  }
  /** Only each company's own environment variable stands above the key store's file, and the one of a key that an agent has for itself. */
  function keyEnvironment(): NodeJS.ProcessEnv {
    const env = environmentOf("stub");
    for (const id of STUDIO_KEY_PROVIDERS) {
      const ref = operatorRef(workspace, id);
      if (ref !== null) env[ref] = environmentOf(id)[ref];
    }
    for (const { keyName } of agentKeys(workspace)) env[keyName] = environment[keyName];
    return env;
  }
  /** The key of this AI for this agent, or why it does not count any more. */
  function refFor(provider: NativeTaskDescriptor["provider"], agentId: string | undefined): { ref: string | null; problem?: string } {
    try { return { ref: operatorRef(workspace, provider, agentId) }; }
    catch (error) { if (error instanceof NativeTaskServiceError && error.code === "AGENT_KEY") return { ref: "", problem: error.message }; throw error; }
  }
  /** The encrypted key store Studio and its chats share. It reads no file of the folder, and knows the folder for the look before a password program starts. */
  const openKeyStore = (env = keyEnvironment()): LocalCredentialsService =>
    new LocalCredentialsService({ homeDir: paths.amcHome, path: paths.file, env, projectDir: null, includeDotenv: false, watch: false, workspace });
  /** Read afresh each time, so a key saved a moment ago already counts. A store that stays closed never stops the page. */
  async function describeKeys(agentId?: string): Promise<NativeTaskKeys> {
    let store: LocalCredentialsService | null = null, closed: NativeTaskKeys["closed"] = null, env: NodeJS.ProcessEnv;
    try { env = keyEnvironment(); } catch (error) {
      // AMC cannot know where questions go. Every company stands there without a key, with the reason.
      if (!(error instanceof NativeTaskServiceError)) throw error;
      return { closed: { words: error.message }, keys: STUDIO_KEY_PROVIDERS.map(id => ({ id, ref: defaultCredentialRefFor(id, undefined)!, configured: null, source: null })) };
    }
    try {
      store = openKeyStore(env);
      store.assertPassphrase();
    } catch (error) { closed = { words: keyStoreWords(error), ...(error instanceof CredentialsFilePermissionsError ? { exposed: error } : {}) }; }
    try {
      return { closed, keys: STUDIO_KEY_PROVIDERS.map(id => {
        const address = shownHost(workspace, id), { ref, problem } = refFor(id, agentId), at = address === undefined ? {} : { address };
        // A program on this computer that speaks this company's way and wants no key: nothing is missing, and there is no name.
        if (problem !== undefined) return { id, ref: "", configured: false, source: null, problem, ...at };
        if (ref === null) return { id, ref: "", configured: true, source: null, ...at };
        const inEnvironment = isCredentialValuePresent(env[ref]);
        const { configured, source } = store?.describe(credentialRef(ref)) ?? { configured: inEnvironment || null, source: inEnvironment ? "env" : null };
        // Its own key is gone. The usual one does not take its place, so the words say which key and where it goes in.
        const gone = configured === false && agentId !== undefined && ref !== operatorRef(workspace, id)
          ? { problem: `This agent has a key of its own, ${ref}, and it is not saved any more. An owner puts it in again on the page of the agent. The usual key is not used.` } : {};
        return { id, ref, configured, source: source === "env" || source === "file" ? source : null, ...asked(store, ref), ...gone, ...at };
      }) };
    } finally { await store?.close(); }
  }
  /** Which password program holds this key, by its name. */
  function asked(store: LocalCredentialsService | null, ref: string): { asks?: string } {
    try { const program = store?.program(credentialRef(ref)) ?? null; return program === null ? {} : { asks: programName(program) }; }
    catch (error) { if (error instanceof KeyProgramError) return { asks: "a password program" }; throw error; }
  }
  /** Why a chat cannot have its key: none is saved, or this workspace cannot open the store. */
  async function keyRefusal({ provider, agentId }: Pick<NativeTaskDescriptor, "provider" | "agentId">): Promise<NativeTaskServiceError> {
    const { closed, keys } = await describeKeys(agentId), problem = keys.find(({ id }) => id === provider)?.problem;
    if (problem !== undefined) return new NativeTaskServiceError("AGENT_KEY", 409, problem);
    return closed ? new NativeTaskServiceError("CREDENTIAL_LOCKED", 409, closed.words)
      : new NativeTaskServiceError("CREDENTIAL_MISSING", 409, "AMC has no key for this AI company. Add the key, then try again.");
  }
  async function describeProviders({ demo, plan, agentId }: { demo: boolean; plan?: import("./nativePlanChat.js").PersonalPlan | undefined; agentId?: string }) {
    const providers: NativeTaskConfiguration["providers"][number][] = [{ id: "stub", local: true, model: "fixed", credential: null, input: inputCapabilities("stub") }];
    if (!demo) {
      const { closed, keys } = await describeKeys(agentId);
      // The keys count as exposed until the person puts the rights right: no chat starts, not even one that needs no key.
      if (closed?.exposed) throw closed.exposed;
      for (const { id, ref, configured, source, address, problem } of keys)
        providers.push({ id, local: false, model: "required", input: inputCapabilities(id), credential: { ref, configured: configured === true, source, ...(problem === undefined ? {} : { problem }) }, ...(address === undefined ? {} : { address }) });
    }
    // A local model server on the Studio host: no credential, but the operator still names the model; nothing is probed here.
    if (!demo) for (const id of STUDIO_LOCAL_PROVIDERS) {
      const address = shownHost(workspace, id);
      providers.push({ id, local: true, model: "required", credential: null, input: inputCapabilities(id), ...(address === undefined ? {} : { address }) });
    }
    const device = !demo && plan ? onDeviceModel() : null;
    if (device) providers.push({ id: "ondevice", local: true, tools: false, credential: null, model: "fixed",
      input: inputCapabilities("ondevice"), models: [{ id: device, name: "Small AI on this Mac" }] });
    if (!demo && plan && await plan.signedIn()) {
      const models = plan.models?.();
      providers.push({ id: "chatgpt", local: false, plan: true, tools: false, credential: null, model: "required",
        input: inputCapabilities("chatgpt"), ...(models ? { models } : {}) });
    }
    return providers;
  }
  // modify holds the existing cross-process lock and reloads the file. It supports setting
  // a value only, so a conditional deletion uses the same encrypted document writer here.
  async function removeChatKey(name: string, check: (current: string | null) => void): Promise<void> {
    const env = keyEnvironment(), store = openKeyStore(env);
    try {
      await store.modify(credentialRef(name), async current => {
        check(current);
        const doc = openCredentialDocument(store.paths, env);
        const patch = patchCredentialsFile({ path: store.paths.file, raw: doc.text, name, value: null });
        if (patch.changed) writeCredentialDocument(store.paths, patch.text, env, doc.digest);
        return { result: undefined };
      });
    } finally { await store.close(); }
  }
  return { describeProviders, removeChatKey, childEnvironment, openKeyStore: () => openKeyStore(), describeKeys, keyRefusal };
}
