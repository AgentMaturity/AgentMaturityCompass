import { beforeEach, expect, test, vi } from "vitest";
import { setMode } from "../src/mode/mode.js";
import { pullRequest, sendBranch, UNSURE } from "../src/toolhub/sendBranch.js";
import { at, ownHome } from "./settings/home.js";

const git = vi.hoisted(() => ({
  place: { host: "github.com", owner: "team", repository: "notes" } as const,
  url: "https://github.com/team/notes.git", commit: "a".repeat(40), branch: "topic",
  row: vi.fn(), calls: [] as string[][], timeout: false, addressError: false, countError: false, valid: true, files: "notes"
}));
vi.mock("../src/toolhub/toolhubValidators.js", () => ({ loadVerifiedToolsConfigSnapshot: () => ({
  signatureValid: git.valid, config: { tools: { allowedTools: [{ name: "fs.read", deny: { paths: ["**/orders.csv"] } }] } }
}) }));
vi.mock("../src/ops/audit.js", () => ({ appendOpsAuditEvent: git.row }));
vi.mock("../src/session/sessionRewindApply.js", () => ({ rewindActor: () => ({ user: "owner", host: "local", how: "terminal-no-sign-in" }) }));
vi.mock("../src/residency/checkEgress.js", () => ({ checkScopedEgress: () => undefined }));
vi.mock("../src/toolhub/toolhubExecutors/git.js", () => ({ signedInEnv: () => ({}) }));
vi.mock("../src/toolhub/personCommit.js", () => ({ hooksIn: () => false, outsidePath: () => "", ownGitSettings: () => new Map() }));
vi.mock("../src/toolhub/pullRequestDraft.js", () => ({
  pullRequestDraft: () => ({ place: git.place, branch: git.branch }),
  placeOf: (url: string) => url === git.url ? git.place : null
}));
vi.mock("../src/toolhub/fencedGit.js", () => ({
  GitRefused: class extends Error {},
  withFilter: () => [],
  gitIn: async () => (...args: string[]) => {
    const count = args.includes("--count");
    const text = args.includes("--is-shallow-repository") ? `false\n.git/objects\n.git/info/grafts\n${git.commit}\n`
      : args.includes("remote") ? git.url : count ? git.countError ? "" : "1\n" : args.includes("log") ? git.files : "";
    return { text, cut: false, code: args.includes("config") || (count && git.countError) ? 1 : 0 };
  }
}));
vi.mock("../src/exec/runProcess.js", () => ({
  runProcess: ({ argv }: { argv: string[] }) => {
    git.calls.push(argv);
    const address = argv.includes("get-url"), timed = git.timeout && argv.includes("push");
    const stdout = { text: address ? git.url : "", droppedBytes: 0 };
    return { done: Promise.resolve({ stdout, stderr: { text: "private detail" }, exitCode: timed ? null : address && git.addressError ? 1 : 0, terminatedBy: timed ? "timeout" : null }) };
  }
}));
ownHome();
beforeEach(() => {
  git.row.mockReset().mockReturnValueOnce({ eventId: "start" }).mockReturnValue({ eventId: "end" });
  git.calls.length = 0;
  git.timeout = git.addressError = git.countError = false;
  git.valid = true;
  git.files = "notes";
});
const send = (yes = true) => sendBranch({ workspace: at.project, sessionId: "chat", person: null },
  { ...git.place, branch: git.branch, commit: git.commit }, undefined, async () => yes);

test("one confirmed branch goes to its exact ref and gets a linked result", async () => {
  expect(await send(false)).toBeNull();
  expect(git.calls).toHaveLength(0);
  expect(await send()).toEqual({ commit: git.commit, there: false, record: "end" });
  const pushes = git.calls.filter(args => args.includes("push"));
  expect(pushes).toHaveLength(1);
  expect(pushes[0]?.slice(-7)).toEqual(["--porcelain", "--no-verify", "--no-follow-tags", "--no-signed", "--recurse-submodules=no", "there", `${git.commit}:refs/heads/topic`]);
  expect(git.row).toHaveBeenCalledTimes(2);
  expect(git.row).toHaveBeenLastCalledWith(expect.objectContaining({ auditType: "BRANCH_SENT_BY_PERSON", payload: expect.objectContaining({ intendedEventId: "start" }) }));
});
test("a timed out send records an unknown result beside the intention", async () => {
  git.timeout = true;
  await expect(send()).rejects.toThrow(UNSURE);
  expect(git.row).toHaveBeenCalledTimes(2);
  expect(git.row).toHaveBeenLastCalledWith(expect.objectContaining({ auditType: "BRANCH_SEND_UNKNOWN", payload: expect.objectContaining({ intendedEventId: "start" }) }));
  expect(JSON.stringify(git.row.mock.calls)).not.toContain("private detail");
});
test.each(["addressError", "countError", "files", "owner", "valid", "agent"] as const)("a branch needs complete Git checks for %s", async field => {
  if (field === "files") git.files = "dir/.ENV";
  else if (field === "owner") git.files = "Orders.csv";
  else if (field === "valid") git.valid = false;
  else if (field === "agent") setMode(at.project, "agent");
  else git[field] = true;
  await expect(send()).rejects.toThrow(/Nothing was sent/);
  expect(git.calls.some(args => args.includes("push") || args.includes("fetch"))).toBe(false);
});

test("sending a branch before a chat starts records no chat number", async () => {
  await sendBranch({ workspace: at.project, sessionId: null, person: null },
    { ...git.place, branch: git.branch, commit: git.commit }, undefined, async () => true);
  expect(git.row).toHaveBeenCalledTimes(2);
  for (const [row] of git.row.mock.calls) expect(row).not.toHaveProperty("subjectId");
});

test("a branch preview before the first question leaves the branch and the record alone", async () => {
  const preview = await pullRequest(at.project, null);
  expect(preview.send).toMatchObject({ commit: git.commit, there: false, problem: null });
  expect(git.calls.some(args => args.includes("push"))).toBe(false);
  expect(git.row).not.toHaveBeenCalled();
});
