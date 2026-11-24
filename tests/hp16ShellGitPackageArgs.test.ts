import { describe, expect, it } from "vitest";
import { ordinaryGitArgs, packageArgs } from "../src/enforce/shellGitPackageArgs.js";

// Literal argument vectors only. Nothing here runs git or a package manager.
const words = (line: string): string[] => line.split(" ").filter(Boolean);

const ordinaryGit = [
  "status", "status --short", "diff", "diff --stat HEAD~1", "log --oneline -5", "add src/a.ts", "commit -m fix",
  "commit -s -m fix", "checkout -b topic", "branch -a", "fetch origin", "pull --rebase", "pull --ff-only origin main",
  "push -u origin topic", "stash pop", "show HEAD", "rev-parse HEAD", "ls-files", "merge --no-ff topic",
  "rebase -i HEAD~3", "rebase main", "grep -n TODO", "submodule update --init", "bisect start", "clone --depth 1 repo",
  "format-patch HEAD~1 --stdout", "cherry-pick -x abc", "config user.name", "config --get remote.origin.url",
  "config --list", "config --global user.email a@b", "config set user.name fixture", "config get user.name",
  "config --get-regexp alias", "worktree add ../wt", "tag v1",
];
const reviewGit = [
  "", "-C sub status", "-c alias.x=!id x", "--exec-path=/tmp status", "--git-dir=/tmp/g status", "fixture-alias",
  "help log", "submodule foreach id", "bisect run ./t.sh", "filter-branch HEAD", "rebase --exec id main",
  "rebase -x id main", "rebase -ix id main", "difftool HEAD", "mergetool", "grep -O TODO", "grep --open-files-in-pager=id x",
  "grep -nO TODO", "config alias.x !id", "config core.sshCommand id", "config --global core.pager id", "config -e",
  "config --edit", "config edit", "config --default user.name alias.x !id", "config --file x user.name y",
  "config set core.hooksPath h", "config --unset core.pager", "config --add filter.x.clean id", "fetch --upload-pack=id origin",
  "push --receive-pack=id origin", "diff --ext-diff", "log --output=/tmp/o", "clone -u id repo", "clone -c core.x=y repo",
  "clone --config core.x=y repo", "clone --template=/tmp/t repo", "clone ext::sh", "fetch fd::3", "format-patch -o /tmp HEAD~1",
  "merge -s fixture topic", "pull --strategy=fixture", "revert -sfoo abc", "archive --exec=id --remote=x HEAD",
];

describe("git arguments", () => {
  it.each(ordinaryGit)("keeps git %s ordinary", line => expect(ordinaryGitArgs(words(line))).toBe(true));
  it.each(reviewGit)("requires review for git %s", line => expect(ordinaryGitArgs(words(line))).toBe(false));
});

const npm = packageArgs(["run", "test", "install", "ci", "ls", "publish", "pack", "add", "link"]);
const ordinaryNpm = [
  "test", "test -- --watch", "test -- --script-shell=x", "run build", "run lint --silent", "run --if-present build",
  "install", "ci", "ci --omit=dev", "install --no-audit --no-fund", "install --frozen-lockfile", "ls --depth=0",
  "ls lodash", "publish", "pack", "run build --workspace=web", "test -s",
];
const reviewNpm = [
  "", "exec x", "--prefix x test", "test --script-shell=./evil.sh", "test --node-options=--require=x", "run build --call=id",
  "test -c id", "install --userconfig=x", "install --globalconfig=x", "ci --registry=https://x", "install --ignore-scripts=false",
  "run build --shell=id", "test --scripts-prepend-node-path", "test --init-module=x", "install --cafile=x",
  "install --fixture-registry=x", "install lodash", "install ./local", "install git+https://x", "install x.tgz",
  "ci lodash", "add lodash", "link ../pkg", "publish ./folder", "pack lodash", "install -- lodash", "test --fixture",
  "run build -w web", "test --loglevel=bad;value",
];

describe("package manager arguments", () => {
  it.each(ordinaryNpm)("keeps npm %s ordinary", line => expect(npm(words(line))).toBe(true));
  it.each(reviewNpm)("requires review for npm %s", line => expect(npm(words(line))).toBe(false));
});
