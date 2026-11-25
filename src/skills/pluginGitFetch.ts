import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { copyTree, IMPORT_LIMITS } from "../importers/configImport.js";
import { ensureContainedDir } from "../utils/containedFs.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";

/**
 * HP-30 follow-up: `amc skills add-plugin --git <https url> --commit <40-hex sha>`. The plugin is fetched with the system
 * `git` at exactly that commit into a new folder under `<AMC home>/state` (outside the workspace), its tree is checked
 * before checkout (regular files only, bounded count and bytes), checked out with hooks, filters, symbolic links,
 * submodules and every protocol but https off, then copied without `.git` (links and special files refused again) for
 * the unchanged local-folder path to read. Nothing from the fetched tree is executed; no install or build step exists.
 * The temporary folder is removed on every path. NOT TESTED against a real remote.
 */
const COMMIT = /^[0-9a-f]{40}$/;
const TIMEOUT_MS = Object.freeze({ fetch: 120_000, local: 30_000 });
const MAX_OUTPUT_BYTES = 1024 * 1024;

/** Every git call gets these first: no hooks, only https, no links, no fsmonitor, no submodules, no credentials, no LFS, no redirects. */
const GIT_CONFIG: readonly string[] = [
  "core.hooksPath=/dev/null", "protocol.allow=never", "protocol.https.allow=always", "core.symlinks=false",
  "core.fsmonitor=false", "submodule.recurse=false", "credential.helper=", "filter.lfs.smudge=", "filter.lfs.process=",
  "filter.lfs.required=false", "http.followRedirects=false", "transfer.fsckObjects=true", "gc.auto=0", "maintenance.auto=false"
].flatMap(setting => ["-c", setting]);

/**
 * A fresh environment, never the caller's: an inherited GIT_DIR, GIT_CONFIG_COUNT or GIT_SSH_COMMAND would undo the
 * settings above. HOME is the empty temporary folder, so no `~/.gitconfig` or `~/.netrc` (credentials) is read.
 */
function gitEnv(home: string): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", GIT_LFS_SKIP_SMUDGE: "1", GIT_ALLOW_PROTOCOL: "https",
    GIT_NO_REPLACE_OBJECTS: "1", GIT_PROTOCOL_FROM_USER: "0" };
}

/** Runs one git command (argv only, no shell) and returns its stdout; throws on a non-zero exit, a timeout or output past the bound. */
type GitRunner = (args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number) => string;

const runGit: GitRunner = (args, cwd, env, timeoutMs) => {
  const out = spawnSync("git", [...GIT_CONFIG, ...args], { cwd, env, shell: false, encoding: "utf8", timeout: timeoutMs,
    killSignal: "SIGKILL", maxBuffer: MAX_OUTPUT_BYTES, stdio: ["ignore", "pipe", "pipe"] });
  if (out.error !== undefined) throw new Error(`git ${args[0]} did not finish: ${out.error.message}`);
  if (out.status !== 0) throw new Error(`git ${args[0]} failed (${out.status ?? out.signal}): ${escapeTerminalControls(out.stderr.trim()).slice(0, 500)}`);
  return out.stdout;
};

export interface GitPluginSource { readonly url: string; readonly commit: string }

/** Check the URL and commit before anything else happens. Returns the URL as git will get it and the host the person confirms. */
export function checkGitPluginSource(rawUrl: string, commit: string | undefined): GitPluginSource & { readonly host: string } {
  if (commit === undefined || !COMMIT.test(commit)) throw new Error("--commit needs the full 40-character lowercase commit id; a branch, a tag or a short id is refused");
  if (rawUrl.length === 0 || rawUrl.length > 2048) throw new Error("the --git URL is empty or longer than 2048 characters");
  if (rawUrl.startsWith("-")) throw new Error("the --git URL starts with -, which is refused");
  if (/[^\x21-\x7e]/.test(rawUrl)) throw new Error("the --git URL holds spaces, control characters or non-ASCII characters, which are refused");
  if (!rawUrl.startsWith("https://")) throw new Error("only https:// URLs are accepted; ssh, git@host:path, file://, ext:: and other forms are refused");
  let url: URL;
  try { url = new URL(rawUrl); } catch { throw new Error("the --git URL is not a valid URL"); }
  const authority = rawUrl.slice("https://".length).split(/[/?#]/)[0] ?? "";
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || authority.includes("@")) throw new Error("the --git URL carries credentials (user@ or user:password@), which are refused; nothing was fetched");
  if (url.hostname === "" || !/^[a-z0-9.:[\]-]+$/.test(url.host)) throw new Error("the --git URL names no host, or a host AMC cannot record as written");
  return { url: url.href, commit, host: url.host };
}

type TreeEntry = { readonly mode: string; readonly size: number; readonly path: string };

/** `git ls-tree -r -l -z` lines: `<mode> <type> <object> <size>\t<path>`. */
function parseTree(output: string): TreeEntry[] {
  return output.split("\0").filter(line => line.length > 0).map(line => {
    const tab = line.indexOf("\t");
    const [mode = "", , , size = ""] = line.slice(0, tab).trim().split(/\s+/);
    return { mode, size: Number(size), path: line.slice(tab + 1) };
  });
}

/** Refuse anything but regular files (no links, no submodules) and a tree past the import bounds, before any file is written. */
function checkTree(entries: readonly TreeEntry[]): void {
  const odd = entries.find(entry => entry.mode !== "100644" && entry.mode !== "100755");
  if (odd !== undefined) throw new Error(`the plugin holds ${escapeTerminalControls(odd.path)} with mode ${odd.mode} (a symbolic link, submodule or other non-regular entry), which is refused`);
  if (entries.length > IMPORT_LIMITS.files) throw new Error(`the plugin has more than ${IMPORT_LIMITS.files} files, which is refused`);
  const bytes = entries.reduce((sum, entry) => sum + (Number.isFinite(entry.size) ? entry.size : Infinity), 0);
  if (bytes > IMPORT_LIMITS.bytes) throw new Error(`the plugin is larger than ${IMPORT_LIMITS.bytes} bytes, which is refused`);
}

function assertOutside(home: string, workspace: string): void {
  const rel = relative(realpathSync(workspace), realpathSync(home));
  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) throw new Error("AMC's home is inside this workspace, and a fetched plugin must land outside it; nothing was fetched");
}

/** What `use` gets: the checked-out copy (no `.git`), a check that its place is free, and the step that moves it to `<AMC home>/claude-plugins/<name>-<commit>`. */
interface FetchedPlugin { readonly tree: string; readonly check: (name: string) => void; readonly place: (name: string) => string }

/**
 * Fetch, check and copy the plugin, hand it to `use`, then remove the temporary folder whatever happened (only the one
 * this call created). The exact git argv: see the module comment and GIT_CONFIG / gitEnv above.
 */
export async function withFetchedPlugin<T>(source: GitPluginSource, home: string, workspace: string,
  use: (fetched: FetchedPlugin) => Promise<T>, git: GitRunner = runGit): Promise<T> {
  if (!COMMIT.test(source.commit)) throw new Error("the commit is not a 40-character commit id");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  assertOutside(home, workspace);
  ensureContainedDir(home, "state");
  const tempRel = `state/plugin-git-${randomBytes(8).toString("hex")}`;
  const temp = ensureContainedDir(home, tempRel), repo = join(temp, "repo"), env = gitEnv(temp);
  // Ctrl-C at the person's prompt (or during git) would skip `finally`, so the folder is removed on SIGINT as well.
  const interrupted = (): void => { rmSync(temp, { recursive: true, force: true }); process.exit(130); };
  process.once("SIGINT", interrupted);
  try {
    git(["init", "--quiet", "--template=", "--", repo], temp, env, TIMEOUT_MS.local);
    git(["fetch", "--quiet", "--depth=1", "--no-tags", "--no-recurse-submodules", "--", source.url, source.commit], repo, env, TIMEOUT_MS.fetch);
    const fetched = git(["rev-parse", "--verify", "--quiet", "FETCH_HEAD^{commit}"], repo, env, TIMEOUT_MS.local).trim();
    if (fetched !== source.commit) throw new Error(`the remote answered with commit ${escapeTerminalControls(fetched).slice(0, 80)}, not ${source.commit}; nothing was added`);
    checkTree(parseTree(git(["ls-tree", "-r", "-l", "-z", "--full-tree", source.commit], repo, env, TIMEOUT_MS.local)));
    git(["checkout", "--quiet", "--detach", source.commit, "--"], repo, env, TIMEOUT_MS.local);
    rmSync(join(repo, ".git"), { recursive: true, force: true });
    copyTree(repo, home, `${tempRel}/tree`); // refuses links and special files a second time, bounded as an import
    const tree = join(temp, "tree");
    const destination = (name: string): string => {
      const path = join(ensureContainedDir(home, "claude-plugins"), `${name}-${source.commit}`);
      if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) throw new Error(`a copy of ${name} at ${source.commit} is already at ${path}. Adding that folder as a local plugin would record no URL or commit; to fetch it again, move that folder aside first. Nothing was recorded.`);
      return path;
    };
    const place = (name: string): string => { const path = destination(name); renameSync(tree, path); return path; };
    return await use({ tree, check: name => { destination(name); }, place });
  } finally {
    process.removeListener("SIGINT", interrupted);
    rmSync(temp, { recursive: true, force: true });
  }
}
