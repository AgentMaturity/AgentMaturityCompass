import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync, statSync, type Dirent } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { aliasedSegmentReason, fileIdentity, foldName, isProtectedDirectoryName, protectedDirectoryIdentities } from "../../toolhub/protectedPaths.js";

/**
 * A bounded workspace walker (P4.3).
 *
 * Pure Node on purpose. dsh shells out to a vendored ripgrep binary
 * (`@vscode/ripgrep`); AMC publishes a CLI with eight runtime dependencies and
 * one native one, and adding a second native dependency to make a capped
 * search faster is a bad trade.
 *
 * Symlinks are never followed. Dirents filter ordinary links; canonical path
 * and descriptor checks also reject links or special files substituted between
 * the directory walk and an open. Nonblocking opens prevent a raced FIFO from
 * blocking before its descriptor can be classified.
 */

/** Directories never worth walking, and expensive to walk by accident. */
const SKIP_DIRECTORIES = new Set([".git", "node_modules", ".amc", "dist", "coverage", ".next"]);

/**
 * The start path is model-chosen and names alias (`.AMC` on a case-insensitive
 * volume, `AMC~1` on Windows), so `.amc` and `.git` are refused by identity
 * and, as the second lock, by folded name or alias shape. Exported so the rule coverage report (HL-01) reads which
 * folders `grep` never walks from this rule, not from a copy of it.
 */
export function skipDirectory(name: string, full: string, protectedIds: ReadonlySet<string>): boolean {
  if (SKIP_DIRECTORIES.has(foldName(name)) || aliasedSegmentReason(name) !== null) return true;
  const id = protectedIds.size === 0 ? null : fileIdentity(full);
  return id !== null && protectedIds.has(id);
}

export interface WalkLimits {
  /** Stop after this many files have been yielded. */
  readonly maxFiles: number;
  /** Files larger than this are skipped rather than read. */
  readonly maxFileBytes: number;
  /** Explicit searches may include repository-ignored files. */
  readonly includeIgnored?: boolean;
  /** Start in this workspace-relative directory; returned paths still use the workspace root. */
  readonly path?: string;
}

export interface WalkResult {
  readonly files: string[];
  /** True when the walk stopped at `maxFiles` with more left. */
  readonly truncated: boolean;
  /** HP-36 sixth review: folders a confined walk could not enter or verify (never silently skipped there). */
  readonly refused?: { readonly count: number; readonly code: string };
}

/**
 * HP-36 sixth review: the file system operations the walk makes, so a confined search (src/tools/builtin/heldSearch.ts)
 * runs this same walk, with the same ignore rules and pruning, inside a held folder. `list` returns null for a folder
 * the ordinary walk skips silently, or a refusal code that a confined walk reports.
 */
export interface WalkOps {
  readonly isRealDirectory: (path: string) => boolean;
  readonly list: (dir: string) => Dirent[] | null | { readonly refused: string };
  readonly fileFits: (full: string, maxFileBytes: number) => boolean;
  readonly read: (workspace: string, path: string, maxBytes: number, maxFileBytes?: number) => WorkspaceFile | null;
}

const NATIVE_OPS: WalkOps = {
  isRealDirectory: (path) => realpathSync.native(path) === path && statSync(path).isDirectory(),
  list: (dir) => {
    try {
      if (realpathSync(dir) !== dir) return null;
      const entries = readdirSync(dir, { withFileTypes: true });
      return realpathSync(dir) !== dir ? null : entries;
    } catch {
      return null; // the ordinary walk skips a folder it cannot list, as before
    }
  },
  fileFits: (full, maxFileBytes) => {
    try { return realpathSync(full) === full && lstatSync(full).isFile() && statSync(full).size <= maxFileBytes; }
    catch { return false; } // a file that vanished or cannot be checked is not listed
  },
  read: (workspace, path, maxBytes, maxFileBytes) => readWorkspaceFile(workspace, path, maxBytes, maxFileBytes)
};

export interface WorkspaceFile {
  readonly bytes: Buffer;
  readonly size: number;
  /** False when the input cap or a concurrent size change prevented a full read. */
  readonly complete: boolean;
  /** Hard links to the inode that was read, from the open descriptor: more than one means the file has other names. */
  readonly links: number;
}

/** Read only a regular, non-symlink file, with the byte bound applied before reading. */
export function readWorkspaceFile(workspace: string, path: string, maxBytes: number, maxFileBytes = maxBytes): WorkspaceFile | null {
  let descriptor: number | undefined;
  try {
    const root = realpathSync(workspace);
    const full = resolve(root, path);
    const rel = relative(root, full);
    if (rel === ".." || rel.startsWith(`..${sep}`)) return null;
    if (!lstatSync(full).isFile() || realpathSync(full) !== full) return null;
    descriptor = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const metadata = fstatSync(descriptor);
    if (!metadata.isFile() || realpathSync(full) !== full) return null;
    const current = statSync(full);
    if (current.dev !== metadata.dev || current.ino !== metadata.ino) return null;
    if (metadata.size > maxFileBytes) return { bytes: Buffer.alloc(0), size: metadata.size, complete: false, links: metadata.nlink };
    const bytes = Buffer.alloc(Math.min(metadata.size, maxBytes));
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(descriptor, bytes, offset, bytes.length - offset, offset);
      if (count === 0) break;
      offset += count;
    }
    return {
      bytes: bytes.subarray(0, offset),
      size: metadata.size,
      complete: offset === metadata.size && fstatSync(descriptor).size === metadata.size,
      links: metadata.nlink
    };
  } catch {
    return null;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

interface IgnoreRule {
  readonly base: string;
  readonly matcher: RegExp;
  readonly directoryOnly: boolean;
  readonly negate: boolean;
}

/** Git-style wildcards for ignore rules; ordinary glob patterns keep literal brackets. */
function ignoreToRegExp(pattern: string): RegExp | null {
  const literal = (char: string): string => char.replace(/[.+^${}()|[\]\\*?]/g, "\\$&");
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index] ?? "";
    if (char === "\\") {
      const escaped = pattern[++index];
      if (escaped === undefined) return null;
      source += literal(escaped);
    } else if (char === "[") {
      let end = index + 1;
      if (pattern[end] === "!" || pattern[end] === "^") end += 1;
      if (pattern[end] === "]") end += 1;
      while (end < pattern.length && pattern[end] !== "]") {
        if (pattern[end] === "\\") end += 1;
        end += 1;
      }
      if (end === pattern.length) { source += "\\["; continue; }
      let body = pattern.slice(index + 1, end);
      if (/(^|[^\\])(?:\\\\)*\[:[a-z]+:$/i.test(body)) throw new Error("unsupported POSIX named character classes in ignore rules");
      const negated = body.startsWith("!") || body.startsWith("^");
      if (negated) body = body.slice(1);
      if (body.startsWith("]")) body = `\\]${body.slice(1)}`;
      source += `(?!/)[${negated ? "^" : ""}${body}]`;
      index = end;
    } else if (char === "*") {
      const start = index;
      while (pattern[index + 1] === "*") index += 1;
      const globstar = index > start && (start === 0 || pattern[start - 1] === "/") && (index + 1 === pattern.length || pattern[index + 1] === "/");
      if (globstar && pattern[index + 1] === "/") { source += "(?:.*/)?"; index += 1; }
      else source += globstar ? ".*" : "[^/]*";
    } else source += char === "?" ? "[^/]" : literal(char);
  }
  try { return new RegExp(`^${source}$`); } catch { return null; }
}

function ignoreRules(root: string, directory: string, ops: WalkOps = NATIVE_OPS): IgnoreRule[] {
  const base = forMatching(relative(root, directory));
  const rules: IgnoreRule[] = [];
  // .ignore overrides .gitignore. POSIX named classes are refused explicitly.
  for (const name of [".gitignore", ".ignore"]) {
    const result = ops.read(root, relative(root, join(directory, name)), 64_000);
    if (result === null) continue;
    if (!result.complete) throw new Error(`ignore file ${forMatching(relative(root, join(directory, name)))} exceeded 64000 bytes or changed during reading`);
    for (let pattern of result.bytes.toString("utf8").split(/\r?\n/)) {
      pattern = pattern.replace(/\\.| +$/g, token => token.startsWith("\\") ? token : "");
      if (!pattern || pattern.startsWith("#")) continue;
      const negate = pattern.startsWith("!");
      if (negate) pattern = pattern.slice(1);
      const directoryOnly = pattern.endsWith("/");
      if (directoryOnly) pattern = pattern.slice(0, -1);
      const anchored = pattern.startsWith("/");
      if (anchored) pattern = pattern.slice(1);
      if (!pattern) continue;
      const matcher = ignoreToRegExp(!anchored && !pattern.includes("/") ? `**/${pattern}` : pattern);
      if (matcher !== null) rules.push({ base, directoryOnly, negate, matcher });
    }
  }
  return rules;
}

function ignored(path: string, isDirectory: boolean, rules: readonly IgnoreRule[]): boolean {
  let result = false;
  for (const rule of rules) {
    if (rule.directoryOnly && !isDirectory) continue;
    const local = rule.base ? path.startsWith(`${rule.base}/`) ? path.slice(rule.base.length + 1) : null : path;
    if (local !== null && rule.matcher.test(local)) result = !rule.negate;
  }
  return result;
}

/**
 * HP-36 fifth review: how a scan sees the file system. The default looks paths up under the workspace; a confined
 * search (src/tools/builtin/heldSearch.ts) supplies one that works inside a held folder.
 */
export interface SearchIo {
  readonly walk: (workspace: string, limits: WalkLimits) => WalkResult;
  readonly read: (workspace: string, path: string, maxBytes: number, maxFileBytes?: number) => WorkspaceFile | null;
  readonly modified: (workspace: string, paths: readonly string[]) => Map<string, number>;
}

/** HP-36 sixth review: the line a scan adds when a confined walk could not enter or verify some folders. */
export const refusedNotice = (refused: WalkResult["refused"]): string[] => refused === undefined ? []
  : [`[amc: incomplete: ${refused.count} folder(s) could not be entered or verified (${refused.code}); results incomplete]`];

/** Walk workspace-relative paths, pruning ignored directories before they consume the file cap. */
export function walkWorkspace(workspace: string, limits: WalkLimits, ops: WalkOps = NATIVE_OPS): WalkResult {
  const root = realpathSync.native(workspace);
  const protectedIds = protectedDirectoryIdentities(root);
  const files: string[] = [];
  const start = resolve(root, limits.path ?? ".");
  const startPath = relative(root, start);
  if (startPath === ".." || startPath.startsWith(`..${sep}`) || isAbsolute(startPath)) {
    throw new Error(`search path escapes the workspace: ${limits.path}`);
  }
  if (!ops.isRealDirectory(start)) {
    throw new Error(`search path must be a workspace directory: ${limits.path}`);
  }
  // A scoped walk inherits ignore rules from each ancestor without visiting unrelated files.
  const inherited: IgnoreRule[] = [];
  let ancestor = root;
  for (const segment of startPath === "" ? [] : startPath.split(sep)) {
    if (!limits.includeIgnored) inherited.push(...ignoreRules(root, ancestor, ops));
    ancestor = join(ancestor, segment);
    if (skipDirectory(segment, ancestor, protectedIds) || ignored(forMatching(relative(root, ancestor)), true, inherited)) {
      return { files, truncated: false };
    }
  }
  const queue: { dir: string; rules: readonly IgnoreRule[] }[] = [{ dir: start, rules: inherited }];
  let refused: WalkResult["refused"];

  while (queue.length > 0) {
    const next = queue.shift();
    if (next === undefined) break;
    const { dir } = next;
    const entries = ops.list(dir);
    if (entries === null) continue;
    if (!Array.isArray(entries)) { refused = { count: (refused?.count ?? 0) + 1, code: refused?.code ?? entries.refused }; continue; }
    const rules = limits.includeIgnored ? [] : [...next.rules, ...ignoreRules(root, dir, ops)];
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const path = relative(root, full);
      if (ignored(forMatching(path), entry.isDirectory(), rules)) continue;
      if (entry.isDirectory()) {
        if (!skipDirectory(entry.name, full, protectedIds)) queue.push({ dir: full, rules });
        continue;
      }
      if (!entry.isFile()) continue;
      if (files.length >= limits.maxFiles) return { files, truncated: true, ...(refused === undefined ? {} : { refused }) };
      if (!ops.fileFits(full, limits.maxFileBytes)) continue;
      files.push(path);
    }
  }
  return { files, truncated: false, ...(refused === undefined ? {} : { refused }) };
}

/**
 * Match a path against a glob.
 *
 * Supports `*` within a segment, `**` across segments, and `?`. The pattern is
 * escaped first and the wildcards reintroduced afterwards, so a pattern
 * containing regex metacharacters matches them literally instead of being
 * silently reinterpreted as a regular expression.
 */
export function globToRegExp(pattern: string): RegExp {
  const DIRSTAR = "\u0000DIRSTAR\u0000";
  const GLOBSTAR = "\u0000GLOBSTAR\u0000";
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .split("**/").join(DIRSTAR)
    .split("**").join(GLOBSTAR)
    .split("*").join("[^/]*")
    .split("?").join("[^/]")
    .split(DIRSTAR).join("(?:.*/)?")
    .split(GLOBSTAR).join(".*");
  return new RegExp(`^${escaped}$`);
}

/** Normalise a walked path for matching on any platform. */
export function forMatching(path: string): string {
  return sep === "/" ? path : path.split(sep).join("/");
}

export interface DirectoryEntry {
  readonly name: string;
  readonly kind: "file" | "directory" | "symlink" | "other";
  /** Bytes for a file; null otherwise. */
  readonly size: number | null;
}

export interface DirectoryListing {
  readonly entries: readonly DirectoryEntry[];
  /** Entries beyond `maxEntries`, dropped after sorting by name. */
  readonly dropped: number;
  /** Entries the repository ignore rules hid (0 with `includeIgnored`). */
  readonly ignored: number;
  /** True when the directory itself, or an ancestor, is ignored: nothing is listed, as the walk lists nothing there. */
  readonly directoryIgnored: boolean;
}

/**
 * One directory level (SH-TOOLS-02 `ls`), under the same ignore rules the walk applies: every ancestor's `.gitignore`
 * and `.ignore` are inherited, and an ignored directory (or one below an ignored ancestor) lists nothing, so `ls`
 * hides what `glob` hides. The caller has already resolved `directory` inside the workspace and refused the protected
 * directories; `.git`/`.amc` entries inside it, whatever their kind (a `.git` file, a link named `.amc`), are left out
 * by name and, for real entries, by identity.
 *
 * ponytail: one `readdirSync` sorted in memory, so a directory of a million entries costs a million names before the
 * cap applies; move it to the search worker with a deadline if that ever matters.
 */
export function listDirectory(workspace: string, directory: string, limits: { readonly includeIgnored?: boolean; readonly maxEntries: number }): DirectoryListing {
  const root = realpathSync.native(workspace);
  const protectedIds = protectedDirectoryIdentities(root);
  const relativeDir = relative(root, directory);
  const rules: IgnoreRule[] = [];
  if (!limits.includeIgnored) {
    let ancestor = root;
    rules.push(...ignoreRules(root, ancestor));
    for (const segment of relativeDir === "" ? [] : relativeDir.split(sep)) {
      ancestor = join(ancestor, segment);
      if (ignored(forMatching(relative(root, ancestor)), true, rules)) return { entries: [], dropped: 0, ignored: 0, directoryIgnored: true };
      rules.push(...ignoreRules(root, ancestor));
    }
  }
  let ignoredCount = 0;
  const entries: DirectoryEntry[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(directory, entry.name);
    const isDirectory = entry.isDirectory();
    // A protected name is left out whatever the entry is (a `.git` file, a link named `.amc`). The wider alias shapes
    // (trailing dot or space, `name:stream`, `NAME~1`) are left out for directories only, as the walk skips them; a file
    // so named is an ordinary file glob and grep still see. Identity is checked for real directories: a link's identity is
    // its target's, and ls never follows links.
    if (isDirectory ? aliasedSegmentReason(entry.name) !== null : isProtectedDirectoryName(entry.name)) continue;
    if (isDirectory && protectedIds.size > 0 && protectedIds.has(fileIdentity(full) ?? "")) continue;
    if (ignored(forMatching(relative(root, full)), isDirectory, rules)) { ignoredCount++; continue; }
    const kind = entry.isSymbolicLink() ? "symlink" : isDirectory ? "directory" : entry.isFile() ? "file" : "other";
    let size: number | null = null;
    if (kind === "file") {
      try { size = lstatSync(full).size; } catch { size = null; }
    }
    entries.push({ name: entry.name, kind, size });
  }
  const shown = entries.slice(0, limits.maxEntries);
  return { entries: shown, dropped: entries.length - shown.length, ignored: ignoredCount, directoryIgnored: false };
}

/** Modification times for sorting glob results newest first; a file that vanished sorts last. */
export function modifiedAt(workspace: string, paths: readonly string[]): Map<string, number> {
  const times = new Map<string, number>();
  for (const path of paths) {
    try { times.set(path, lstatSync(join(workspace, path)).mtimeMs); } catch { times.set(path, -1); }
  }
  return times;
}

/** The ordinary file system view: paths looked up under the workspace. */
export const WORKSPACE_IO: SearchIo = { walk: walkWorkspace, read: readWorkspaceFile, modified: modifiedAt };
