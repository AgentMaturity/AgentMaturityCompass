import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { z } from "zod";
import { sha256Hex } from "../utils/hash.js";

export const draftName = z.string().regex(/^[a-z][a-z0-9-]{0,35}\.txt$/)
  .refine(name => !/^(con|prn|aux|nul|com\d|lpt\d)\./.test(name));
const exec = promisify(execFile);
const id = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
type Reply = { file: string; text: string };

/** An empty, private repository for this one delivery. Only AMC writes the already reviewed replies.
 * No checked-out code, inherited Git settings, hooks, user repository, remotes, model shell or peer calls. */
export async function combineDrafts(replies: [Reply, Reply], assertChild: (index: number) => void) {
  if (process.platform === "win32") throw new Error("Git integration unavailable.");
  const root = mkdtempSync(join(tmpdir(), "amc-drafts-"));
  const parent = join(root, "review");
  const env = {
    HOME: root, PATH: "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "", GIT_CEILING_DIRECTORIES: root, LC_ALL: "C",
    GIT_AUTHOR_NAME: "AMC local drafts", GIT_AUTHOR_EMAIL: "draft@amc.invalid",
    GIT_COMMITTER_NAME: "AMC local drafts", GIT_COMMITTER_EMAIL: "draft@amc.invalid"
  };
  const git = async (cwd: string, ...args: string[]) => (await exec("/usr/bin/git", [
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
    rmSync(root, { recursive: true, force: true });
  }
}
