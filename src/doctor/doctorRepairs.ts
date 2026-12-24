import { closeSync, constants, existsSync, fchmodSync, fstatSync, lstatSync, openSync, realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { permissionsAreEnforced } from "../credentials/credentialsFilePermissions.js";
import { resolveCredentialsPaths } from "../credentials/credentialsPaths.js";
import { rotateAdminToken } from "../studio/adminToken.js";
import { AMC_SECRET_FILES, ensureAmcGitignore } from "../workspaceGitignore.js";
import { adminTokenCheck } from "./secretFileChecks.js";

/**
 * What AMC can put right by itself. Each repair closes something or adds a missing file of AMC's own. None removes a file,
 * signs a rule, or opens something, so a person has to know nothing before they press the button.
 */
export interface Repair {
  /** Names the thing, so that a yes counts for what the person read and for nothing else. */
  readonly id: string;
  /** The row of the check that it puts right. */
  readonly check: string;
  readonly says: string;
}
export interface RepairDone extends Repair { readonly done: boolean }
type Step = Repair & { readonly run: () => void };

/** The bits that let anybody but the owner in. */
const OTHERS = 0o077;

const isMine = (path: string): boolean => {
  const found = lstatSync(path, { throwIfNoEntry: false });
  return found !== undefined && !found.isSymbolicLink() && found.uid === process.geteuid?.();
};
const isOpen = (path: string): boolean => isMine(path) && (lstatSync(path).mode & OTHERS) !== 0;

/** Takes the rights of everybody else away and adds none. A link is not followed, so no other file can be meant. */
function close(path: string): void {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const { uid, mode } = fstatSync(file);
    if (uid !== process.geteuid?.()) throw new Error("not the owner's file");
    fchmodSync(file, mode & 0o700);
  } finally { closeSync(file); }
}

function steps(workspace: string): Step[] {
  const amc = join(workspace, ".amc"), found: Step[] = [];
  if (!existsSync(amc)) return found;
  if (!existsSync(join(amc, ".gitignore"))) {
    found.push({ id: "gitignore", check: "amc-gitignore", says: "Add the missing file that keeps AMC's secrets out of your Git history.", run: () => ensureAmcGitignore(amc) });
  }
  if (adminTokenCheck(workspace)?.status === "FAIL") {
    found.push({ id: "start-pass", check: "studio-admin-token", says: "Make a new short-lived pass for starting AMC. The old one stops working.", run: () => { rotateAdminToken(workspace); } });
  }
  if (!permissionsAreEnforced()) return found;
  const home = resolveCredentialsPaths({ projectDir: null });
  if ([home.homeDir, home.file].some(isOpen)) {
    found.push({ id: "home", check: "amc-home-permissions", says: "Close the folder with your AMC keys to other people on this computer.",
      run: () => { for (const path of [home.homeDir, home.file]) if (isOpen(path)) close(path); } });
  }
  const inside = (path: string): boolean => realpathSync(dirname(path)).startsWith(realpathSync(amc) + sep) || realpathSync(dirname(path)) === realpathSync(amc);
  // The start pass has its own repair above: one that others could read is replaced, not only closed.
  const open = AMC_SECRET_FILES.filter((name) => name !== "studio/admin.token").map((name) => join(amc, name)).filter((path) => isOpen(path) && lstatSync(path).isFile() && inside(path));
  if (open.length > 0) {
    found.push({ id: `secrets-${open.length}`, check: "amc-secret-files", says: `Close ${open.length === 1 ? "a file" : `${open.length} files`} with secrets in this workspace to other people on this computer.`,
      run: () => { for (const path of open) close(path); } });
  }
  return found;
}

const plain = ({ id, check, says }: Step): Repair => ({ id, check, says });

/** What could be put right now. Reads only. */
export const possibleRepairs = (workspace: string): Repair[] => steps(workspace).map(plain);

/** Does what `ids` names, and only as long as it is still needed. One that fails does not stop the others. */
export function repair(workspace: string, ids: readonly string[]): RepairDone[] {
  return steps(workspace).filter(({ id }) => ids.includes(id)).map((step) => {
    try { step.run(); return { ...plain(step), done: true }; } catch { return { ...plain(step), done: false }; }
  });
}
