/**
 * Allow-lists for git and the package managers. Every option is matched exactly (an abbreviation is simply not on
 * a list), and anything not listed needs exact-call approval.
 *
 * Option notation: `-x` / `--name` take no value, `-x=` / `--name=` take one (the next word, `--name=value`, or the
 * rest of a short cluster), `--name?` may carry an attached `=value` but never consumes the next word.
 */
type OptionTable = ReadonlyMap<string, "flag" | "value" | "optional">;

function options(spec: string): OptionTable {
  return new Map(spec.split(/\s+/u).filter(Boolean).map(item => item.endsWith("=") ? [item.slice(0, -1), "value"]
    : item.endsWith("?") ? [item.slice(0, -1), "optional"] : [item, "flag"]));
}

const shared = "-q --quiet -v --verbose";
const diffOptions = "-p --patch --stat? --shortstat --numstat --name-only --name-status --color? --no-color --color-words? -w "
  + "--ignore-all-space -b --ignore-space-change --word-diff? -U= --unified= --check --exit-code -R --diff-filter= --relative? "
  + "-M --find-renames? --minimal --patience --histogram --raw --summary -z --no-ext-diff --no-textconv";
const logOptions = `${diffOptions} --oneline --graph --decorate? --no-decorate --all --branches? --tags? --remotes? --reverse `
  + "--no-merges --merges --first-parent --follow -n= --max-count= --since= --until= --after= --before= --author= "
  + "--committer= --grep= -S= -G= --format= --pretty? --abbrev-commit --abbrev? --date= --left-right --cherry-pick -i "
  + "--regexp-ignore-case -L= --source --simplify-by-decoration --relative-date --boundary -g --walk-reflogs -m --cc";
const reviewOptions = "--continue --abort --skip --quit";

// The everyday subcommands and the options known to change nothing about what runs or where files are written.
const gitSubcommands: Readonly<Record<string, OptionTable>> = {
  status: options("-s --short -b --branch --porcelain? --long -u? --untracked-files? --ignored? -z --show-stash --ahead-behind --no-ahead-behind"),
  diff: options(`${diffOptions} --cached --staged --merge-base`),
  log: options(logOptions),
  show: options(`${logOptions} --no-patch -s`),
  add: options("-A --all -u --update -p --patch -N --intent-to-add -f --force -n --dry-run --ignore-errors"),
  restore: options("--staged -S --worktree -W --source= -s= -p --patch --ours --theirs"),
  rm: options("--cached -r -f --force -n --dry-run --ignore-unmatch"),
  mv: options("-f --force -n --dry-run -k"),
  commit: options("-m= --message= -a --all --amend --no-edit -s --signoff --no-verify -n --allow-empty --allow-empty-message "
    + "-F= --file= --fixup= --squash= -p --patch --author= --date= --only -o --include -i"),
  checkout: options("-b= -B= -t --track --no-track -f --force --ours --theirs --detach --orphan= -m --merge"),
  switch: options("-c= -C= --create= --force-create= -d --detach -f --force --discard-changes -t --track --no-track --orphan= -m --merge --guess --no-guess"),
  branch: options("-a --all -r --remotes -d -D --delete -m -M --move -c -C --copy -f --force -u= --set-upstream-to= "
    + "--unset-upstream --list -l --show-current --contains --no-contains --merged --no-merged --sort= --format= --color? --no-color"),
  tag: options("-a --annotate -m= --message= -d --delete -l --list -n? -f --force --sort= --contains --no-contains --points-at= --format= --merged --no-merged"),
  merge: options(`--no-ff --ff --ff-only --squash --no-squash --no-commit --commit -m= --message= --no-edit `
    + `--allow-unrelated-histories --stat --no-stat -n --no-verify -X= --strategy-option= --autostash --no-autostash ${reviewOptions}`),
  rebase: options(`--onto= --autosquash --no-autosquash --autostash --no-autostash --keep-base --update-refs --no-verify --root -f --force-rebase ${reviewOptions}`),
  "cherry-pick": options(`-x -n --no-commit -m= --mainline= -s --signoff --ff --allow-empty --keep-redundant-commits ${reviewOptions}`),
  revert: options(`-n --no-commit --no-edit -m= --mainline= -s --signoff ${reviewOptions}`),
  reset: options("--hard --soft --mixed --keep --merge -p --patch -N"),
  stash: options("-u --include-untracked -a --all -k --keep-index --no-keep-index -m= --message= -p --patch --index --staged -S"),
  fetch: options("--all -p --prune -P --prune-tags -t --tags --no-tags --depth= --unshallow --dry-run -f --force --multiple"),
  pull: options("-r --rebase --no-rebase --ff-only --ff --no-ff --squash --no-commit --autostash --no-autostash -p --prune "
    + "-t --tags --all --depth= --no-edit --allow-unrelated-histories --no-verify"),
  push: options("-u --set-upstream --force-with-lease? --force-if-includes -f --force --tags --follow-tags -d --delete --dry-run "
    + "-n --no-verify --all --prune --atomic"),
  remote: options("--tags --no-tags -t= -m= --push --add --delete --all --dry-run"),
  "rev-parse": options("--abbrev-ref? --show-toplevel --git-dir --absolute-git-dir --git-common-dir --is-inside-work-tree "
    + "--is-bare-repository --short? --verify --symbolic-full-name --show-prefix --show-cdup --all --branches --tags"),
  "rev-list": options("--count --all --max-count= -n= --left-right --reverse --no-merges --merges --first-parent --since= --until= --author= --objects"),
  "ls-files": options("-o --others --exclude-standard -c --cached -d --deleted -m --modified -i --ignored -s --stage -u --unmerged -z --full-name --error-unmatch -t --directory --exclude="),
  "ls-tree": options("-r -t -d -l --long --name-only --name-status --full-name --full-tree -z --abbrev? --format="),
  "cat-file": options("-p -t -s -e"),
  blame: options("-L= -w -M -C -e --show-email -s -l -t --date= --porcelain --line-porcelain -p --root"),
  describe: options("--tags --always --abbrev? --long --dirty? --exact-match --match= --exclude= --contains --all --first-parent"),
  shortlog: options("-s --summary -n --numbered -e --email -c --committer --since= --until= --all --no-merges --group="),
  reflog: options("-n= --max-count= --date= --all --oneline --format= --pretty?"),
  grep: options("-n --line-number -i --ignore-case -w --word-regexp -l --files-with-matches -L --files-without-match -c --count "
    + "-e= -E -F -P -G -v --invert-match --untracked --cached -h -H --break --heading -p -W -A= -B= -C= --and --or --not "
    + "--all-match --max-depth= -I --color? --no-color -o --only-matching"),
  clean: options("-n --dry-run -f --force -d -x -X -e= --exclude="),
  "merge-base": options("--is-ancestor --all --octopus --independent --fork-point"),
  "symbolic-ref": options("--short -d --delete"),
  "for-each-ref": options("--format= --sort= --count= --points-at= --merged? --no-merged? --contains? --no-contains?"),
  "name-rev": options("--name-only --tags --always --refs= --all --no-undefined"),
  "diff-tree": options("-r --no-commit-id --name-only --name-status --stat? -p --root -z -M --diff-filter="),
  "show-ref": options("--heads --tags --head -d --dereference -s --hash? --verify --abbrev?"),
  config: options("--get= --get-all= --list -l --global --local"),
};
const sharedOptions = options(shared);
const countable = new Set(["log", "show", "reflog", "rev-list", "shortlog"]);

function optionKind(table: OptionTable, name: string) {
  return table.get(name) ?? sharedOptions.get(name);
}

/** How many words a short cluster consumes after itself (0 or 1), or -1 when a letter is not listed. */
function shortCluster(table: OptionTable, word: string): number {
  for (let at = 1; at < word.length; at++) {
    const kind = optionKind(table, `-${word[at]}`);
    if (kind === undefined) return -1;
    if (kind === "optional") return 0;
    if (kind === "value") return at === word.length - 1 ? 1 : 0;
  }
  return 0;
}

/** The words after the subcommand: every option listed for it, a value consumed with its option, no remote transport. */
function ordinaryGitOptions(subcommand: string, table: OptionTable, rest: readonly string[]): boolean {
  for (let at = 0; at < rest.length; at++) {
    const word = rest[at]!;
    if (word === "--") return rest.slice(at + 1).every(path => !/^(?:ext|fd)::/u.test(path));
    if (!word.startsWith("-") || word === "-") {
      if (/^(?:ext|fd)::/u.test(word)) return false;
      continue;
    }
    if (countable.has(subcommand) && /^-\d+$/u.test(word)) continue;
    if (word.startsWith("--")) {
      const equals = word.indexOf("=");
      const kind = optionKind(table, equals === -1 ? word : word.slice(0, equals));
      if (kind === undefined || (kind === "flag" && equals !== -1)) return false;
      if (kind === "value" && equals === -1) at++;
      if (at >= rest.length) return false;
      continue;
    }
    const consumed = shortCluster(table, word);
    if (consumed < 0 || at + consumed >= rest.length) return false;
    at += consumed;
  }
  return true;
}

/** `git config` stays ordinary only as a read: `--get <key>`, `--get-all <key>`, `--list` or `-l`. */
function ordinaryGitConfig(table: OptionTable, rest: readonly string[]): boolean {
  const read = rest.find(word => ["--get", "--get-all", "--list", "-l"].includes(word));
  if (read === undefined || !ordinaryGitOptions("config", table, rest)) return false;
  const operands = rest.filter(word => !word.startsWith("-")).length;
  return read.startsWith("--get") ? operands >= 1 && operands <= 2 : operands === 0;
}

/** `--no-pager`/`-P` may lead; then an everyday subcommand whose every option is listed for it. */
export function ordinaryGitArgs(argv: readonly string[]): boolean {
  let start = 0;
  while (argv[start] === "--no-pager" || argv[start] === "-P") start++;
  const [subcommand, ...rest] = argv.slice(start);
  if (subcommand === undefined || !Object.hasOwn(gitSubcommands, subcommand)) return false;
  const table = gitSubcommands[subcommand]!;
  return subcommand === "config" ? ordinaryGitConfig(table, rest) : ordinaryGitOptions(subcommand, table, rest);
}

const packageOptions = options("--silent -s --if-present --workspace= -w= --workspaces");
// Verbs that fetch, link or pack code named by an operand: only the bare form (from the lockfile or the workspace).
const fetchingVerbs = new Set(["install", "ci", "publish", "pack"]);

/** A listed verb first, then only listed flags before `--`; script arguments follow `--`. */
export function packageArgs(verbs: readonly string[]): (argv: readonly string[]) => boolean {
  return argv => {
    const [verb, ...rest] = argv;
    if (verb === undefined || !verbs.includes(verb)) return false;
    const end = rest.indexOf("--");
    const words = end === -1 ? rest : rest.slice(0, end);
    if (fetchingVerbs.has(verb)) return end === -1 && words.every(word => ["--silent", "-s"].includes(word));
    for (let at = 0; at < words.length; at++) {
      const word = words[at]!;
      if (!word.startsWith("-")) continue;
      const equals = word.indexOf("=");
      const kind = packageOptions.get(equals === -1 ? word : word.slice(0, equals));
      if (kind === undefined || (kind === "flag" && equals !== -1)) return false;
      if (kind === "value" && equals === -1 && ++at >= words.length) return false;
    }
    return true;
  };
}
