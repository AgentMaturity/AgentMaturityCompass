import { defaultCredentialRefFor } from "../llm/nativeRouteDefaults.js";
import { CHATGPT_ACCESS_REF } from "../llm/providers/chatgptTrialAdapter.js";
import { TRUST_WORKSPACE_ENV } from "../security/workspaceTrust.js";
import { controlCheckpointRoot } from "../lifecycle/controlCheckpointStorage.js";
import { runtimeChildEnv } from "../utils/providerKeys.js";
import { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { nativeTaskInputCapabilities } from "./nativeTaskInput.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { STUDIO_KEY_PROVIDERS, STUDIO_LOCAL_PROVIDERS, NativeTaskServiceError, type NativeTaskConfiguration } from "./nativeTaskTypes.js";

export function operatorRef(provider: NativeTaskDescriptor["provider"]): string | null {
  if (provider === "chatgpt") return CHATGPT_ACCESS_REF;
  if (!(STUDIO_KEY_PROVIDERS as readonly string[]).includes(provider)) return null;
  const ref = defaultCredentialRefFor(provider, undefined);
  if (!ref) throw new NativeTaskServiceError("PROVIDER_DEFAULT", 409, "This provider has no approved default credential.");
  return ref;
}

/** Configuration and runtime dispatch share one credential home, provider reference and environment allowlist. */
export function taskConnections(workspace: string, environment: NodeJS.ProcessEnv, paths: { homeDir: string; file: string }, queuedInputCap: () => number) {
  const inputCapabilities = (id: Parameters<typeof nativeTaskInputCapabilities>[0]) => ({ ...nativeTaskInputCapabilities(id),
    maxSerializedPartsBytes: Math.max(1, queuedInputCap() - 512) });
  function childEnvironment(provider: NativeTaskDescriptor["provider"]): NodeJS.ProcessEnv {
    // Erase every ambient key before the fixed allowlist: this is also the credential store's environment, and an
    // inheritEnv SDK launch would otherwise merge them back.
    const env: NodeJS.ProcessEnv = Object.fromEntries(Object.keys(process.env).map(key => [key, undefined]));
    const permitted = ["HOME", "USERPROFILE", "SystemRoot", "WINDIR", "PATH", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL",
      "AMC_VAULT_PASSPHRASE", "AMC_VAULT_PASSPHRASE_FILE", "AMC_CREDENTIALS_PASSPHRASE_FILE", "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_CONTROL_CHECKPOINT_DIR",
      // SH-SANDBOX-07: the operator's workspace-trust consent at Studio start; the child records it in the credentials home below.
      TRUST_WORKSPACE_ENV];
    const ref = operatorRef(provider);
    if (ref && provider !== "chatgpt") permitted.push(ref);
    for (const name of permitted) if (environment[name] !== undefined) env[name] = environment[name];
    env.AMC_HOME = paths.homeDir; env.AMC_CREDENTIALS_FILE = paths.file; env.AMC_VAULT_REMEMBER = "0";
    const checkpoints = controlCheckpointRoot(environment.AMC_HOME?.trim() || environment.AMC_CONTROL_CHECKPOINT_DIR?.trim() ? environment : process.env, workspace);
    if (!env.AMC_CONTROL_CHECKPOINT_DIR?.trim() && controlCheckpointRoot(env) !== checkpoints) env.AMC_CONTROL_CHECKPOINT_DIR = checkpoints;
    return runtimeChildEnv(env, true);
  }
  async function describeProviders(demo: boolean) {
    const providers: NativeTaskConfiguration["providers"][number][] = [{ id: "stub", local: true, model: "fixed", credential: null, input: inputCapabilities("stub") }];
    if (!demo) {
      // Open the encrypted operator store once for this list. Only use each provider's allowed environment reference.
      const env = childEnvironment("stub");
      for (const id of STUDIO_KEY_PROVIDERS) {
        const ref = operatorRef(id)!;
        env[ref] = childEnvironment(id)[ref];
      }
      const providerStore = new LocalCredentialsService({ homeDir: paths.homeDir, path: paths.file, env, projectDir: null, includeDotenv: false, watch: false });
      try {
        for (const id of STUDIO_KEY_PROVIDERS) {
          const ref = operatorRef(id)!;
          const description = providerStore.describe(credentialRef(ref));
          providers.push({ id, local: false, model: "required", input: inputCapabilities(id), credential: { ref, configured: description.configured,
            source: description.source === "env" || description.source === "file" ? description.source : null } });
        }
      } finally { await providerStore.close(); }
    }
    // A local model server on the Studio host: no credential, but the operator still names the model; nothing is probed here.
    if (!demo) for (const id of STUDIO_LOCAL_PROVIDERS) providers.push({ id, local: true, model: "required", credential: null, input: inputCapabilities(id) });
    return providers;
  }
  return { describeProviders, childEnvironment };
}
