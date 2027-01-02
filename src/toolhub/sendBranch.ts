/**
 * "Send my branch": one `git push` that a person starts after they read the server, the owner, the repository and the branch.
 * It needs the sign-in of the person, so it runs outside the fence. A command that an agent ran may have left settings, hooks
 * or another address in the Git folder. None of them count here: the push starts in an empty Git folder of AMC that borrows
 * the commits of this one, and the address is put together from what the person read. Nothing is ever forced, and no tool and
 * no command of an AI leads here. When the way is not the usual one, AMC sends nothing, and the command to copy stays.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import type { ProcessOutcome } from "../exec/processTypes.js";
import { runProcess } from "../exec/runProcess.js";
import { getMode } from "../mode/mode.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { checkScopedEgress } from "../residency/checkEgress.js";
import { closedIn } from "../rules/keptNames.js";
import type { SandboxBackend } from "../sandbox/sandboxTypes.js";
import { rewindActor, type SignedInOwner } from "../session/sessionRewindApply.js";
import { ensureContainedDir } from "../utils/containedFs.js";
import { isWithin } from "../utils/pathSafety.js";
import { isClosedPath } from "./closedPaths.js";
import type { CommitPlace } from "./commitChange.js";
import { gitIn, GitRefused, withFilter } from "./fencedGit.js";
import { pathPatterns } from "./pathPatterns.js";
import { loadVerifiedToolsConfigSnapshot } from "./toolhubValidators.js";
import { hooksIn, outsidePath, ownGitSettings } from "./personCommit.js";
import { placeOf, pullRequestDraft, type GitPlace, type PullRequestDraft } from "./pullRequestDraft.js";
import { signedInEnv } from "./toolhubExecutors/git.js";

export const NOTHING_SENT = "Nothing was sent.";
const COPY = "Copy the command and run it in your terminal.";
/** Settings of this folder that name a program, another way or another file of settings, or say that some commits are not here. */
const OWN_WAY = "^(core\\.(sshcommand|gitproxy|askpass)|(credential|url|https?|ssh|protocol|include|includeif)\\.|remote\\..*\\.(receivepack|vcs|proxy|proxyauthmethod|promisor)$|extensions\\.(worktreeconfig|partialclone)$)";
const TIMEOUT_MS = 120_000, MOST_COMMITS = 1_000, MOST_HELD = 5_000; // the push has all of this time and every other call half, because the page waits 200 seconds for both

export interface SendPlan {
  /** The newest commit of the branch. The yes counts for this one. */
  readonly commit: string;
  /** How many commits go out, as far as this computer knows the server. */
  readonly commits: number;
  /** The local record for the remote branch points at this commit. */
  readonly there: boolean;
  /** The project has a check before a branch goes out, and AMC does not start it. */
  readonly checks: boolean;
  /** Why AMC does not send this branch, in words for the person. */
  readonly problem: string | null;
}
interface Options { /** For tests. */ readonly backend?: SandboxBackend }
/** Where the commits lie, and how the person's own Git reaches the server. */
interface Way { readonly objects: string; readonly ssh: boolean }

const same = (one: GitPlace | null, other: GitPlace | null): boolean => one !== null && other !== null && one.host === other.host && one.owner === other.owner && one.repository === other.repository;

/** Reads the branch inside the fence. It changes nothing and calls nobody. `held`: the commits that the server names itself. Without them AMC goes by what this computer noted about it. */
async function look(workspace: string, { place, branch }: PullRequestDraft, options: Options, held?: readonly string[]): Promise<SendPlan & Way> {
  // Only the commits themselves count. A stand-in for one (refs/replace) or a list beside them (commit-graph) could show other files than the ones that go out.
  const plain = await gitIn(workspace, options), git = (...args: readonly string[]) => plain("--no-replace-objects", "-c", "core.commitGraph=false", "-c", "log.showRoot=true", ...args);
  const history = await git("rev-parse", "--is-shallow-repository", "--git-path", "objects", "--git-path", "info/grafts", "HEAD^{commit}");
  const [part, objects = "", grafts = "", commit = ""] = history.text.split("\n");
  const news = held === undefined ? [commit, "--not", "--remotes=origin"] : ["--ignore-missing", commit, "--not", ...held], some = [`--max-count=${MOST_COMMITS}`, ...news];
  const [own, hooks, address, newest] = await Promise.all([
    git("config", "--local", "-z", "--name-only", "--get-regexp", OWN_WAY), git("config", "--local", "--type=path", "core.hooksPath"), git("remote", "get-url", "--push", "--all", "origin"),
    git("rev-parse", "-q", "--verify", `refs/remotes/origin/${branch}^{commit}`)]);
  // A file that a commit takes out does not go out with it.
  const [count, whole, listed, mine] = await Promise.all([git("rev-list", "--count", ...news), git("rev-list", "--objects", "--quiet", ...some),
    git("log", "-c", "-z", "--format=", "--name-only", "--diff-filter=d", ...some), ownGitSettings(workspace)]);
  const sends = address.text.trim(), commits = Number(count.text), files = [...new Set(listed.text.split("\0").filter(Boolean))];
  const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace);
  const denied = signatureValid && config !== null ? pathPatterns([], closedIn(config)) : null;
  const closed = files.some(file => isClosedPath(file) || denied?.(file) !== null), [filtered] = await withFilter(plain, files);
  const reasons: readonly (readonly [boolean, string])[] = [
    [getMode(workspace) === "agent", "This folder is in agent mode, so AMC sends no branch from here."],
    [own.code !== 1 || address.code !== 0 || address.cut || !same(placeOf(sends), place) || !/^[0-9a-f]{40}$/.test(commit) || branch === null || /[\s:^~?*[\\]|\.\.|@\{/u.test(branch), `This folder has settings of its own for the way to the server. ${COPY}`],
    [history.code !== 0 || history.cut || !objects || !grafts || part !== "false" || existsSync(resolve(workspace, grafts)) || whole.code !== 0, `This folder holds only a part of the history. ${COPY}`],
    [count.code !== 0 || count.cut || !/^\d+$/.test(count.text.trim()), `AMC could not count the commits of this branch. ${COPY}`],
    [commits > MOST_COMMITS || listed.code !== 0 || listed.cut, `This branch holds more than AMC can look through. ${COPY}`],
    [denied === null, "AMC could not check which files the signed rules close."],
    [closed, "A commit of this branch holds a closed file. Check the files in the commits before sending the branch yourself."],
    [filtered !== undefined, `A filter of Git changes files of this branch, as Git LFS does. AMC cannot send those whole. ${COPY}`]];
  const problem = reasons.find(([stands]) => stands)?.[1] ?? null;
  return { commit, commits, there: newest.code === 0 && !newest.cut && newest.text.trim() === commit, problem, objects: resolve(workspace, objects), ssh: !sends.startsWith("https://"),
    checks: hooksIn(workspace, hooks.text.trim() || mine.get("core.hookspath") || ".git/hooks", /^pre-push$/) };
}

/** The draft of a pull request, and whether AMC can send its branch. */
export async function pullRequest(folder: string, sessionId: string | null, options: Options = {}): Promise<PullRequestDraft & { readonly send: SendPlan | null }> {
  const workspace = realpathSync(folder), draft = await pullRequestDraft(workspace, sessionId, options);
  if (!draft.place) return { ...draft, send: null };
  const { commit, commits, there, checks, problem } = await look(workspace, draft, options);
  return { ...draft, send: { commit, commits, there, checks, problem } };
}

/** What the person read before the yes. */
export interface BranchShown extends GitPlace { readonly branch: string; readonly commit: string }
export interface BranchSent { readonly commit: string; /** The server held it already. */ readonly there: boolean; /** Null when the branch is there and AMC could not write its last row. */ readonly record: string | null }

/** `yes` asks the person who read `shown`. AMC looks at everything after it, so what changed meanwhile never goes out. When it says no, nothing happens and the answer is null. */
export async function sendBranch({ workspace: folder, sessionId, backend }: Omit<CommitPlace, "sessionId"> & { readonly sessionId: string | null }, shown: BranchShown, owner: SignedInOwner | undefined, yes: () => Promise<boolean>): Promise<BranchSent | null> {
  const workspace = realpathSync(folder), options = backend === undefined ? {} : { backend }, by = rewindActor(owner), { host, branch, commit } = shown;
  if (!await yes()) return null;
  const draft = await pullRequestDraft(workspace, sessionId, options);
  if (!same(draft.place, shown) || draft.branch !== branch) throw new GitRefused(`The way to the server changed while you were reading. Look again. ${NOTHING_SENT}`);
  let commits = 0; // first as this computer knows the server, then as the server says itself
  const looks = async (held?: readonly string[]): Promise<SendPlan & Way> => {
    const now = await look(workspace, draft, options, held), known = commits, number = now.commits === 1 ? "1 commit" : `${now.commits} commits`;
    commits = now.commits;
    const problem = now.problem ?? (held !== undefined && commits > known ? `This branch holds ${number} that the server does not have, not ${known}.` : null);
    if (problem !== null) throw new GitRefused(`${problem} ${held === undefined ? "" : OLD_NOTES}${NOTHING_SENT}`);
    if (now.commit !== commit) throw new GitRefused(`The branch changed while you were reading. Look again. ${NOTHING_SENT}`);
    return now;
  };
  const way = await looks();
  try { checkScopedEgress(workspace, "network-tool", `https://${host}/${shown.owner}/${shown.repository}`, { dataClasses: null, purpose: null }); }
  catch { throw new GitRefused(`The rules of this workspace or the network settings of this computer close the way to ${host}. ${NOTHING_SENT}`); }
  const row = (auditType: string, more: Record<string, unknown>): string => appendOpsAuditEvent({ workspace, auditType, ...(sessionId === null ? {} : { subjectId: sessionId }), payload: { by, username: by.user, host, commit, commits, ...more } }).eventId;
  const intendedEventId = row("BRANCH_SEND_INTENDED", { decision: "allow" });
  const there = await push(workspace, shown, way, looks).catch((error: unknown) => {
    row(error instanceof GitRefused && error.message === UNSURE ? "BRANCH_SEND_UNKNOWN" : "BRANCH_NOT_SENT", { intendedEventId });
    throw error;
  });
  let record: string | null = null;
  try { record = row("BRANCH_SENT_BY_PERSON", { intendedEventId }); } catch { /* The branch is there, and the first row names the person. The answer says that this row is missing. */ }
  // As Git notes after a push of its own. The next `git fetch` finds the same, so nothing is lost without it.
  await gitIn(workspace, { write: true, ...options }).then((git) => git("update-ref", `refs/remotes/origin/${branch}`, commit)).catch(() => undefined);
  return { commit, there, record };
}

export const UNSURE = "Git took too long, so AMC stopped it and does not know whether the branch went out. Look at the page of the server.";
/** The words of Git stay here: they can hold an address or a name. */
const WHY: readonly (readonly [RegExp, string])[] = [
  [/non-fast-forward|fetch first/, `The server has commits on this branch that are not here. AMC overwrites nothing. Get them first, then send again. ${NOTHING_SENT}`],
  [/\[remote rejected\]/, `The server did not take this branch, because a rule there closes it. ${COPY} Git says there which rule it is.`],
  [/host key verification failed/i, `This computer does not know the server yet. ${COPY} Git asks you there. ${NOTHING_SENT}`],
  [/could ?n[o']t (?:resolve|connect)|connection (?:refused|timed out|reset)|unreachable|timed out|no route to host/i, `AMC could not reach the server. ${NOTHING_SENT}`],
  [/could not read (?:username|password)|authentication failed|permission (?:to .*)?denied|repository .*not found|access denied|write access|prompts disabled|returned error: 40[13]/i,
    `The server did not take your sign-in, or you may not write there. ${COPY} Git can ask you there. ${NOTHING_SENT}`]
];

const because = ({ stdout, stderr }: ProcessOutcome, otherwise: string): GitRefused => new GitRefused(WHY.find(([sign]) => sign.test(`${stdout.text}\n${stderr.text}`))?.[1] ?? otherwise);
const OLD_NOTES = "What this computer noted about the server may be old. Run git fetch --prune in your terminal and look again. ";

/** Every call of Git here gets these: no hooks, the two usual ways to a server, checked certificates, no other address behind this one, and only the commits themselves. */
const ALWAYS = ["core.hooksPath=/dev/null", "core.fsmonitor=false", "core.commitGraph=false", "protocol.allow=never", "protocol.https.allow=always", "protocol.ssh.allow=always",
  "http.sslVerify=true", "http.followRedirects=false", "credential.interactive=false", "fetch.negotiationAlgorithm=consecutive", "gc.auto=0", "maintenance.auto=false"].flatMap((one) => ["-c", one]);
const OWN_GIT = /^GIT_(?:ASKPASS|SSH|SSH_COMMAND|SSH_VARIANT|CONFIG_GLOBAL|CONFIG_SYSTEM|CONFIG_NOSYSTEM)$/;

/** Sends the commit once, after `looks` saw everything that the server does not hold yet. The answer is whether the server held it already. */
async function push(workspace: string, { host, owner, repository, branch, commit }: BranchShown, { objects, ssh }: Way, looks: (held: readonly string[]) => Promise<unknown>): Promise<boolean> {
  const home = resolveAmcHome();
  mkdirSync(home, { recursive: true, mode: 0o700 });
  // Commands of an agent can write in the workspace, so nothing that Git starts from may lie there.
  if (isWithin(workspace, realpathSync(home))) throw new GitRefused(`The folder of AMC lies inside this workspace. ${COPY} ${NOTHING_SENT}`);
  const { PATH, ...rest } = signedInEnv(), own = mkdtempSync(join(ensureContainedDir(home, "state"), "send-branch-"));
  const env = { ...Object.fromEntries(Object.entries(rest).flatMap(([name, value]) => value === undefined || (name.startsWith("GIT_") && !OWN_GIT.test(name)) ? [] : [[name, value]])),
    PATH: outsidePath(workspace, PATH), GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
  const git = (...args: readonly string[]) => runProcess({ argv: ["git", ...ALWAYS, ...args], cwd: own, env, stdin: "ignore", stdout: "capture", stderr: "capture",
    maxCaptureBytes: 1024 * 1024, scrubValues: [], graceMs: 2_000, timeoutMs: args[0] === "push" ? TIMEOUT_MS : TIMEOUT_MS / 2 }).done;
  try {
    const made = await git("init", "--quiet", "--bare", "--template=", ".");
    mkdirSync(join(own, "objects", "info"), { recursive: true });
    writeFileSync(join(own, "objects", "info", "alternates"), `${objects}\n`);
    const named = await git("config", "remote.there.url", ssh ? `git@${host}:${owner}/${repository}.git` : `https://${host}/${owner}/${repository}.git`);
    const ways = [await git("remote", "get-url", "--all", "there"), await git("remote", "get-url", "--push", "--all", "there")];
    if (made.exitCode !== 0 || named.exitCode !== 0 || !ways.every(({ exitCode, terminatedBy, stdout }) => exitCode === 0 && terminatedBy === null && stdout.droppedBytes === 0 && same(placeOf(stdout.text.trim()), { host, owner, repository }))) throw new GitRefused(`Your own Git settings lead to another address. ${COPY} ${NOTHING_SENT}`);
    // The server says which commits of this branch it holds. Git before 2.32 and a way over ssh of one's own cannot ask that. Then the
    // newest commits of its branches count. The one of the main branch comes first, because a long list is cut.
    let holds = await git("fetch", "--negotiate-only", `--negotiation-tip=${commit}`, "there");
    if (holds.exitCode !== 0 && holds.terminatedBy === null) holds = await git("ls-remote", "there", "HEAD", "refs/heads/*", "refs/tags/*");
    if (holds.exitCode !== 0) throw because(holds, `AMC could not reach the server. ${NOTHING_SENT}`);
    await looks([...new Set(holds.stdout.text.match(/^[0-9a-f]{40}(?=\t|$)/gm))].slice(0, MOST_HELD));
    const sent = await git("push", "--porcelain", "--no-verify", "--no-follow-tags", "--no-signed", "--recurse-submodules=no", "there", `${commit}:refs/heads/${branch}`);
    if (sent.terminatedBy !== null) throw new GitRefused(UNSURE);
    if (sent.exitCode === 0) return /^=\t/m.test(sent.stdout.text);
    throw because(sent, `Git did not finish. Look at the page of the server. ${COPY} Git says there why.`);
  } finally { rmSync(own, { recursive: true, force: true }); }
}
