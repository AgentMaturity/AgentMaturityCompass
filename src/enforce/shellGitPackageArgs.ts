/**
 * Allow-lists for git and the package managers. A call outside these shapes needs exact-call approval: when the
 * reader is unsure, it is review.
 */

// Builtin subcommands only. Git never lets an alias shadow one of these; any other word may be an alias or `git-<x>`.
const gitSubcommands = new Set(["add", "am", "apply", "archive", "bisect", "blame", "branch", "bundle", "cat-file",
  "check-ignore", "checkout", "cherry", "cherry-pick", "clean", "clone", "commit", "config", "count-objects", "describe",
  "diff", "diff-tree", "fetch", "for-each-ref", "format-patch", "fsck", "gc", "grep", "init", "log", "ls-files",
  "ls-remote", "ls-tree", "merge", "merge-base", "mv", "notes", "pull", "push", "range-diff", "rebase", "reflog",
  "remote", "reset", "restore", "rev-list", "rev-parse", "revert", "rm", "shortlog", "show", "show-ref", "stash",
  "status", "submodule", "switch", "tag", "version", "worktree"]);
// Options that name a program, a file to write, hooks to copy or a pager, on any subcommand.
const gitRunningOption = /^--(?:exec|upload-pack|receive-pack|ext-diff|output|open-files-in-pager|extcmd|template|config|config-env)(?:=|$)/u;
// Subcommands where `-s`/`--strategy` loads `git-merge-<name>` from PATH.
const gitStrategy = new Set(["merge", "pull", "rebase", "cherry-pick", "revert"]);
// The config keys an agent may write. Anything else (alias.*, core.sshCommand, filter.*, ...) can name a program.
const gitSafeConfigKey = /^(?:user\.(?:name|email)|init\.defaultbranch|pull\.(?:rebase|ff)|push\.(?:default|autosetupremote)|fetch\.prune|color\.[a-z.]+|advice\.[a-z]+|merge\.conflictstyle|rerere\.enabled|core\.(?:autocrlf|filemode|ignorecase|quotepath|eol)|commit\.gpgsign|tag\.gpgsign|log\.[a-z]+|status\.[a-z]+|rebase\.(?:autosquash|autostash))$/iu;
const gitConfigWrites = new Set(["--add", "--replace-all", "--unset", "--unset-all", "--rename-section", "--remove-section"]);

function ordinaryGitConfig(rest: readonly string[]): boolean {
  if (rest.some(word => word === "-e" || word === "--edit" || word === "edit")) return false;
  const operands = rest.filter(word => !word.startsWith("-"));
  const writes = rest.some(word => gitConfigWrites.has(word)) || ["set", "unset"].includes(operands[0] ?? "");
  if (!writes && (operands.length <= 1 || ["get", "list"].includes(operands[0]!))) return true;
  // An option that takes a value (`--default`, `--file`, ...) would shift which operand is the key.
  if (rest.some(word => word.startsWith("-") && !gitConfigWrites.has(word) && !["--global", "--local"].includes(word))) return false;
  const key = ["set", "unset"].includes(operands[0] ?? "") ? operands[1] : operands[0];
  return key !== undefined && gitSafeConfigKey.test(key);
}

function gitSubcommandRuns(subcommand: string, rest: readonly string[]): boolean {
  const first = rest.find(word => !word.startsWith("-"));
  switch (subcommand) {
    case "submodule": return first === "foreach";
    case "bisect": return first === "run";
    case "rebase": return rest.some(word => /^-[^-]*x/u.test(word));
    case "grep": return rest.some(word => /^-[^-]*O/u.test(word));
    case "clone": return rest.some(word => /^-[^-]*[uc]/u.test(word) || /^(?:ext|fd)::/u.test(word));
    case "format-patch": return rest.some(word => /^-[^-]*o/u.test(word));
    case "config": return !ordinaryGitConfig(rest);
    default: return gitStrategy.has(subcommand) && rest.some(word => /^-[^-]*s/u.test(word) || word.startsWith("--strategy"));
  }
}

/** A builtin subcommand first (no global option before it), and no option or subcommand that runs a program. */
export function ordinaryGitArgs(argv: readonly string[]): boolean {
  const [subcommand, ...rest] = argv;
  if (subcommand === undefined || !gitSubcommands.has(subcommand)) return false;
  return !rest.some(word => gitRunningOption.test(word) || /^(?:ext|fd)::/u.test(word)) && !gitSubcommandRuns(subcommand, rest);
}

// Package-manager flags known not to change what runs. npm reads any other `--name=value` as a config override.
const safePackageFlag = /^(?:-[sqD]|--(?:silent|quiet|verbose|json|parseable|long|all|if-present|workspaces|include-workspace-root|no-audit|no-fund|prefer-offline|offline|legacy-peer-deps|frozen-lockfile|immutable|production|save-dev|save-exact|recursive)|--(?:loglevel|depth|omit|include|workspace)=[A-Za-z0-9@/._-]+)$/u;
// Verbs that fetch, link or pack code named by an operand, whose install scripts would then run.
const fetchingVerbs = new Set(["install", "i", "ci", "add", "update", "up", "link", "publish", "pack"]);

/** A listed verb first, only known-safe flags before `--`, and no package operand for a fetching verb. */
export function packageArgs(verbs: readonly string[]): (argv: readonly string[]) => boolean {
  return argv => {
    const [verb, ...rest] = argv;
    if (verb === undefined || !verbs.includes(verb)) return false;
    const end = rest.indexOf("--");
    const options = end === -1 ? rest : rest.slice(0, end);
    if (options.some(word => word.startsWith("-") && !safePackageFlag.test(word))) return false;
    return !fetchingVerbs.has(verb) || (end === -1 && options.every(word => word.startsWith("-")));
  };
}
