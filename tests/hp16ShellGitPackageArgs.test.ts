import { describe, expect, it } from "vitest";
import { ordinaryGitArgs, packageArgs } from "../src/enforce/shellGitPackageArgs.js";

// Literal argument vectors only. Nothing here runs git or a package manager.
const words = (line: string): string[] => line.split(" ").filter(Boolean);

const ordinaryGit = [
  "status", "status --short", "status -sb", "status -uno", "status --porcelain=v2", "--no-pager log --oneline -5",
  "-P diff", "diff", "diff --stat HEAD~1", "diff --cached --name-only", "diff -U3 a b", "diff --color=always",
  "log --oneline -5", "log -n 3", "log --format=%H --since=2.weeks", "log --author sam", "log -S needle",
  "show --stat HEAD", "show -s --format=%s", "add src/a.ts", "add -A", "add -p", "commit -m fix", "commit -am fix",
  "commit -s -m fix", "commit --amend --no-edit", "commit --message=fix --no-verify", "checkout -b topic",
  "checkout -- src/a.ts", "switch -c topic", "restore --staged a", "restore -s HEAD~1 a", "branch -a", "branch -vv",
  "branch -D old", "branch -u origin/main", "tag -a v1 -m release", "fetch origin", "fetch --all --prune",
  "pull --rebase", "pull --ff-only origin main", "push -u origin topic", "push --force-with-lease", "push --force-with-lease=main",
  "stash pop", "stash push -m wip", "stash show -p", "merge --no-ff topic", "merge -X ours topic", "rebase main",
  "rebase --continue", "rebase --onto main old", "cherry-pick -x abc", "revert --no-edit abc", "reset --hard HEAD~1",
  "rev-parse --abbrev-ref HEAD", "rev-parse --show-toplevel", "rev-list --count HEAD", "ls-files --others --exclude-standard",
  "ls-tree -r HEAD", "cat-file -p HEAD", "blame -L 1,20 a.ts", "describe --tags --always", "shortlog -sn",
  "reflog -5", "grep -n TODO", "grep -nie todo", "clean -fd", "merge-base main topic", "symbolic-ref --short HEAD",
  "for-each-ref --format=%(refname) refs/heads", "name-rev --name-only HEAD", "diff-tree -r --name-only HEAD",
  "show-ref --heads", "config --get remote.origin.url", "config --get-all remote.origin.fetch", "config --list",
  "config -l", "config --global --get user.name", "config --system --get core.editor", "config --worktree --list",
  "config --get-all remote.origin.fetch +refs", "diff -U5", "diff --unified=5", "blame -M90 a.ts", "remote -v", "remote add upstream https://example.invalid/r.git",
];
const reviewGit = [
  "", "-C sub status", "-c alias.x=!id x", "--exec-path=/tmp status", "--git-dir=/tmp/g status", "--work-tree=/tmp status",
  "--config-env=core.pager=P log", "fixture-alias", "help log", "submodule update --init", "submodule foreach id",
  "bisect run ./t.sh", "filter-branch HEAD", "difftool HEAD", "mergetool", "archive -o /tmp/a.tar HEAD",
  "archive --output=/tmp/a HEAD", "format-patch -o /tmp HEAD~1", "format-patch --output-directory=/tmp HEAD~1",
  "bundle create /tmp/b HEAD", "worktree add ../wt", "clone https://example.invalid/r.git /tmp/x", "init /tmp/x",
  "am x.patch", "apply x.patch", "daemon", "gc", "hook run pre-commit", "credential fill", "send-email x", "svn fetch",
  "p4 sync", "instaweb", "web--browse x", "ls-remote -u id origin", "ls-remote --upload-pack=id origin",
  "rebase -i HEAD~3", "rebase -x id main", "rebase --exec id main", "rebase --exe=id main", "rebase -s fixture main",
  "grep -O TODO", "grep --open-files-in-pager=id x", "grep -nO TODO",
  "fetch --upload-pack=id origin", "fetch --upload-pa=id origin", "fetch --upload=id origin", "fetch --up=id origin",
  "push --receive-pack=id origin", "push --receive-p=id origin", "push --rec=id origin", "push --exec=id origin",
  "push --exe=id origin", "diff --ext-diff", "diff --ext", "diff --output=/tmp/o", "diff --out=/tmp/o", "log --output=/tmp/o",
  "log --outp=/tmp/o", "diff --textconv", "pull --strategy=fixture", "merge -s fixture topic", "merge --strat=fixture topic",
  "fetch ext::sh", "push fd::3", "remote add evil ext::sh", "fetch -- ext::sh", "config alias.x !id", "config user.name",
  "config user.name fixture", "config --global user.email a@b", "config core.sshCommand id", "config color.ui.x.y z",
  "config --rename-section a b", "config --remove-section a", "config --unset user.name", "config -e", "config --edit",
  "config --get", "config --get a b c", "config --list extra", "config --get-regexp alias", "config --file x --get y",
  "status --fixture", "status -x", "log -n", "commit -m", "commit -am", "status --short=1", "log -Z",
  "cat-file --textconv HEAD:a", "cat-file --filters HEAD:a", "checkout --orphan", "log --since",
  "log -n3", "commit -mfix", "diff -U --output=x", "diff --unified --output=x", "diff -U --output x", "commit -m --output=x",
  "commit -m -c", "log --author --exec=x", "log -n --output=x", "grep -e --open-files-in-pager=id x", "branch -u --upload-pack=x",
  "config --get-all a b c", "config --get user.name --list", "config -f x --get y", "config --blob x --get y",
  "config --get --file=x y", "config -l --show-origin", "config --list a", "checkout -b -c",
  "config core.hooksPath --get", "config -- a.b --get", "config a.b c --get", "config --global --local --list",
  "config --get -- a.b", "config --get 1abc", "config --get-all a.b -x", "config --list --global", "config --get a.b --global",
];

describe("git arguments", () => {
  it.each(ordinaryGit)("keeps git %s ordinary", line => expect(ordinaryGitArgs(words(line))).toBe(true));
  it.each(reviewGit)("requires review for git %s", line => expect(ordinaryGitArgs(words(line))).toBe(false));
});

const npm = packageArgs("npm", ["run", "test", "install", "ci", "ls", "publish", "pack"]);
const ordinaryNpm = [
  "test", "test -- --watch", "test -- --script-shell=x", "run build", "run lint --silent", "run --if-present build",
  "install", "ci", "ci --silent", "ls", "ls lodash", "publish", "pack", "run build --workspace=web", "run build --workspace web",
  "run build -w web", "test --workspaces", "test -s",
];
const reviewNpm = [
  "", "exec x", "--prefix x test", "test --script-shell=./evil.sh", "test --script-sh=./evil.sh", "test --node-options=x",
  "run build --call=id", "test -c id", "install --userconfig=x", "install --globalconfig=x", "ci --registry=https://x",
  "install --ignore-scripts=false", "run build --shell=id", "test --pre=/tmp", "test --prefix=/tmp", "install --cafile=x",
  "install lodash", "install ./local", "install git+https://x", "install x.tgz", "ci lodash", "ci --omit=dev",
  "install --frozen-lockfile", "install --no-audit", "publish ./folder", "pack lodash", "install -- lodash", "test --fixture",
  "run build -w", "run build --workspace", "test --silent=false", "ls --depth=0", "add lodash", "link ../pkg",
  "run build --workspace --script-shell=x", "run build -w --script-shell=x", "run build -w -c",
];

describe("package manager arguments", () => {
  it.each(ordinaryNpm)("keeps npm %s ordinary", line => expect(npm(words(line))).toBe(true));
  it.each(reviewNpm)("requires review for npm %s", line => expect(npm(words(line))).toBe(false));

  it("reads each manager's own options", () => {
    const pnpm = packageArgs("pnpm", ["run", "test"]);
    expect(pnpm(words("run build -w"))).toBe(true);
    expect(pnpm(words("run build -r --silent"))).toBe(true);
    expect(pnpm(words("run build -w --script-shell=x"))).toBe(false);
    expect(pnpm(words("run build --workspace=web"))).toBe(false);
    const yarn = packageArgs("yarn", ["run", "test"]);
    expect(yarn(words("test --silent"))).toBe(true);
    expect(yarn(words("test -w web"))).toBe(false);
    expect(packageArgs("fixture-manager", ["test"])(words("test --silent"))).toBe(false);
  });
});

// A seeded generator: sequences of allowed option words, their values and hostile option words, never run.
function generator(seed: number): () => number {
  let state = seed;
  return () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; };
}
const hostileWords = ["--output=x", "--exec=x", "-c", "--upload-pack=x", "--script-shell=x", "--outp=x", "--exe=x"];
const allowedWords: Readonly<Record<string, readonly string[]>> = {
  "git diff": ["--stat", "-U3", "-U", "--unified", "--cached", "-w", "--color=always", "--word-diff", "-M", "src/a.ts", "HEAD"],
  "git log": ["--oneline", "-n", "5", "--author", "sam", "--format=%H", "-3", "--graph", "--stat", "-S", "needle"],
  "git commit": ["-m", "msg", "-a", "--amend", "--no-edit", "-s", "--author", "sam", "-am", "msg2"],
  "npm run": ["build", "--silent", "--if-present", "-w", "web", "--workspace", "api", "--workspaces"],
};

describe("hostile option words anywhere before --", () => {
  it.each(Object.keys(allowedWords))("make %s need review in 400 generated sequences", prefix => {
    const random = generator(prefix.length * 7919);
    const pool = allowedWords[prefix]!;
    const [program, verb] = prefix.split(" ") as [string, string];
    const judge = (argv: string[]) => program === "git" ? ordinaryGitArgs([verb, ...argv]) : npm([verb, ...argv]);
    for (let round = 0; round < 400; round++) {
      const sequence = Array.from({ length: 1 + Math.floor(random() * 6) }, () => pool[Math.floor(random() * pool.length)]!);
      const hostile = hostileWords[Math.floor(random() * hostileWords.length)]!;
      sequence.splice(Math.floor(random() * (sequence.length + 1)), 0, hostile);
      expect({ sequence, ordinary: judge(sequence) }).toEqual({ sequence, ordinary: false });
    }
  });
});
