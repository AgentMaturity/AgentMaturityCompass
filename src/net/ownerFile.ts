import { join } from "node:path";
import { captureRawConfigPairForAsync } from "../config/configSignaturePair.js";
import { getMode } from "../mode/mode.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { SettingsError } from "../settings/settingsStore.js";
import { ensureDir } from "../utils/fs.js";
import { agentMarker } from "../vault/operatorContext.js";
import { isVaultLockedError } from "../vault/vaultLockedError.js";

/** A signed file in .amc/studio that an owner changes on the page: how AMC reaches the internet, and who reaches AMC. */
export interface OwnerFileChange {
  readonly workspace: string;
  readonly owner: { readonly userId: string; readonly username: string };
  /** Throws when the owner is no longer signed in. */
  readonly checkOwner: () => void;
  readonly file: string;
  readonly bytes: Buffer;
  readonly previousDigest: string | null;
  readonly severity: "MEDIUM" | "HIGH";
  /** What the signed row says beside who and which file. */
  readonly payload: Readonly<Record<string, unknown>>;
  /** Runs before the signing, for example to write a file that the new one names. */
  readonly before?: () => void;
}

/** Nothing here is the work of an AI. `what` ends the sentence "so AMC does not change …". */
export function ownHand(workspace: string, what: string): void {
  if (agentMarker() !== null || getMode(workspace) === "agent") throw new SettingsError("AGENT_PROCESS", 403, `An AI started this AMC, so AMC does not change ${what}. Start AMC yourself and try again.`);
  if (process.env.AMC_NO_SIGN === "1") throw new SettingsError("NO_SIGNING", 409, "AMC runs without signing here, so it changes no setting of the workspace.");
}

/** Signs the file and writes a signed row: who, which file, and what the payload says. All or nothing. */
export async function signOwnerFile({ workspace, owner, checkOwner, file, bytes, previousDigest, severity, payload, before }: OwnerFileChange): Promise<void> {
  let noted = false;
  try {
    ensureDir(join(workspace, ".amc", "studio"));
    before?.();
    const prepared = await captureRawConfigPairForAsync(workspace, join(workspace, file), bytes, { beforePublish: checkOwner }).prepare();
    checkOwner();
    appendOpsAuditEvent({ workspace, auditType: "SETTINGS_CHANGED", severity,
      payload: { ownerUserId: owner.userId, username: owner.username, through: "browser", file, previousDigest, ...payload } });
    noted = true;
    prepared.publish();
  } catch (error) {
    if (noted) appendOpsAuditEvent({ workspace, auditType: "SETTINGS_NOT_CHANGED", severity: "HIGH", payload: { file, previousDigest } });
    if (error instanceof SettingsError) throw error;
    if (isVaultLockedError(error)) throw new SettingsError("VAULT_LOCKED", 423, "The key store of AMC is locked, so AMC cannot sign the change. Unlock it, then try again.", { cause: error });
    throw new SettingsError("NOT_SAVED", 409, "AMC could not save this. Nothing changed.", { cause: error });
  }
}
