import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { isIP } from "node:net";
import { isAbsolute, join, relative, sep } from "node:path";
import { copyTree, IMPORT_LIMITS } from "../importers/configImport.js";
import { canonicalHost, isNonPublicAddress } from "../enforce/egressAllowlist.js";
import { checkWayOut, recordUnchecked } from "../net/outgoing.js";
import { readCompanyNetwork } from "../net/companyNetwork.js";
import { assertProxyUsable } from "../net/networkFailure.js";
import { commandCertificates } from "../sandbox/egress/commandCertificates.js";
import { checkScopedEgress } from "../residency/checkEgress.js";
import { ensureContainedDir } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { setPluginAside } from "./skillsRemoved.js";

/**
 * HP-30 follow-up: `amc skills add-plugin --git <https url> [--commit <40-hex sha>]`. The plugin is fetched with the system
 * `git` at exactly that commit, or at the newest one, which is then shown and kept by its id, into a new folder under `<AMC home>/state` (outside the workspace), its tree is checked
 * before checkout (regular files only, bounded count and bytes), checked out with hooks, filters, symbolic links,
 * submodules and every protocol but https off, then copied without `.git` (links and special files refused again) for
 * the unchanged local-folder path to read. Nothing from the fetched tree is executed; no install or build step exists.
 * The temporary folder is removed on every path. Tested against local repositories only (tests/pluginGitFetch.test.ts),
 * never against a real https remote.
 */
const COMMIT = /^[0-9a-f]{40}$/;
const TIMEOUT_MS = Object.freeze({ fetch: 120_000, local: 30_000 });
const MAX_OUTPUT_BYTES = 1024 * 1024;
/** The list of all files: a big collection of skills has many, and only the ones that a person chose are written. */
const MAX_LIST_BYTES = 16 * 1024 * 1024;

/** The one protocol git may use: https, or (only through the tests' internal option) a local repository folder. */
type Protocol = "https" | "file";

/** Every git call gets these first: no hooks, one protocol, no links, no fsmonitor, no submodules, no credentials, no LFS, no redirects. */
const gitConfig = (protocol: Protocol): readonly string[] => [
  "core.hooksPath=/dev/null", "protocol.allow=never", `protocol.${protocol}.allow=always`, "core.symlinks=false",
  "core.fsmonitor=false", "submodule.recurse=false", "credential.helper=", "filter.lfs.smudge=", "filter.lfs.process=",
  "filter.lfs.required=false", "http.followRedirects=false", "transfer.fsckObjects=true", "gc.auto=0", "maintenance.auto=false"
].flatMap(setting => ["-c", setting]);

/**
 * A fresh environment, never the caller's: an inherited GIT_DIR, GIT_CONFIG_COUNT or GIT_SSH_COMMAND would undo the
 * settings above. HOME is the empty temporary folder, so no `~/.gitconfig` or `~/.netrc` (credentials) is read.
 */
function gitEnv(home: string, protocol: Protocol): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", GIT_LFS_SKIP_SMUDGE: "1", GIT_ALLOW_PROTOCOL: protocol,
    GIT_NO_REPLACE_OBJECTS: "1", GIT_LITERAL_PATHSPECS: "1", GIT_PROTOCOL_FROM_USER: "0" };
}

export const NOT_PUBLIC = "AMC needs a public repository address. It takes nothing from an address inside your network.";

/** The proxy and the certificates of the company, only for the one call that leaves this computer. The proxy's password never stands in an argument. */
async function networkEnv(url: string, temp: string, workspace: string): Promise<NodeJS.ProcessEnv> {
  assertProxyUsable(url);
  const target = new URL(url), host = canonicalHost(target.hostname), port = target.port || "443";
  const check = await checkWayOut(host, port, { allowHosts: [host] }), address = check.addresses[0];
  if (check.unresolved === true) throw new Error(`git fetch failed: could not resolve host ${host}`);
  if (!check.decision.allowed || check.addresses.some(isNonPublicAddress)) throw new Error(NOT_PUBLIC);
  if (check.throughProxy) {
    const { proxy } = readCompanyNetwork(process.env);
    if (!proxy) throw new Error("The proxy is no longer named. Nothing was sent.");
    recordUnchecked(check, host, port, workspace);
    return { ...commandCertificates(temp), https_proxy: proxy };
  }
  if (address === undefined) throw new Error(NOT_PUBLIC);
  if (isIP(host)) return commandCertificates(temp);
  // Git keeps the original name for TLS and asks curl to connect to the address that AMC checked.
  const number = isIP(address) === 6 ? `[${address}]` : address;
  return { ...commandCertificates(temp), GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.curloptResolve", GIT_CONFIG_VALUE_0: `${host}:${port}:${number}` };
}

/**
 * Runs one git command (argv only, no shell) and gives back its stdout; throws on a non-zero exit, a timeout or output past
 * the bound. It never blocks: Studio answers its other requests while a slow address keeps git waiting.
 */
const runGit = (protocol: Protocol) => (args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string> => new Promise((done, failed) => {
  const child = execFile("git", [...gitConfig(protocol), ...args], { cwd, env, shell: false, encoding: "utf8", timeout: timeoutMs,
    killSignal: "SIGKILL", maxBuffer: args[0] === "ls-tree" ? MAX_LIST_BYTES : MAX_OUTPUT_BYTES }, (error, stdout, stderr) => {
    if (error === null) done(stdout);
    else if (typeof error.code === "number") failed(new Error(`git ${args[0]} failed (${error.code}): ${escapeTerminalControls(stderr.trim()).slice(0, 500)}`));
    else failed(new Error(`git ${args[0]} did not finish: ${error.code ?? (error.killed === true ? "ETIMEDOUT" : error.signal ?? "stopped")}`));
  });
  child.stdin?.end();
});

/** `commit` "" means the newest version of `ref`, or of the main branch without one. `ref` is a branch or a tag that a person named. */
export interface GitPluginSource { readonly url: string; readonly commit: string; readonly ref?: string }
/** One branch or tag as git reads it, and nothing that git would take for a choice, a range or a path outside. */
const REF = /^(?![-./])(?!.*(?:\.\.|\/\/|\.lock$|[./]$))[A-Za-z0-9._/-]{1,200}$/;
export const isGitRef = (ref: string): boolean => REF.test(ref);
const isCommitOrNewest = ({ commit, ref }: GitPluginSource): boolean => (commit === "" || COMMIT.test(commit)) && (ref === undefined || isGitRef(ref));

/** Check the URL and commit before anything else happens. Returns the URL as git will get it and the host the person confirms. */
export function checkGitPluginSource(rawUrl: string, commit = "", ref?: string): GitPluginSource & { readonly host: string } {
  if (commit !== "" && !COMMIT.test(commit)) throw new Error("--commit needs the full 40-character lowercase commit id; leave it out for the newest version");
  if (ref !== undefined && !isGitRef(ref)) throw new Error("this is not the name of a branch or a tag");
  if (rawUrl.length === 0 || rawUrl.length > 2048) throw new Error("the --git URL is empty or longer than 2048 characters");
  if (rawUrl.startsWith("-")) throw new Error("the --git URL starts with -, which is refused");
  if (/[^\x21-\x7e]/.test(rawUrl)) throw new Error("the --git URL holds spaces, control characters or non-ASCII characters, which are refused");
  if (!rawUrl.startsWith("https://")) throw new Error("only https:// URLs are accepted; ssh, git@host:path, file://, ext:: and other forms are refused");
  let url: URL;
  try { url = new URL(rawUrl); } catch { throw new Error("the --git URL is not a valid URL"); }
  const authority = rawUrl.slice("https://".length).split(/[/?#]/)[0] ?? "";
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || authority.includes("@")) throw new Error("the --git URL carries credentials (user@ or user:password@), which are refused; nothing was fetched");
  // The host the person confirms is the one written: `https:///x` (read as host x) and `https://a\\b/` (read as host a) are refused.
  const written = authority.toLowerCase();
  if (url.hostname === "" || !/^[a-z0-9.:[\]-]+$/.test(url.host) || (written !== url.host && written !== `${url.host}:443`)) throw new Error("the --git URL names no host, or a host AMC cannot record as written");
  const host = canonicalHost(url.hostname).replace(/\.$/, "");
  if (/(?:^|\.)(?:localhost|local|internal|home\.arpa)$/.test(host) || (isIP(host) && isNonPublicAddress(host))) throw new Error(NOT_PUBLIC);
  return { url: url.href, commit, ...(ref !== undefined && { ref }), host: url.host };
}

export type TreeEntry = { readonly mode: string; readonly size: number; readonly path: string };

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
  // native: one spelling on a case-insensitive volume; `..x` is a folder inside the workspace, not its parent.
  const rel = relative(realpathSync.native(workspace), realpathSync.native(home));
  if (rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))) throw new Error("AMC's home is inside this workspace, and a fetched plugin must land outside it; nothing was fetched");
}

/** What `use` gets: the checked-out copy (no `.git`), a check that its place is free, and the step that moves it to `<AMC home>/claude-plugins/<name>-<commit>`. */
export interface FetchedPlugin { readonly tree: string; readonly files: number; readonly bytes: number;
  /** The version that came, also when the newest was asked for, and the day that it was made on ("" when git does not say). */
  readonly commit: string; readonly date: string;
  /** One fingerprint over the names and bytes of all files: the same copy, fetched again, has the same one. */
  readonly mark: string;
  readonly check: (name: string) => void;
  /** `instead`: a copy that stands there already is set aside first. */
  readonly place: (name: string, instead?: boolean) => string }
/** Only some files of a repository: the list below `folder` ("" is all of it) goes to `files`, and only what that gives back is checked and written. */
export interface PickedFiles { readonly folder: string; readonly files: (entries: readonly TreeEntry[]) => readonly TreeEntry[] }

const marksOf = (tree: string): [string, string][] => readdirSync(tree, { recursive: true, withFileTypes: true }).filter(one => one.isFile()).map(one => join(one.parentPath, one.name)).sort()
  .map(path => [relative(tree, path), sha256Hex(readFileSync(path))]);
const markOf = (tree: string): string => sha256Hex(canonicalize(marksOf(tree)));

export interface ChangedFile { readonly path: string; readonly how: "new" | "changed" | "gone" }
/** Which files are not the same, each side as its path and its fingerprint. */
export function changedFiles(before: readonly (readonly [string, string])[], after: readonly (readonly [string, string])[]): ChangedFile[] {
  const old = new Map(before), now = new Map(after);
  return [...now].filter(([path, mark]) => old.get(path) !== mark).map(([path]): ChangedFile => ({ path, how: old.has(path) ? "changed" : "new" }))
    .concat([...old.keys()].filter(path => !now.has(path)).map(path => ({ path, how: "gone" })));
}
/** The same for two folders. Null when the one from before cannot be read. */
export function changedSince(before: string, tree: string): ChangedFile[] | null {
  try { return changedFiles(marksOf(before), marksOf(tree)); } catch { return null; }
}

/**
 * Fetch, check and copy the plugin, hand it to `use`, then remove the temporary folder whatever happened (only the one
 * this call created). The exact git argv: see the module comment and gitConfig / gitEnv above. The URL and commit are
 * checked again here, so no caller can skip that, and so are the rules about where AMC may go. `internal.localRemoteForTests` lets a test fetch from a local
 * repository folder (git's file protocol, and no other); the command line and the environment cannot set it.
 * `internal.pick`: only these files, and `tree` is then the checkout itself: the caller reads it with readSkillFolder, which
 * refuses links and special files once more. `internal.inServer`: Studio ends in its own way on Ctrl-C, so only the folder is removed then.
 */
export async function withFetchedPlugin<T>(source: GitPluginSource, home: string, workspace: string,
  use: (fetched: FetchedPlugin) => Promise<T>, internal: { readonly localRemoteForTests?: true; readonly inServer?: true; readonly pick?: PickedFiles } = {}): Promise<T> {
  const protocol: Protocol = internal.localRemoteForTests === true ? "file" : "https";
  if (protocol === "https") {
    checkGitPluginSource(source.url, source.commit, source.ref);
    checkScopedEgress(workspace, "network-tool", source.url, { dataClasses: null, purpose: null });
  }
  else if (!isAbsolute(source.url) || /[^\x21-\x7e]/.test(source.url) || !isCommitOrNewest(source)) throw new Error("the local repository must be an absolute path and the commit a 40-character commit id");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  assertOutside(home, workspace);
  ensureContainedDir(home, "state");
  const tempRel = `state/plugin-git-${randomBytes(8).toString("hex")}`;
  const git = runGit(protocol);
  const temp = ensureContainedDir(home, tempRel), repo = join(temp, "repo"), env = gitEnv(temp, protocol);
  // Ctrl-C at the person's prompt (or during git) would skip `finally`, so the folder is removed on SIGINT as well.
  const interrupted = (): void => { rmSync(temp, { recursive: true, force: true }); if (internal.inServer !== true) process.exit(130); };
  process.once("SIGINT", interrupted);
  try {
    await git(["init", "--quiet", "--template=", "--", repo], temp, env, TIMEOUT_MS.local);
    await git(["fetch", "--quiet", "--depth=1", "--no-tags", "--no-recurse-submodules", "--", source.url, source.commit || source.ref || "HEAD"], repo,
      protocol === "https" ? { ...env, ...await networkEnv(source.url, temp, workspace) } : env, TIMEOUT_MS.fetch);
    const commit = (await git(["rev-parse", "--verify", "--quiet", "FETCH_HEAD^{commit}"], repo, env, TIMEOUT_MS.local)).trim();
    if (!COMMIT.test(commit) || (source.commit !== "" && commit !== source.commit)) throw new Error(`the remote answered with commit ${escapeTerminalControls(commit).slice(0, 80)}, not ${source.commit}; nothing was added`);
    const day = (await git(["log", "-1", "--format=%cI", commit, "--"], repo, env, TIMEOUT_MS.local)).trim(), date = Number.isNaN(Date.parse(day)) ? "" : new Date(day).toISOString();
    const { pick } = internal, listed = parseTree(await git(["ls-tree", "-r", "-l", "-z", "--full-tree", commit, ...(pick?.folder ? [`${pick.folder}/`] : [])], repo, env, TIMEOUT_MS.local));
    const entries = pick === undefined ? listed : pick.files(listed);
    checkTree(entries);
    await git(pick === undefined ? ["checkout", "--quiet", "--detach", commit, "--"] : ["checkout", "--quiet", commit, "--", ...entries.map(one => one.path)], repo, env, TIMEOUT_MS.local);
    rmSync(join(repo, ".git"), { recursive: true, force: true });
    if (pick === undefined) copyTree(repo, home, `${tempRel}/tree`); // refuses links and special files a second time, bounded as an import
    const tree = pick === undefined ? join(temp, "tree") : repo;
    const destination = (name: string, instead = false): string => {
      const path = join(ensureContainedDir(home, "claude-plugins"), `${name}-${commit}`);
      if (instead) setPluginAside(path, home);
      if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) throw new Error(`a copy of ${name} at ${commit} is already at ${path}. Adding that folder as a local plugin would record no URL or commit; to fetch it again, move that folder aside first. Nothing was recorded.`);
      return path;
    };
    const place = (name: string, instead?: boolean): string => { const path = destination(name, instead); renameSync(tree, path); return path; };
    return await use({ tree, commit, date, files: entries.length, bytes: entries.reduce((sum, one) => sum + one.size, 0), mark: markOf(tree), check: name => { destination(name); }, place });
  } finally {
    process.removeListener("SIGINT", interrupted);
    rmSync(temp, { recursive: true, force: true });
  }
}
