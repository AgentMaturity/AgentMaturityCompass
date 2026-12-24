import { defaultCredentialRefFor } from "../llm/nativeRouteDefaults.js";
import { onDeviceModel } from "../llm/providers/onDevice.js";
import { CHATGPT_ACCESS_REF } from "../llm/providers/chatgptTrialAdapter.js";
import { TRUST_WORKSPACE_ENV } from "../security/workspaceTrust.js";
import { controlCheckpointRoot } from "../lifecycle/controlCheckpointStorage.js";
import { networkNames } from "../net/companyNetwork.js";
import { runtimeChildEnv } from "../utils/providerKeys.js";
import { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { patchCredentialsFile } from "../credentials/credentialsFileFormat.js";
import { CredentialsFilePermissionsError } from "../credentials/credentialsStoreErrors.js";
import { keyStoreWords, openCredentialDocument, writeCredentialDocument } from "../credentials/credentialsVault.js";
import { isCredentialValuePresent } from "../credentials/credentialValue.js";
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

export function operatorRef(provider: NativeTaskDescriptor["provider"]): string | null {
  if (provider === "chatgpt") return CHATGPT_ACCESS_REF;
  if (!(STUDIO_KEY_PROVIDERS as readonly string[]).includes(provider)) return null;
  const ref = defaultCredentialRefFor(provider, undefined);
  if (!ref) throw new NativeTaskServiceError("PROVIDER_DEFAULT", 409, "This provider has no approved default credential.");
  return ref;
}

/** Configuration and runtime dispatch share one credential home, provider reference and environment allowlist. */
export function taskConnections(workspace: string, environment: NodeJS.ProcessEnv, paths: { amcHome: string; file: string }, queuedInputCap: () => number) {
  const inputCapabilities = (id: Parameters<typeof nativeTaskInputCapabilities>[0]) => ({ ...nativeTaskInputCapabilities(id),
    maxSerializedPartsBytes: Math.max(1, queuedInputCap() - 512) });
  function childEnvironment(provider: NativeTaskDescriptor["provider"]): NodeJS.ProcessEnv {
    // Erase every ambient key before the fixed allowlist: this is also the credential store's environment, and an
    // inheritEnv SDK launch would otherwise merge them back.
    const env: NodeJS.ProcessEnv = Object.fromEntries(Object.keys(process.env).map(key => [key, undefined]));
    const permitted = ["HOME", "USERPROFILE", "SystemRoot", "WINDIR", "PATH", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL",
      "AMC_VAULT_PASSPHRASE", "AMC_VAULT_PASSPHRASE_FILE", "AMC_CREDENTIALS_PASSPHRASE_FILE", "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_CONTROL_CHECKPOINT_DIR",
      // SH-SANDBOX-07: the operator's workspace-trust consent at Studio start; the child records it in the AMC home below.
      TRUST_WORKSPACE_ENV];
    const ref = operatorRef(provider);
    if (ref && provider !== "chatgpt") permitted.push(ref);
    for (const name of permitted) if (environment[name] !== undefined) env[name] = environment[name];
    env.AMC_HOME = paths.amcHome; env.AMC_CREDENTIALS_FILE = paths.file; env.AMC_VAULT_REMEMBER = "0";
    // As they are now: an owner may have saved a certificate after Studio started.
    Object.assign(env, networkNames(process.env));
    const checkpoints = controlCheckpointRoot(environment.AMC_HOME?.trim() || environment.AMC_CONTROL_CHECKPOINT_DIR?.trim() ? environment : process.env, workspace);
    if (!env.AMC_CONTROL_CHECKPOINT_DIR?.trim() && controlCheckpointRoot(env) !== checkpoints) env.AMC_CONTROL_CHECKPOINT_DIR = checkpoints;
    // The certificate stands in `env` already, as it is now. `environment` holds the one of Studio's start.
    const { NODE_EXTRA_CA_CERTS: _atStart, ...proxy } = chatProxyEnv(workspace, environment, provider);
    return runtimeChildEnv({ ...env, ...proxy }, true);
  }
  /** Only each company's own environment variable stands above the key store's file. */
  function keyEnvironment(): NodeJS.ProcessEnv {
    const env = childEnvironment("stub");
    for (const id of STUDIO_KEY_PROVIDERS) {
      const ref = operatorRef(id)!;
      env[ref] = childEnvironment(id)[ref];
    }
    return env;
  }
  /** The encrypted key store Studio and its chats share. */
  const openKeyStore = (env = keyEnvironment()): LocalCredentialsService =>
    new LocalCredentialsService({ homeDir: paths.amcHome, path: paths.file, env, projectDir: null, includeDotenv: false, watch: false });
  /** Read afresh each time, so a key saved a moment ago already counts. A store that stays closed never stops the page. */
  async function describeKeys(): Promise<NativeTaskKeys> {
    const env = keyEnvironment();
    let store: LocalCredentialsService | null = null, closed: NativeTaskKeys["closed"] = null;
    try {
      store = openKeyStore(env);
      store.assertPassphrase();
    } catch (error) { closed = { words: keyStoreWords(error), ...(error instanceof CredentialsFilePermissionsError ? { exposed: error } : {}) }; }
    try {
      return { closed, keys: STUDIO_KEY_PROVIDERS.map(id => {
        const ref = operatorRef(id)!, inEnvironment = isCredentialValuePresent(env[ref]);
        const { configured, source } = store?.describe(credentialRef(ref)) ?? { configured: inEnvironment || null, source: inEnvironment ? "env" : null };
        return { id, ref, configured, source: source === "env" || source === "file" ? source : null };
      }) };
    } finally { await store?.close(); }
  }
  /** Why a chat cannot have its key: none is saved, or this workspace cannot open the store. */
  async function keyRefusal(): Promise<NativeTaskServiceError> {
    const { closed } = await describeKeys();
    return closed ? new NativeTaskServiceError("CREDENTIAL_LOCKED", 409, closed.words)
      : new NativeTaskServiceError("CREDENTIAL_MISSING", 409, "AMC has no key for this AI company. Add the key, then try again.");
  }
  async function describeProviders(demo: boolean, plan?: import("./nativePlanChat.js").PersonalPlan) {
    const providers: NativeTaskConfiguration["providers"][number][] = [{ id: "stub", local: true, model: "fixed", credential: null, input: inputCapabilities("stub") }];
    if (!demo) {
      const { closed, keys } = await describeKeys();
      // The keys count as exposed until the person puts the rights right: no chat starts, not even one that needs no key.
      if (closed?.exposed) throw closed.exposed;
      for (const { id, ref, configured, source } of keys)
        providers.push({ id, local: false, model: "required", input: inputCapabilities(id), credential: { ref, configured: configured === true, source } });
    }
    // A local model server on the Studio host: no credential, but the operator still names the model; nothing is probed here.
    if (!demo) for (const id of STUDIO_LOCAL_PROVIDERS) providers.push({ id, local: true, model: "required", credential: null, input: inputCapabilities(id) });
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
