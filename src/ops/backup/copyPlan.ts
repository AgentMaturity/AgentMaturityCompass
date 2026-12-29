/** Copies that AMC makes by itself (docs/BACKUPS.md). The plan and password share one secret in the key store.
 * AMC deletes only copies that a plan made. */
import { realpathSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { DeletionDenied } from "../../residency/deletionGate.js";
import { ArchiveTimeout } from "../../security/safeTarArchive.js";
import { StepRefusal } from "../../studio/localOwner.js";
import { deleteVaultSecret, getVaultSecret, setVaultSecret } from "../../vault/vault.js";
import { isVaultLockedError } from "../../vault/vaultLockedError.js";
import { appendOpsAuditEvent } from "../audit.js";
import { withBackupDeletion } from "./backupDeletion.js";
import { backupReplacementTrust } from "./backupEngine.js";
import { assertCopyPassword, copyFolder, listCopies, makeCopy, type CopyCard } from "./copyDesk.js";
import { recoveryCopy } from "./copyWorker.js";

const SECRET = "backup/copy-plan", NOTHING = "Nothing was changed.";
const DAY = 86_400_000, LOOK_EVERY = 10 * 60_000, AFTER_A_FAILURE = 60 * 60_000;
export const planSchema = z.strictObject({ every: z.enum(["day", "week"]), keep: z.number().int().min(2).max(60), password: z.string().min(1).max(1024) });
type Plan = z.infer<typeof planSchema>;

export interface PlanState {
  readonly every: Plan["every"]; readonly keep: number; readonly nextTs: number;
  readonly last?: { readonly ts: number; readonly summary: string };
  readonly failed: { readonly ts: number; readonly why: string } | null;
}
const attempts = new Map<string, Pick<PlanState, "failed" | "last">>(); // Only while AMC runs, by real workspace path.

const locked = (error: unknown): unknown =>
  isVaultLockedError(error) ? new StepRefusal(409, "VAULT_LOCKED", `AMC is locked. An owner opens it with the passphrase. ${NOTHING}`) : error;
function read(workspace: string): Plan | null {
  const kept = getVaultSecret(workspace, SECRET);
  return kept === null ? null : planSchema.parse(JSON.parse(kept));
}
const ownCopies = (workspace: string) => listCopies(workspace).filter(copy => copy.planned);
/** A copy from the future comes from a clock that was wrong. It must not hold up the next one. */
const nextOf = (workspace: string, { every }: Plan): number => (ownCopies(workspace).find(copy => copy.madeTs <= Date.now())?.madeTs ?? 0) + (every === "day" ? DAY : 7 * DAY);

/** "locked" when nobody can say now whether there is a plan. */
export function planState(workspace: string): PlanState | null | "locked" {
  let plan: Plan | null;
  try { plan = read(workspace); } catch (error) { if (isVaultLockedError(error)) return "locked"; throw error; }
  return plan && { every: plan.every, keep: plan.keep, nextTs: Math.max(Date.now(), nextOf(workspace, plan)), failed: null, ...attempts.get(realpathSync(workspace)) };
}

/** The first copy follows within ten minutes. */
export function setPlan(workspace: string, plan: Plan, userId: string): void {
  const password = assertCopyPassword(plan.password, NOTHING);
  try {
    setVaultSecret(workspace, SECRET, JSON.stringify({ ...plan, password }));
    attempts.delete(realpathSync(workspace));
    appendOpsAuditEvent({ workspace, auditType: "COPY_PLAN_SET", payload: { every: plan.every, keep: plan.keep, ownerUserId: userId } });
  } catch (error) { throw locked(error); }
}

/** The copies stay where they are. */
export function endPlan(workspace: string, userId: string): void {
  try {
    if (!deleteVaultSecret(workspace, SECRET)) return;
    attempts.delete(realpathSync(workspace));
    appendOpsAuditEvent({ workspace, auditType: "COPY_PLAN_ENDED", payload: { ownerUserId: userId } });
  } catch (error) { throw locked(error); }
}

function tidy(workspace: string, folder: string, keep: number, earlier: CopyCard[], recovery: string | null): void {
  // The copy just made takes one place, even if the clock moved back.
  const old = earlier.slice(keep - 1).filter(copy => copy.file !== recovery);
  if (old.length === 0) return;
  withBackupDeletion([realpathSync(workspace)], "backup.copy-plan-tidy", () => { for (const { file } of old) unlinkSync(join(folder, file)); });
  appendOpsAuditEvent({ workspace, auditType: "COPY_PLAN_TIDIED", payload: { removed: old.length, keep } });
}

async function look(workspace: string, allowed: () => boolean): Promise<void> {
  const failed = attempts.get(workspace)?.failed;
  if (failed && Date.now() - failed.ts < AFTER_A_FAILURE) return;
  let last: PlanState["last"];
  try {
    const plan = read(workspace);
    if (!plan || nextOf(workspace, plan) > Date.now()) return;
    const made = await makeCopy(workspace, plan.password, true);
    last = { ts: made.madeTs, summary: made.summary };
    // Only after a new one was read back. A hold keeps the old ones as well, and that is no failure.
    const copies = ownCopies(workspace);
    if (copies.length > plan.keep && copies.some(copy => copy.file === made.file)) {
      const folder = realpathSync(copyFolder()), earlier = copies.filter(copy => copy.file !== made.file);
      const recovery = made.missing ? await recoveryCopy({
        workspace, folder, files: earlier.map(copy => copy.file), missing: made.missing, trust: backupReplacementTrust(workspace)
      }, true) : null;
      if (!allowed() || read(workspace)?.keep !== plan.keep) return;
      // Keep the latest result and leave all copies in place if the comparison is stale.
      if (made.missing && (realpathSync(copyFolder()) !== folder || JSON.stringify(ownCopies(workspace)) !== JSON.stringify(copies))) {
        throw new Error("The list of planned copies changed.");
      }
      try { tidy(workspace, folder, plan.keep, earlier, recovery); } catch (error) { if (!(error instanceof DeletionDenied)) throw error; }
    }
    attempts.set(workspace, { failed: null, last });
  } catch (error) {
    if (isVaultLockedError(error)) return; // The page says that AMC is locked.
    const why = error instanceof ArchiveTimeout ? error.advice : error instanceof StepRefusal ? error.message
      : last ? "AMC could not tidy up the older copies." : "AMC could not make the planned copy.";
    attempts.set(workspace, { ...(last && { last }), failed: { ts: Date.now(), why } });
  }
}

/** While AMC runs. `allowed` is false while it only reads or shuts down. The result ends it. */
export function watchCopyPlan(folder: string, allowed: () => boolean): () => void {
  const workspace = realpathSync(folder);
  const timer = setInterval(() => { if (allowed()) void look(workspace, allowed); }, LOOK_EVERY);
  timer.unref();
  return () => clearInterval(timer);
}
