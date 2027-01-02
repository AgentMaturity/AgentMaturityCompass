import { randomBytes } from "node:crypto";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { ensureContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { secretEquals } from "../utils/secretEquals.js";
import { factorConfigured, operatorSeal, type FactorAccount } from "./ownerFactor.js";

function target(account: FactorAccount) {
  const dir = account.kind === "host" ? "host-vault/operator-links" : ".amc/studio/operator-links";
  const name = sha256Hex(JSON.stringify([account.kind, account.userId, account.username]));
  return { root: ensureContainedDir(account.root, dir), name, file: dir + "/" + name + ".json" };
}

const sealOf = (account: FactorAccount, note: { digest: string; issued: number }): string =>
  operatorSeal(account, "link", canonicalize(note));

/** First-time enrollment only. Even a local administrator cannot use this to replace someone's authenticator. */
export function issueOwnerLink(account: FactorAccount, code = randomBytes(20).toString("hex")) {
  const { root, name, file } = target(account);
  return withControlFileLock({ root, name, operation: () => {
    if (factorConfigured(account)) throw new Error("Already linked. Use an authenticator code or a recovery code.");
    const note = { digest: sha256Hex(code), issued: Date.now() };
    writeContained(account.root, file, JSON.stringify({ ...note, seal: sealOf(account, note) }), 0o600);
    return code;
  } });
}

export function acceptOwnerLink(account: FactorAccount, code: string): boolean {
  if (!code || code.length > 256) return false;
  const { root, name, file } = target(account);
  return withControlFileLock({ root, name, operation: () => {
    const bytes = readContainedOrNull(account.root, file, 2048);
    if (!bytes || factorConfigured(account)) return false;
    const { digest, issued, seal } = JSON.parse(bytes.toString("utf8"));
    const age = Date.now() - issued;
    if (!Number.isSafeInteger(issued) || age < 0 || age >= 600_000 || !secretEquals(digest, sha256Hex(code))
      || !secretEquals(seal, sealOf(account, { digest, issued }))) return false;
    writeContained(account.root, file, "{}", 0o600);
    return true;
  } });
}
