/**
 * "Prepare a pull request": title and text of one, the command that sends the branch, and the page of GitHub or GitLab
 * where the person opens it. AMC only reads the Git folder. It sends nothing and calls nobody: the person types the
 * command, and their own browser opens the page.
 */
import { realpathSync } from "node:fs";
import { projectTurnChecks } from "../agent/turnVerification.js";
import type { SandboxBackend } from "../sandbox/sandboxTypes.js";
import { chatHistory } from "../session/sessionRewindChanges.js";
import { redactSecrets } from "../shield/redaction/redactSecrets.js";
import { isClosedPath } from "./closedPaths.js";
import { askedFor } from "./commitChange.js";
import { gitIn, GitRefused, NO_GIT, SHOWN_ANYWAY } from "./fencedGit.js";
import { quoted } from "./personCommit.js";

const MOST_FILES = 50, MOST_COMMITS = 20, LONGEST_LINE = 200;

export interface GitPlace { readonly host: "github.com" | "gitlab.com"; readonly owner: string; readonly repository: string }
export interface PullRequestDraft {
  readonly title: string;
  readonly text: string;
  readonly branch: string | null;
  /** Where the branch goes, read from the address of the server. The person sees it in words, because a program can change that address. */
  readonly place: GitPlace | null;
  /** The page of the server for a new pull request. */
  readonly url: string | null;
  readonly push: string | null;
  /** What stands in the way of the last step, in words for the person, and a command that helps. */
  readonly problem: { readonly words: string; readonly command: string | null } | null;
}

/** The two usual spellings of the two servers. A name or a password in the address is dropped, and everything else gives null. */
export function placeOf(address: string): GitPlace | null {
  const found = /^(?:https:\/\/(?:[^/@\s]*@)?|(?:ssh:\/\/)?git@)(github\.com|gitlab\.com)(?::443|:22)?[/:]([\w./-]+?)(?:\.git)?\/?$/.exec(address);
  const host = found?.[1] as GitPlace["host"] | undefined, parts = found?.[2]?.split("/") ?? [];
  if (host === undefined || parts.length < 2 || (host === "github.com" && parts.length !== 2) || parts.some((part) => !/^[\w.][\w.-]*$/.test(part) || /^\.+$/.test(part))) return null;
  return { host, owner: parts.slice(0, -1).join("/"), repository: parts.at(-1)! };
}

function pageOf({ host, owner, repository }: GitPlace, branch: string): string {
  const home = `https://${host}/${owner}/${repository}`;
  return host === "github.com" ? `${home}/compare/${branch.split("/").map(encodeURIComponent).join("/")}?expand=1`
    : `${home}/-/merge_requests/new?${new URLSearchParams({ "merge_request[source_branch]": branch })}`;
}

const line = (words: string): string => { const one = words.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim(); return one.length > LONGEST_LINE ? `${one.slice(0, LONGEST_LINE - 1)}…` : one; };
const listed = (rows: readonly string[], more: number): string => [...rows.map((one) => `- ${line(one)}`), ...(more > 0 ? [`- and ${more} more`] : [])].join("\n");

/** What the checks after the last answer that changed files said. */
function checked(workspace: string, sessionId: string): string {
  const status = projectTurnChecks(chatHistory(workspace, sessionId)).map((one) => one.status).filter((one) => one.startsWith("changed-and-checked")).at(-1);
  return status === "changed-and-checked-pass" ? "AMC ran the checks of this project after the last answer of the AI. They passed."
    : status === "changed-and-checked-fail" ? "AMC ran the checks of this project after the last answer of the AI. Not all of them passed." : "";
}

/** `sessionId`: null for a chat that has no answer yet. Then the text says what the branch holds. */
export async function pullRequestDraft(folder: string, sessionId: string | null, options: { readonly backend?: SandboxBackend } = {}): Promise<PullRequestDraft> {
  const workspace = realpathSync(folder), git = await gitIn(workspace, options);
  const words = async (...args: readonly string[]): Promise<string | null> => { const { code, text } = await git(...args); return code === 0 ? text.replace(/\n$/, "") : null; };
  if (await words("rev-parse", "--git-dir") === null) throw new GitRefused(NO_GIT.replace(` ${SHOWN_ANYWAY}`, ""));
  const title = await words("log", "-1", "--format=%s");
  if (title === null) throw new GitRefused("This folder has no commit yet. Make one first.");
  const branch = await words("symbolic-ref", "--short", "-q", "HEAD");
  let base = await words("symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD");
  for (const name of ["origin/main", "origin/master"]) base ??= await words("rev-parse", "-q", "--verify", `refs/remotes/${name}`) === null ? null : name;

  // What this branch adds, or the last commit alone when AMC does not know where the branch began.
  const { text: names, cut } = base === null ? await git("show", "--format=", "--name-only", "-z", "HEAD") : await git("diff", "--name-only", "-z", `${base}...HEAD`);
  const all = names.split("\0").filter(Boolean).slice(0, cut ? -1 : undefined), files = all.filter((path) => !isClosedPath(path));
  const commits = base === null ? [] : (await words("log", `--max-count=${MOST_COMMITS}`, "--format=%s", `${base}..HEAD`) ?? "").split("\n").filter(Boolean);
  const asked = sessionId === null ? "" : line(askedFor(workspace, sessionId));
  const text = [asked === line(title) ? "" : asked, commits.length > 1 ? `Commits:\n${listed(commits, 0)}` : "",
    files.length === 0 ? "" : `Files:\n${listed(files.slice(0, MOST_FILES), files.length - MOST_FILES)}`, sessionId === null ? "" : checked(workspace, sessionId)].filter(Boolean).join("\n\n");

  const read = await words("remote", "get-url", "--all", "origin"), sent = await words("remote", "get-url", "--push", "--all", "origin");
  const hidden = (what: string): string => redactSecrets(what, () => "…").redacted;
  const draft = { title: hidden(line(title)), text: hidden(text), branch, place: null, url: null, push: null };
  const stop = (why: string, command: string | null = null): PullRequestDraft => ({ ...draft, problem: { words: why, command } });
  if (branch === null) return stop("This folder stands on no branch. Make one for your change.", "git switch -c my-change");
  // Git reads a plus sign at the front as a forced push and a dash as an option, whatever stands around the word.
  if (/[\p{Cc}\p{Cf}]/u.test(branch) || !/^[\p{L}\p{N}]/u.test(branch)) return stop("The name of this branch begins with a special sign or holds hidden ones, so AMC writes no command with it. Give the branch another name first.", "git branch -m my-change");
  if (base === null ? /^(main|master)$/.test(branch) : base === `origin/${branch}`) return stop(`You are on the main branch, ${line(branch)}. Others look at a change on a branch of its own, before it goes into the main one. This command makes one that holds your commit.`, "git switch -c my-change");
  if (read === null) return stop("This folder has no address of a server yet, so there is no place to send to.");
  const place = placeOf(read);
  if (place === null) return stop("AMC sends a branch by itself only for GitHub and GitLab. This command sends yours. Then open the page of your server yourself.", `git push -u origin ${quoted(branch)}`);
  // The branch must go where the page is. Git can hold a second address for sending.
  const goes = sent === null ? null : placeOf(sent);
  if (goes === null || pageOf(goes, branch) !== pageOf(place, branch)) return stop("Git reads from one server here and sends to another. Look at the addresses first, then send the branch yourself.", "git config --get-regexp '^remote\\.origin\\.'");
  return { ...draft, place, url: pageOf(place, branch), push: `git push -u origin ${quoted(branch)}`, problem: null };
}
