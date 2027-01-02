import { NON_INTERACTIVE_ENV, isAmcSecretEnv, stripProviderKeys } from "../../utils/providerKeys.js";
import { boundedSpawn, simulatedSpawn } from "./process.js";

/**
 * Not the shell's strict allow-list: a push needs SSH_AUTH_SOCK, proxies and credential helpers. Repository hooks run
 * with this environment, so AMC's secrets (the agent bridge token included) and its provider keys are removed.
 * Git runs an askpass helper (an IDE's, a GUI ssh-askpass) before it reads GIT_TERMINAL_PROMPT; empty means none.
 */
export const signedInEnv = (): NodeJS.ProcessEnv =>
  ({ ...Object.fromEntries(Object.entries(stripProviderKeys(process.env)).filter(([name]) => !isAmcSecretEnv(name))), GIT_ASKPASS: "", SSH_ASKPASS: "" });

export function executeGit(params: {
  subcommand: "status" | "commit" | "push";
  args: string[];
  cwd: string;
  simulate: boolean;
  timeoutMs: number;
}): ReturnType<typeof boundedSpawn> {
  if (params.simulate) return simulatedSpawn(`git ${params.subcommand} ${params.args.join(" ")}`);
  const env = { ...signedInEnv(), ...NON_INTERACTIVE_ENV };
  return boundedSpawn("git", [params.subcommand, ...params.args], params.cwd, env, params.timeoutMs);
}
