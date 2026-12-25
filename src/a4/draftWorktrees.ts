import { execFile } from "node:child_process";
import { accessSync, constants, lstatSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { z } from "zod";
import { sha256Hex } from "../utils/hash.js";

export const draftName = z.string().regex(/^[a-z][a-z0-9-]{0,35}\.txt$/)
  .refine(name => !/^(con|prn|aux|nul|com\d|lpt\d)\./.test(name));
const exec = promisify(execFile);
const id = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
export interface DraftDirectory { parent?: string; name: string; fingerprint: string }
function identify(root: string): string {
  const info = lstatSync(root, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077n) !== 0n ||
      (typeof process.getuid === "function" && info.uid !== BigInt(process.getuid())))
    throw new Error("The private draft directory has changed.");
  return sha256Hex(JSON.stringify([root, String(info.dev), String(info.ino), String(info.birthtimeNs)]));
}

export function createDraftDirectory() {
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(join(parent, "amc-drafts-"));
  const identity = { parent, name: basename(root), fingerprint: identify(root) };
  return { root, identity };
}

/** A name alone never authorizes removing a checkout. Only a directory created for this exact operation qualifies. */
export function discardDraftDirectory(identity: DraftDirectory): void {
  if (!/^amc-drafts-[a-zA-Z0-9]{6}$/.test(identity.name)) throw new Error("Invalid private draft directory.");
  // TMPDIR can change between Studio launches. Never search elsewhere for a matching basename.
  const parent = identity.parent ?? realpathSync(tmpdir());
  if (!isAbsolute(parent) || realpathSync(parent) !== parent) throw new Error("Private draft location changed.");
  const root = join(parent, identity.name);
  try {
    if (identify(root) !== identity.fingerprint) throw new Error("Private draft directory identity changed.");
  } catch (error) {
    // Older records lack the original parent path. A miss there cannot confirm disposal.
    if (identity.parent && (error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  rmSync(root, { recursive: true, force: true });
}

type Reply = { file: string; text: string };

const gitPath = "/usr/bin/git";

/** Check the Studio host, not the browser. Opening the starter list must never launch Git. */
export function draftZipAvailable(): boolean {
  if (process.platform !== "darwin" && process.platform !== "linux") return false;
  try {
    accessSync(gitPath, constants.X_OK);
    return statSync(gitPath).isFile();
  } catch { return false; }
}

const gitEnv = {
  PATH: "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "", LC_ALL: "C"
};

/** Probe only on an explicit ZIP request. Neither discovery nor separate files need Git. */
export async function draftGitVersion(): Promise<string> {
  try {
    const { stdout } = await exec(gitPath, ["--version"], {
      cwd: "/", env: { ...gitEnv, HOME: "/" }, timeout: 3_000, maxBuffer: 4096, encoding: "utf8"
    });
    return stdout;
  } catch { return ""; }
}

export function supportsDraftZip(version: string): boolean {
  // merge-tree --write-tree is required. Apple Git also prints its own build number.
  const match = /^git version (\d{1,3})\.(\d{1,3})\.\d+(?: .*)?$/.exec(version.trim());
  return !!match && (Number(match[1]) > 2 || (Number(match[1]) === 2 && Number(match[2]) >= 38));
}

/** An empty, private repository for this one delivery. Only AMC writes the already reviewed replies.
 * No checked-out code, inherited Git settings, hooks, user repository, remotes, model shell or peer calls. */
export async function combineDrafts(replies: [Reply, Reply], register: (identity: DraftDirectory) => void, assertChild: (index: number) => void) {
  if (!draftZipAvailable()) throw new Error("Git integration unavailable.");
  const { root, identity } = createDraftDirectory();
  const parent = join(root, "review");
  const env = {
    ...gitEnv, HOME: root, GIT_CEILING_DIRECTORIES: root,
    GIT_AUTHOR_NAME: "AMC local drafts", GIT_AUTHOR_EMAIL: "draft@amc.invalid",
    GIT_COMMITTER_NAME: "AMC local drafts", GIT_COMMITTER_EMAIL: "draft@amc.invalid"
  };
  const git = async (cwd: string, ...args: string[]) => (await exec(gitPath, [
    "-c", "core.hooksPath=/dev/null", "-c", "core.autocrlf=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false", ...args
  ], { cwd, env, timeout: 10_000, maxBuffer: 512 * 1024, encoding: "buffer" })).stdout;
  const revision = async (dir: string, ...args: string[]) => id.parse((await git(dir, ...args)).toString().trim());
  async function child(index: 0 | 1) {
    const reply = replies[index], file = draftName.parse(reply.file);
    const dir = join(root, "child-" + index);
    await git(parent, "worktree", "add", "--quiet", "--detach", dir, "HEAD");
    assertChild(index);
    writeFileSync(join(dir, file), reply.text, { flag: "wx", mode: 0o600 });
    await git(dir, "add", "--", file);
    await git(dir, "commit", "-qm", "Reviewed draft " + (index + 1));
    return revision(dir, "rev-parse", "HEAD");
  }
  try {
    register(identity); // Signed before any reply bytes enter the private directory.
    await git(root, "init", "--quiet", "--template=", "--initial-branch=review", parent);
    await git(parent, "commit", "--allow-empty", "-qm", "Empty starting point");
    const base = await revision(parent, "rev-parse", "HEAD");
    const children = await Promise.allSettled([child(0), child(1)]);
    if (children[0].status !== "fulfilled" || children[1].status !== "fulfilled") throw new Error("Draft worktree unavailable.");
    const commits: [string, string] = [children[0].value, children[1].value];
    // Even identical replies cannot silently collapse two promised files into one.
    if (replies[0].file === replies[1].file) return null;
    const tree = await revision(parent, "merge-tree", "--write-tree", ...commits);
    const parentCommit = await revision(parent, "commit-tree", tree, "-p", commits[0], "-p", commits[1], "-m", "Owner reviewed both drafts");
    await git(parent, "update-ref", "refs/heads/review", parentCommit, base);
    for (const { file, text } of replies) {
      if (!(await git(parent, "show", parentCommit + ":" + file)).equals(Buffer.from(text)))
        throw new Error("Draft bytes changed.");
    }
    const zip = await git(parent, "archive", "--format=zip", parentCommit);
    return { archive: zip.toString("base64"), receipt: { parentCommit, commits, archiveSha256: sha256Hex(zip) } };
  } finally {
    // Lifecycle of one isolated delivery. No checkout or content owned by the operator enters this directory.
    discardDraftDirectory(identity);
  }
}
