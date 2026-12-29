import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { personChecks, runPersonCheck } from "../src/toolhub/personChecks.js";
import { pullRequestDraft } from "../src/toolhub/pullRequestDraft.js";
import { setMode } from "../src/mode/mode.js";
import { at, ownHome } from "./settings/home.js";

const fake = vi.hoisted(() => ({ check: vi.fn(), audit: vi.fn(), run: vi.fn(), git: vi.fn(), command: vi.fn() }));
vi.mock("../src/agent/verifyOnStop.js", () => ({ resolveVerifyOnStop: fake.check }));
vi.mock("../src/toolhub/toolhubValidators.js", () => ({
  loadVerifiedToolsConfigSnapshot: () => ({ config: {} }), findToolDefinition: () => ({ name: "bash" }), commandVerdict: fake.command
}));
vi.mock("../src/managed/managedPolicy.js", () => ({ loadManagedState: vi.fn() }));
vi.mock("../src/managed/managedFloor.js", () => ({ managedFloorDenial: vi.fn() }));
vi.mock("../src/ops/audit.js", () => ({ appendOpsAuditEvent: fake.audit }));
vi.mock("../src/sandbox/nativeSandboxPolicy.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/sandbox/nativeSandboxPolicy.js")>(), nativeShellSandboxPolicy: () => ({ allowHosts: ["example.org"] }) }));
vi.mock("../src/sandbox/sandboxRunner.js", () => ({ SandboxRunner: class { run = fake.run; } }));
vi.mock("../src/session/sessionRewindChanges.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/session/sessionRewindChanges.js")>(), sessionChanges: () => ({ files: [{ path: "a" }, { path: "gone" }] }), chatHistory: () => [] }));
vi.mock("../src/agent/turnVerification.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/agent/turnVerification.js")>(), projectTurnChecks: () => [{ status: "changed-and-checked-pass" }] }));
vi.mock("../src/toolhub/commitChange.js", () => ({ askedFor: () => "Review the change" }));
vi.mock("../src/toolhub/fencedGit.js", () => ({ gitIn: () => fake.git, GitRefused: class extends Error {}, NO_GIT: "No Git", SHOWN_ANYWAY: "" }));
ownHome();

const plan = { configSha256: "rules", checks: [{ id: "unit", title: "Unit", command: "node test.js", timeoutMs: 2100, fix: "Check output" }] };
function start(rules = "rules") {
  return runPersonCheck({ workspace: at.project, sessionId: "chat" }, { id: "unit", rules });
}

test("a person sees the duration and cannot run a changed, unsigned or disallowed check", async () => {
  fake.check.mockReturnValue({ plan });
  expect(personChecks(at.project)).toMatchObject({ rules: "rules", checks: [{ id: "unit", stage: 1, seconds: 3 }] });
  await expect(start("old")).rejects.toMatchObject({ code: "CHANGED" });
  fake.command.mockReturnValueOnce({ ok: false });
  await expect(start()).rejects.toMatchObject({ code: "NOT_ALLOWED" });
  fake.check.mockReturnValue({ setting: "config-unverified" });
  await expect(start()).rejects.toMatchObject({ code: "NOT_SIGNED" });
  setMode(at.project, "agent");
  await expect(start()).rejects.toMatchObject({ code: "NOT_ALLOWED" });
  expect(fake.run).not.toHaveBeenCalled();
});

test("the check binds its receipt to the original files and reports changes during execution", async () => {
  fake.check.mockReturnValue({ plan });
  fake.command.mockReturnValue({ ok: true });
  fake.audit.mockImplementation(({ auditType }) => ({ eventId: auditType }));
  const file = join(at.project, "a");
  writeFileSync(file, "before");
  const outcome = { confined: true, failure: null, exitCode: 1, stdout: "first", stderr: "error" };
  fake.run.mockImplementationOnce(() => { writeFileSync(file, "after"); return outcome; });
  expect(await start()).toMatchObject({ text: "first\nerror", fix: "Check output", result: "failed", record: "CHECK_RUN_BY_PERSON" });
  expect(fake.run.mock.lastCall?.[2]).not.toHaveProperty("allowHosts");
  expect(fake.audit.mock.lastCall?.[0].payload).toMatchObject({ filesMoved: true, files: 2, startedEventId: "CHECK_STARTED_BY_PERSON" });
  fake.run.mockReturnValueOnce({ ...outcome, exitCode: 0 });
  expect(await start()).toMatchObject({ result: "passed", fix: null });
  fake.run.mockReturnValueOnce({ ...outcome, failure: { kind: "unavailable" } });
  await expect(start()).rejects.toMatchObject({ code: "NO_FENCE" });
});

function draft(branch: string | null, origin: string | null, push = origin, sessionId: string | null = "chat") {
  fake.git.mockImplementation((command: string, ...args: string[]) => {
    const text = command === "rev-parse" ? ".git" : command === "symbolic-ref" ? args.includes("HEAD") ? branch : "origin/main"
      : command === "log" ? args.includes("-1") ? "Latest" : "Latest\nPrevious"
      : command === "diff" ? "src/app.ts\0.env\0" : args.includes("--push") ? push : origin;
    return { code: text === null ? 1 : 0, text: text ?? "" };
  });
  return pullRequestDraft(at.project, sessionId);
}

test("the draft includes public changes and the latest check, with a link for the matching remote", async () => {
  const github = await draft("topic/a", "git@github.com:org/project.git", "https://github.com/org/project");
  expect(github.url).toBe("https://github.com/org/project/compare/topic/a?expand=1");
  expect(github.text).toContain("src/app.ts");
  expect(github.text).not.toContain(".env");
  expect(github.text).toContain("Previous");
  expect(github.text).toContain("They passed");
  const gitlab = await draft("topic/a", "https://gitlab.com/team/sub/project.git");
  expect(new URL(gitlab.url!).searchParams.get("merge_request[source_branch]")).toBe("topic/a");
});

test("drafts explain when the branch or destination is unsuitable", async () => {
  const remote = "https://github.com/org/project";
  for (const [branch, address, words] of [[null, remote, "no branch"], ["main", remote, "main branch"], ["-bad", remote, "special sign"], ["topic", null, "no address"], ["topic", "https://example.org/team/repo", "only for"]] as const) {
    expect((await draft(branch, address)).problem?.words).toContain(words);
  }
  expect((await draft("topic", remote, "https://github.com/org/other")).problem?.words).toContain("another");
});

test("a draft before the first answer lists the branch changes without a chat verdict", async () => {
  const remote = "https://github.com/org/project";
  const preview = await draft("topic", remote, remote, null);
  expect(preview.url).toBe(remote + "/compare/topic?expand=1");
  expect(preview.text).toContain("Previous");
  expect(preview.text).toContain("src/app.ts");
  expect(preview.text).not.toMatch(/Review the change|They passed|\.env/);
});
