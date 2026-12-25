import { readSecretFromEnvOrFile } from "../config/loadConfig.js";
import { getVaultSecret } from "../vault/vault.js";

/** For `amc trust enable-notary`: the secret that the notary has, or undefined when AMC keeps one already. AMC cannot make one up, because the notary would not know it. */
export function givenNotarySecret(workspace: string): string | undefined {
  const given = readSecretFromEnvOrFile(process.env, "AMC_NOTARY_AUTH_SECRET");
  if (given === null && !getVaultSecret(workspace, "notary/auth")) throw new Error("AMC and the notary need the same secret. Set AMC_NOTARY_AUTH_SECRET_FILE to the file with the secret that you gave the notary, then type this again. Nothing was changed.");
  return given ?? undefined;
}
