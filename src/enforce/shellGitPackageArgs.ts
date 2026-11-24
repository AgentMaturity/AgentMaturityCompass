/**
 * Allow-lists for git and the package managers. Every option is matched exactly (an abbreviation is simply not on
 * a list), and anything not listed needs exact-call approval.
 *
 * Option notation: `-x` / `--name` take no value; `-x=` / `--name=` take a required value (`--name=value`, or the
 * next word, which is refused when it starts with `-`; a short one only as the last letter of a cluster); `-x?` /
 * `--name?` take an optional value, attached only (`--stat=80`, `-U5`), and never consume the next word. Options the
 * real program declares with an optional value are marked `?`, so the parser never swallows the next option.
 */
type OptionTable = ReadonlyMap<string, "flag" | "value" | "optional">;

function options(spec: string): OptionTable {
  return new Map(spec.split(/\s+/u).filter(Boolean).map(item => item.endsWith("=") ? [item.slice(0, -1), "value"]
    : item.endsWith("?") ? [item.slice(0, -1), "optional"] : [item, "flag"]));
}

const shared = "-q --quiet -v --verbose";
const diffOptions = "-p --patch --stat? --shortstat --numstat --name-only --name-status --color? --no-color --color-words? -w "
  + "--ignore-all-space -b --ignore-space-change --word-diff? -U? --unified? --check --exit-code -R --diff-filter= --relative? "
  + "-M? --find-renames? --minimal --patience --histogram --raw --summary -z --no-ext-diff --no-textconv";
const logOptions = `${diffOptions} --oneline --graph --decorate? --no-decorate --all --branches? --tags? --remotes? --reverse `
  + "--no-merges --merges --first-parent --follow -n= --max-count= --since= --until= --after= --before= --author= "
  + "--committer= --grep= -S= -G= --format? --pretty? --abbrev-commit --abbrev? --date? --left-right --cherry-pick -i "
  + "--regexp-ignore-case -L= --source --simplify-by-decoration --relative-date --boundary -g --walk-reflogs -m --cc";
const reviewOptions = "--continue --abort --skip --quit";

const gitOptions = (spec: string): OptionTable => options(`${shared} ${spec}`);

// The everyday subcommands and the options known to change nothing about what runs or where files are written.
const gitSubcommands: Readonly<Record<string, OptionTable>> = {
  status: gitOptions("-s --short -b --branch --porcelain? --long -u? --untracked-files? --ignored? -z --show-stash --ahead-behind --no-ahead-behind"),
  diff: gitOptions(`${diffOptions} --cached --staged --merge-base`),
  log: gitOptions(logOptions),
  show: gitOptions(`${logOptions} --no-patch -s`),
  add: gitOptions("-A --all -u --update -p --patch -N --intent-to-add -f --force -n --dry-run --ignore-errors"),
  restore: gitOptions("--staged -S --worktree -W --source= -s= -p --patch --ours --theirs"),
  rm: gitOptions("--cached -r -f --force -n --dry-run --ignore-unmatch"),
  mv: gitOptions("-f --force -n --dry-run -k"),
  commit: gitOptions("-m= --message= -a --all --amend --no-edit -s --signoff --no-verify -n --allow-empty --allow-empty-message "
    + "-F= --file= --fixup= --squash= -p --patch --author= --date= --only -o --include -i"),
  checkout: gitOptions("-b= -B= -t --track --no-track -f --force --ours --theirs --detach --orphan= -m --merge"),
  switch: gitOptions("-c= -C= --create= --force-create= -d --detach -f --force --discard-changes -t --track --no-track --orphan= -m --merge --guess --no-guess"),
  branch: gitOptions("-a --all -r --remotes -d -D --delete -m -M --move -c -C --copy -f --force -u= --set-upstream-to= "
    + "--unset-upstream --list -l --show-current --contains --no-contains --merged --no-merged --sort= --format= --color? --no-color"),
  tag: gitOptions("-a --annotate -m= --message= -d --delete -l --list -n? -f --force --sort= --contains --no-contains --points-at? --format= --merged --no-merged"),
  merge: gitOptions(`--no-ff --ff --ff-only --squash --no-squash --no-commit --commit -m= --message= --no-edit `
    + `--allow-unrelated-histories --stat --no-stat -n --no-verify -X= --strategy-option= --autostash --no-autostash ${reviewOptions}`),
  rebase: gitOptions(`--onto= --autosquash --no-autosquash --autostash --no-autostash --keep-base --update-refs --no-verify --root -f --force-rebase ${reviewOptions}`),
  "cherry-pick": gitOptions(`-x -n --no-commit -m= --mainline= -s --signoff --ff --allow-empty --keep-redundant-commits ${reviewOptions}`),
  revert: gitOptions(`-n --no-commit --no-edit -m= --mainline= -s --signoff ${reviewOptions}`),
  reset: gitOptions("--hard --soft --mixed --keep --merge -p --patch -N"),
  stash: gitOptions("-u --include-untracked -a --all -k --keep-index --no-keep-index -m= --message= -p --patch --index --staged -S"),
  fetch: gitOptions("--all -p --prune -P --prune-tags -t --tags --no-tags --depth= --unshallow --dry-run -f --force --multiple"),
  pull: gitOptions("-r --rebase --no-rebase --ff-only --ff --no-ff --squash --no-commit --autostash --no-autostash -p --prune "
    + "-t --tags --all --depth= --no-edit --allow-unrelated-histories --no-verify"),
  push: gitOptions("-u --set-upstream --force-with-lease? --force-if-includes -f --force --tags --follow-tags -d --delete --dry-run "
    + "-n --no-verify --all --prune --atomic"),
  remote: gitOptions("--tags --no-tags -t= -m= --push --add --delete --all --dry-run"),
  "rev-parse": gitOptions("--abbrev-ref? --show-toplevel --git-dir --absolute-git-dir --git-common-dir --is-inside-work-tree "
    + "--is-bare-repository --short? --verify --symbolic-full-name --show-prefix --show-cdup --all --branches --tags"),
  "rev-list": gitOptions("--count --all --max-count= -n= --left-right --reverse --no-merges --merges --first-parent --since= --until= --author= --objects"),
  "ls-files": gitOptions("-o --others --exclude-standard -c --cached -d --deleted -m --modified -i --ignored -s --stage -u --unmerged -z --full-name --error-unmatch -t --directory --exclude="),
  "ls-tree": gitOptions("-r -t -d -l --long --name-only --name-status --full-name --full-tree -z --abbrev? --format="),
  "cat-file": gitOptions("-p -t -s -e"),
  blame: gitOptions("-L= -w -M? -C? -e --show-email -s -l -t --date? --porcelain --line-porcelain -p --root"),
  describe: gitOptions("--tags --always --abbrev? --long --dirty? --exact-match --match= --exclude= --contains --all --first-parent"),
  shortlog: gitOptions("-s --summary -n --numbered -e --email -c --committer --since= --until= --all --no-merges --group="),
  reflog: gitOptions("-n= --max-count= --date? --all --oneline --format? --pretty?"),
  grep: gitOptions("-n --line-number -i --ignore-case -w --word-regexp -l --files-with-matches -L --files-without-match -c --count "
    + "-e= -E -F -P -G -v --invert-match --untracked --cached -h -H --break --heading -p -W -A= -B= -C= --and --or --not "
    + "--all-match --max-depth= -I --color? --no-color -o --only-matching"),
  clean: gitOptions("-n --dry-run -f --force -d -x -X -e= --exclude="),
  "merge-base": gitOptions("--is-ancestor --all --octopus --independent --fork-point"),
  "symbolic-ref": gitOptions("--short -d --delete"),
  "for-each-ref": gitOptions("--format= --sort= --count= --points-at= --merged? --no-merged? --contains? --no-contains?"),
  "name-rev": gitOptions("--name-only --tags --always --refs= --all --no-undefined"),
  "diff-tree": gitOptions("-r --no-commit-id --name-only --name-status --stat? -p --root -z -M? --diff-filter="),
  "show-ref": gitOptions("--heads --tags --head -d --dereference -s --hash? --verify --abbrev?"),
};
const countable = new Set(["log", "show", "reflog", "rev-list", "shortlog"]);

/** How many words a short cluster consumes after itself (0 or 1), or -1 when a letter is not listed. */
function shortCluster(table: OptionTable, word: string): number {
  for (let at = 1; at < word.length; at++) {
    const kind = table.get(`-${word[at]}`);
    if (kind === undefined) return -1;
    // An optional value is the rest of the cluster (`-U5`, `-uno`).
    if (kind === "optional") return 0;
    // A required value only for the last letter, as the next word.
    if (kind === "value") return at === word.length - 1 ? 1 : -1;
  }
  return 0;
}

/**
 * Parse option words against a table: the operands, or null when any word is not a listed form.
 *
 * Parsing model. Every dash-led word before `--` is read as an option, wherever it stands, and must be listed:
 * - git porcelain and revision commands (status, add, commit, diff, log, show, rev-list, ...) permute options and
 *   operands until `--`, so this is exactly what git does;
 * - `git remote` and `git stash` stop at their first operand (the sub-subcommand) and then permute: reading every
 *   word as an option is stricter, because a listed option is harmless as an operand too, and a value word that
 *   starts with `-` is refused;
 * - npm and pnpm permute until `--`; Yarn hands the words after a script name to the script, where a listed option
 *   is again harmless. `git config` stops at its first operand and is matched by exact shape instead.
 * After `--`, every word is an operand for all of them.
 */
function parsedOperands(table: OptionTable, words: readonly string[], counts = false): string[] | null {
  const operands: string[] = [];
  for (let at = 0; at < words.length; at++) {
    const word = words[at]!;
    if (word === "--") return [...operands, ...words.slice(at + 1)];
    if (!word.startsWith("-") || word === "-") { operands.push(word); continue; }
    if (counts && /^-\d+$/u.test(word)) continue;
    let consumed: number;
    if (word.startsWith("--")) {
      const equals = word.indexOf("=");
      const kind = table.get(equals === -1 ? word : word.slice(0, equals));
      if (kind === undefined || (kind === "flag" && equals !== -1)) return null;
      consumed = kind === "value" && equals === -1 ? 1 : 0;
    } else {
      consumed = shortCluster(table, word);
      if (consumed < 0) return null;
    }
    // The real program would read a dash-led word as its next option, not as this one's value.
    if (consumed === 1 && (words[at + 1] === undefined || words[at + 1]!.startsWith("-"))) return null;
    at += consumed;
  }
  return operands;
}

const configScopes = new Set(["--global", "--local", "--system", "--worktree"]);
const configKey = /^[A-Za-z][A-Za-z0-9.-]*$/u;

/**
 * `git config` stops reading options at its first operand (`git config a.b --get` writes the value `--get`), so only
 * these exact shapes are reads: `[scope] --get <key> [<pattern>]`, `[scope] --get-all <key> [<pattern>]`,
 * `[scope] --list`, `[scope] -l`.
 */
function ordinaryGitConfig(rest: readonly string[]): boolean {
  const at = configScopes.has(rest[0] ?? "") ? 1 : 0;
  const [mode, ...operands] = rest.slice(at);
  if (mode === "--list" || mode === "-l") return operands.length === 0;
  if (mode !== "--get" && mode !== "--get-all") return false;
  return (operands.length === 1 || operands.length === 2) && configKey.test(operands[0]!)
    && !operands.some(word => word.startsWith("-"));
}

/** `--no-pager`/`-P` may lead; then an everyday subcommand whose every option is listed for it. */
export function ordinaryGitArgs(argv: readonly string[]): boolean {
  let start = 0;
  while (argv[start] === "--no-pager" || argv[start] === "-P") start++;
  const [subcommand, ...rest] = argv.slice(start);
  if (subcommand === "config") return ordinaryGitConfig(rest);
  if (subcommand === undefined || !Object.hasOwn(gitSubcommands, subcommand)) return false;
  const table = gitSubcommands[subcommand]!;
  const operands = parsedOperands(table, rest, countable.has(subcommand));
  return operands !== null && !operands.some(word => /^(?:ext|fd)::/u.test(word));
}

// Each manager's own harmless options: `-w` takes a workspace name in npm but is the workspace-root switch in pnpm.
const packageOptions: Readonly<Record<string, OptionTable>> = {
  npm: options("--silent -s --if-present --workspace= -w= --workspaces"),
  pnpm: options("--silent -s --if-present -w --workspace-root -r --recursive"),
  yarn: options("--silent -s"),
  pipx: options(""),
};
// Verbs that fetch, link or pack code named by an operand: only the bare form (from the lockfile or the workspace).
const fetchingVerbs = new Set(["install", "ci", "publish", "pack"]);

/** A listed verb first, then only that manager's listed options before `--`; script arguments follow `--`. */
export function packageArgs(manager: string, verbs: readonly string[]): (argv: readonly string[]) => boolean {
  const table = packageOptions[manager] ?? options("");
  return argv => {
    const [verb, ...rest] = argv;
    if (verb === undefined || !verbs.includes(verb)) return false;
    if (fetchingVerbs.has(verb)) return rest.every(word => ["--silent", "-s"].includes(word));
    return parsedOperands(table, rest) !== null;
  };
}
