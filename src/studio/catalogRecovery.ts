/**
 * Only an already signed, local A4 plan on a known catalog transition may
 * start this restricted listener. No workspace services are initialized by
 * recovery. Restart Studio after applying the plan for a normal startup.
 */
import { localCatalogHold } from "../a4/a4RouteStore.js";
import { profileIdOf } from "../a4/spec/adapt.js";
import { prepareHumanActionEvent, verifyHumanActionLog } from "../auth/humanLog.js";
import { loadAdmittedCatalog } from "../catalog/admission/gate.js";
import { activeControlSnapshot } from "../catalog/compiler/activate.js";
import { knownCatalogUpdate } from "../catalog/compiler/catalogRefresh.js";
import { buildCatalogLock } from "../catalog/lockfile.js";
import { signingRoute } from "../crypto/signing/signer.js";
import { vaultPassphraseFromEnv } from "../vault/passphraseFile.js";
import { unlockVault, vaultStatus } from "../vault/vault.js";
import type { PublishLogin, writeStudioAuditEventAsync } from "./studioAudit.js";

export function catalogRecoveryHead(workspace: string, host: string, hosted: boolean): string | null {
  if (hosted || !["127.0.0.1", "::1", "localhost"].includes(host)) return null;
  try {
    const current = activeControlSnapshot(workspace);
    const plan = current?.signed.plan;
    const project = plan?.profile.deployment?.deploymentId;
    if (!current || !plan || !project || plan.profile.profileId !== profileIdOf(project) ||
      !knownCatalogUpdate(plan, buildCatalogLock(loadAdmittedCatalog())) ||
      signingRoute(workspace, "CONTROL_PLAN") !== "vault" || signingRoute(workspace, "BUNDLE") !== "vault") return null;
    if (localCatalogHold(workspace)) return current.entrySha256;
  } catch { /* No alternate startup for an unverified journal, remote storage, or a broken configuration. */ }
  return null;
}

/** A first launch does not run the normal initializers that unlock for signing. Never create or rekey a vault here. */
export function requireRecoveryVault(workspace: string): void {
  if (!vaultStatus(workspace).unlocked) unlockVault(workspace, vaultPassphraseFromEnv() ?? undefined);
}

export function recoveryRoute(pathname: string, method: string): boolean {
  if (method === "POST") return ["/auth/login", "/auth/owner-check", "/auth/logout", "/auth/lock", "/auth/unlock", "/auth/here", "/api/v1/a4/catalog-refresh"].includes(pathname);
  return method === "GET" && (["/auth/me", "/auth/owner-check", "/health", "/healthz", "/api/v1/a4/options", "/api/v1/a4/catalog-refresh"].includes(pathname)
    || /^\/api\/v1\/a4\/projects\/a4p_[0-9a-f]{32}(?:\/(?:readiness|verify))?$/.test(pathname));
}

/** Normal sessions record login in the primary ledger. This listener cannot open a writable ledger.
 * Its login must be published to a verified signed human log before a session cookie is returned. */
export async function recordRecoveryLogin(head: string, input: Parameters<typeof writeStudioAuditEventAsync>[0], current?: () => void,
  withLogin?: PublishLogin): Promise<void> {
  const assertCurrent = () => {
    current?.();
    if (activeControlSnapshot(input.workspace)?.entrySha256 !== head) throw new Error("Catalog recovery ended. Restart Studio to sign in.");
  };
  assertCurrent();
  const appender = await prepareHumanActionEvent({ workspace: input.workspace, type: input.auditType,
    username: typeof input.payload.username === "string" ? input.payload.username : null,
    payload: { ...input.payload, catalogRecoveryHead: head } }, assertCurrent);
  assertCurrent();
  const publish = () => {
    appender.publish(assertCurrent);
    if (!verifyHumanActionLog(input.workspace).ok) throw new Error("The signed recovery log could not be verified.");
    assertCurrent();
  };
  return withLogin ? withLogin(publish) : publish();
}
