import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, vi } from "vitest";
import { defaultActionPolicy, initActionPolicy, actionPolicyPath } from "../../src/governor/actionPolicyStore.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { taskQueue } from "../../src/studio/taskQueueStore.js";
import { unavailableTaskHistory } from "../../src/studio/nativeTaskProjection.js";
import { publicTaskHttpFixture } from "../helpers/publicTaskHttpFixture.js";
import { reviewPair } from "../../src/console/assets/a4Drafts.js";
import { aspireAnswers } from "./a4Harness.js";
import { draftGitVersion, draftZipAvailable, supportsDraftZip } from "../../src/a4/draftWorktrees.js";

const zipTest = test.skipIf(!draftZipAvailable() || !supportsDraftZip(await draftGitVersion()));

test("only a supported version of Git can prepare a ZIP", () => {
  for (const version of ["git version 2.38.0", "git version 2.50.1 (Apple Git-155)\n", "git version 3.0.0"])
    expect(supportsDraftZip(version), version).toBe(true);
  for (const version of ["", "unexpected", "git version 2.9.4", "git version 2.37.9", "git version 2.38.0.rc0"])
    expect(supportsDraftZip(version), version).toBe(false);
});

type Fixture = Awaited<ReturnType<typeof publicTaskHttpFixture>>;
async function project(f: Fixture) {
  const create = await f.request("/api/v1/a4/projects", { body: { clientRequestId: randomUUID(), name: "Notice desk", expertise: "novice" } });
  expect(create.status).toBe(201);
  const { projectId, seq } = create.body.data;
  const path = "/api/v1/a4/projects/" + projectId;
  const saved = await f.request(path + "/stages/aspire/answers", { body: {
    clientRequestId: randomUUID(), expectedHeadSeq: seq, answers: aspireAnswers() } });
  const body = { clientRequestId: randomUUID(), expectedHeadSeq: saved.body.data.seq, provider: "stub", connection: "sample",
    level: "review-merge", drafts: [{ file: "notice.txt", example: "The Oak desk opens on Tuesday. Draft a notice." },
      { file: "checklist.txt", example: "The Oak desk opens on Tuesday. List two details the reviewer should check." }] };
  const send = async (action: string, request: object) => {
    const res = await f.request(path + "/trial/drafts/" + action, { body: request });
    if (res.body.data?.reason === "DRAFT_FAILED" || res.body.code === "A4_EVIDENCE_UNAVAILABLE") {
      const tasks = await f.request("/api/v1/native-tasks?agentId=" + create.body.data.agentId);
      const diagnostics = tasks.body.data?.tasks?.map((task: Record<string, unknown>) => ({
        state: task.state, error: task.error, ending: task.turnEndReason, verified: task.verification
      }));
      throw new Error(JSON.stringify({ error: res.body.code || res.body.data.reason, diagnostics }));
    }
    return res;
  };
  return { body, send, path, agentId: create.body.data.agentId as string };
}

/** Observe the actual two worker callbacks during the HTTP merge. Keep all
 * queue reads, approval checks, Git writes and the merge on their real paths. */
async function observeDraftMerge<T>(send: () => Promise<T>) {
  const queues = await import(pathToFileURL(resolve("dist/studio/taskQueueStore.js")).href) as typeof import("../../src/studio/taskQueueStore.js");
  const trees = await import(pathToFileURL(resolve("dist/a4/draftWorktrees.js")).href) as typeof import("../../src/a4/draftWorktrees.js");
  const open = queues.taskQueue, combine = trees.combineDrafts;
  const observations: { index: number; workspace: string; id: string; parent: string | null; policy?: string; level?: string }[] = [];
  const checkouts: { path: string; base: string; common: string }[] = [];
  let child: number | undefined;
  const queueCalls = vi.spyOn(queues, "taskQueue").mockImplementation(workspace => {
    const actual = open(workspace);
    return { ...actual, read(id, repair) {
      const head = actual.read(id, repair);
      if (child !== undefined && head) observations.push({ index: child, workspace, id, parent: head.admission.parentTaskId,
        policy: head.admission.draft?.policyDigest, level: head.admission.draft?.level });
      return head;
    } };
  });
  const combining = vi.spyOn(trees, "combineDrafts").mockImplementation((replies, register, beforeWrite) => {
    let root = "";
    return combine(replies, identity => {
      register(identity);
      root = join(identity.parent!, identity.name);
    }, index => {
      const path = join(root, "child-" + index);
      const [common, base] = execFileSync("/usr/bin/git", ["rev-parse", "--path-format=absolute", "--git-common-dir", "HEAD"], {
        cwd: path, env: { HOME: root, PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }, encoding: "utf8"
      }).trim().split("\n");
      checkouts.push({ path, base: base!, common: common! });
      child = index;
      try { beforeWrite(index); } finally { child = undefined; }
    });
  });
  try {
    const response = await send();
    return { response, observations: observations.sort((a, b) => a.index - b.index), checkouts };
  } finally { combining.mockRestore(); queueCalls.mockRestore(); }
}

zipTest("two reviewed drafts use one ledger, separate worktrees and a second owner approval", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const { body, send } = await project(f);
    const policy = { ...defaultActionPolicy(), parallelDrafts: "review-merge" as const };
    initActionPolicy(f.workspace, policy);
    const preview = await send("review", body);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const { reviewDigest, parentTaskId, children } = preview.body.data;
    const queue = taskQueue(f.workspace);
    expect(queue.read(parentTaskId)).toBeNull();
    expect(children).toHaveLength(2);
    const approved = { ...body, reviewDigest, confirmed: true };
    await expect(send("run", { ...approved, drafts: [...body.drafts].reverse() })).resolves.toMatchObject({ status: 409 });
    expect(queue.read(parentTaskId)).toBeNull();
    const started = await send("run", approved);
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const ids = children.map((row: { taskId: string }) => row.taskId);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) {
      const admission = queue.read(id)?.admission;
      expect(admission?.parentTaskId).toBe(parentTaskId);
      expect(admission?.draft?.inputDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(JSON.stringify(admission)).not.toContain("Oak desk");
    }
    const seen = await waitForDrafts(send, approved);
    expect(seen.state, JSON.stringify(seen)).toBe("review");

    expect(seen.children.every((row: { text: string }) => !!row.text.trim())).toBe(true);
    expect(seen.children[0].text).toContain("Sample only. No AI model ran.");
    expect(seen.children[0].text).toContain(body.drafts[0]!.example);
    expect(seen.children[0].text).not.toContain("Agent and job:");
    expect(seen).not.toHaveProperty("archive");
    expect((await send("merge", { ...approved, mergeDigest: "a".repeat(64) })).status).toBe(409);
    const merge = { ...approved, mergeDigest: seen.mergeDigest };
    initActionPolicy(f.workspace, { ...defaultActionPolicy(), parallelDrafts: "separate" });
    expect((await send("merge", merge)).status).toBe(409);
    initActionPolicy(f.workspace, policy);
    const { response: out, observations, checkouts } = await observeDraftMerge(() => send("merge", merge));
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(observations).toEqual(ids.map((id: string, index: number) => ({
      index, id, parent: parentTaskId, workspace: f.workspace, level: "review-merge", policy: preview.body.data.policyDigest
    })));
    expect(preview.body.data.policyDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(new Set(checkouts.map(entry => entry.path)).size).toBe(2);
    expect(new Set(checkouts.map(entry => entry.common)).size).toBe(1);
    expect(new Set(checkouts.map(entry => entry.base)).size).toBe(1);
    for (const item of checkouts) {
      expect(item.base).toMatch(/^[a-f0-9]{40,64}$/);
      expect(item.common.endsWith(join("review", ".git"))).toBe(true);
      expect(existsSync(item.path)).toBe(false);
    }
    const data = out.body.data;
    expect(data.state).toBe("combined");
    expect(new Set(data.commits).size).toBe(2);
    expect(data.parentCommit).toMatch(/^[a-f0-9]{40,64}$/);
    const zip = f.workspace + "/review.zip";
    writeFileSync(zip, Buffer.from(data.archive, "base64"));
    expect(execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).trim().split("\n").sort()).toEqual(["checklist.txt", "notice.txt"]);
    for (const child of seen.children) {
      expect(execFileSync("unzip", ["-p", zip, child.file], { encoding: "utf8" })).toBe(child.text);
      expect(queue.read(child.taskId)).toMatchObject({ state: "NOT_CHECKABLE", reason: "DRAFT_COMBINED" });
    }
    const ledger = openLedger(f.workspace, { readonly: true });
    try {
      const count = ledger.db.prepare("SELECT count(*) n FROM task_queue WHERE parent_task_id=?").get(parentTaskId);
      expect(count).toEqual({ n: 2 });
    } finally { ledger.close(); }
    expect(queue.read(parentTaskId)).toMatchObject({ state: "NOT_CHECKABLE", reason: "DRAFTS_COMBINED" });
    expect((await send("merge", merge)).status).toBe(409);
  } finally { await f.close(); }
}, 300_000);

test("a signed denial, narrower approval or a changed action policy cannot authorize a merge", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const { body, send } = await project(f);
    initActionPolicy(f.workspace, { ...defaultActionPolicy(), parallelDrafts: "deny" });
    expect((await send("review", body)).status).toBe(409);
    initActionPolicy(f.workspace, { ...defaultActionPolicy(), parallelDrafts: "separate" });
    expect((await send("review", body)).status).toBe(409);
    expect((await send("review", { ...body, level: "separate" })).status).toBe(200);
    expect((await send("review", { ...body, level: "separate", provider: "foreign-cli" })).status).toBe(400);
    writeFileSync(actionPolicyPath(f.workspace), "parallelDrafts: review-merge\n");
    expect((await send("review", { ...body, level: "separate" })).status).toBe(409);
  } finally { await f.close(); }
}, 120_000);

zipTest("two drafts with the same destination block the parent without overwriting a file or issuing another request", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const { body, send } = await project(f);
    for (const file of ["../notice.txt", ".git/config", "CON.txt", "con.txt", "auto.sh", "link.txt/else.txt"])
      expect((await send("review", { ...body, drafts: [{ ...body.drafts[0], file }, body.drafts[1]] })).status).toBe(400);
    const collision = { ...body, drafts: body.drafts.map(item => ({ ...item, file: "both.txt" })) };
    const preview = await send("review", collision);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const { reviewDigest, parentTaskId } = preview.body.data;
    const approved = { ...collision, reviewDigest, confirmed: true };
    const first = await send("run", approved);
    expect(first.body.data?.state, JSON.stringify(first.body)).toBe("working");
    expect((await send("run", approved)).status).toBe(409);
    const seen = await waitForDrafts(send, approved);
    const result = await send("merge", { ...approved, mergeDigest: seen.mergeDigest });
    expect(result.body.data, JSON.stringify(result.body)).toEqual({ state: "blocked", reason: "MERGE_CONFLICT", parentTaskId });
    expect(taskQueue(f.workspace).read(parentTaskId)).toMatchObject({ state: "FAILED", reason: "MERGE_CONFLICT" });
    expect((await send("read", approved)).body.data).toEqual(result.body.data);
  } finally { await f.close(); }
}, 300_000);

/** Wait for both workers without reading the pair. A read records how the pair ended. */
async function waitForBothRecords(f: Fixture, agentId: string) {
  const start = Date.now();
  for (;;) {
    const tasks: { state: string }[] = (await f.request("/api/v1/native-tasks?agentId=" + agentId)).body.data?.tasks ?? [];
    const states = tasks.map(task => task.state);
    if (states.filter(state => state === "closed").length === 2) return;
    // A failed draft never closes. Report it at once, and stop well inside the limit of the test that waits here.
    if (states.includes("failed") || Date.now() - start > 60_000) throw new Error("The drafts did not finish: " + JSON.stringify(states));
    await delay(500);
  }
}

async function waitForDrafts(send: Awaited<ReturnType<typeof project>>["send"], approved: object) {
  const start = Date.now();
  for (;;) {
    const result = await send("read", approved);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    if (result.body.data.state !== "working") return result.body.data;
    if (Date.now() - start > 120_000) throw new Error("The drafts did not finish.");
    await delay(800);
  }
}

zipTest("a check on only one draft permits a ZIP only after the owner approves those two replies", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const { body, send } = await project(f);
    const second = { ...body.drafts[1]!, checks: { requiredTerms: "Oak\nTuesday", maxCharacters: 500 } };
    const drafts = [body.drafts[0]!, second];
    const review = await send("review", { ...body, drafts });
    expect(review.status, JSON.stringify(review.body)).toBe(200);
    const approved = { ...body, drafts, reviewDigest: review.body.data.reviewDigest, confirmed: true };
    const moved = [{ ...drafts[0], checks: second.checks }, body.drafts[1]!];
    expect((await send("run", { ...approved, drafts: moved })).status).toBe(409);
    expect((await send("run", approved)).status).toBe(200);
    const seen = await waitForDrafts(send, approved);
    expect(seen.state).toBe("review");
    expect(seen.children[0]).not.toHaveProperty("check");
    expect(seen.children[1].check).toMatchObject({ status: "passed", rules: [
      { kind: "maxCharacters", passed: true }, { kind: "requiredTerms", passed: true }
    ] });
    const selected = { ...approved, mergeDigest: seen.mergeDigest };
    expect((await send("merge", { ...selected, drafts: body.drafts })).status).toBe(409);
    expect((await send("merge", { ...selected, drafts: moved })).status).toBe(409);
    const merged = await send("merge", selected);
    expect(merged.status, JSON.stringify(merged.body.code)).toBe(200);
    expect(merged.body.data.state).toBe("combined");
    expect(sha256Hex(Buffer.from(merged.body.data.archive, "base64"))).toBe(merged.body.data.archiveSha256);
  } finally { await f.close(); }
}, 300_000);

zipTest("each draft has its own signed text checks and a miss holds the ZIP without hiding either reply", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const { body, send } = await project(f);
    const drafts = [
      { ...body.drafts[0]!, checks: { include: "Oak desk", requiredTerms: "Tuesday" } },
      { ...body.drafts[1]!, checks: { requiredTerms: "Wednesday", avoid: "sample rule kept private" } }
    ];
    const preview = await send("review", { ...body, drafts });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const { reviewDigest, parentTaskId, children } = preview.body.data;
    expect(JSON.stringify(children)).not.toMatch(/Wednesday|sample rule kept private/);
    const approved = { ...body, drafts, reviewDigest, confirmed: true };
    const removed = { ...approved, drafts: body.drafts };
    expect((await send("run", removed)).status).toBe(409);
    expect(taskQueue(f.workspace).read(parentTaskId)).toBeNull();
    expect((await send("run", approved)).status).toBe(200);
    const seen = await waitForDrafts(send, approved);
    expect(seen.state).toBe("separate");
    expect(seen).not.toHaveProperty("mergeDigest");
    expect(seen).not.toHaveProperty("archive");
    expect(seen.children[0]).toMatchObject({ text: expect.stringContaining("Tuesday"), check: {
      status: "passed", rules: [{ kind: "include", passed: true }, { kind: "requiredTerms", passed: true }]
    } });
    expect(seen.children[1]).toMatchObject({ text: expect.stringContaining("Tuesday"), check: {
      status: "did-not-pass", rules: [{ kind: "avoid", passed: true }, { kind: "requiredTerms", passed: false }]
    } });
    expect((await send("read", approved)).body.data).toEqual(seen);
    expect((await send("read", removed)).status).toBe(409);
    expect((await send("merge", { ...approved, mergeDigest: "b".repeat(64) })).status).toBe(409);
    const queue = taskQueue(f.workspace);
    expect(queue.read(parentTaskId)?.reason).toBe("DRAFTS_SEPARATE");
    for (const { taskId } of children) expect(JSON.stringify(queue.read(taskId))).not.toMatch(/Wednesday|sample rule kept private/);
  } finally { await f.close(); }
}, 300_000);

test("a computer without draft ZIP support stops before submission and still returns separate replies", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const { body, send } = await project(f);
    const trees = await import(pathToFileURL(resolve("dist/a4/draftWorktrees.js")).href) as typeof import("../../src/a4/draftWorktrees.js");
    const starters = async () => (await f.request("/api/v1/a4/starters")).body.data;
    expect(typeof (await starters()).draftZip).toBe("boolean");
    const available = vi.spyOn(trees, "draftZipAvailable").mockReturnValue(true);
    const version = vi.spyOn(trees, "draftGitVersion").mockResolvedValue("git version 2.38.0 (Apple Git-140)\n");
    try {
      expect((await starters()).draftZip).toBe(true);
      expect(version).not.toHaveBeenCalled();
      const preview = await send("review", body);
      expect(preview.status).toBe(200);
      const { parentTaskId, reviewDigest } = preview.body.data;
      const approved = { ...body, reviewDigest, confirmed: true };
      version.mockResolvedValue("git version 2.37.9");
      for (const [action, request] of [["review", body], ["run", approved]] as const) {
        const result = await send(action, request);
        expect(result.status).toBe(409);
        expect(result.body.code).toBe("A4_DRAFT_ZIP_UNAVAILABLE");
      }
      expect(taskQueue(f.workspace).read(parentTaskId)).toBeNull();
      version.mockClear();
      available.mockReturnValue(false);
      expect((await starters()).draftZip).toBe(false);
      for (const [action, request] of [["review", body], ["run", approved]] as const) {
        const result = await send(action, request);
        expect(result.status).toBe(409);
        expect(result.body.code).toBe("A4_DRAFT_ZIP_UNAVAILABLE");
      }
      expect(taskQueue(f.workspace).read(parentTaskId)).toBeNull();
      const separate = { ...body, level: "separate" };
      const next = await send("review", separate);
      const confirmed = { ...separate, reviewDigest: next.body.data.reviewDigest, confirmed: true };
      expect((await send("run", confirmed)).status).toBe(200);
      const seen = await waitForDrafts(send, confirmed);
      expect(seen.state).toBe("separate");
      expect(seen.children).toHaveLength(2);
      expect(version).not.toHaveBeenCalled();
    } finally { version.mockRestore(); available.mockRestore(); }
  } finally { await f.close(); }
}, 300_000);

test("keeping replies separate only permits viewing the two recorded texts, even after a policy change", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const { body, send, path } = await project(f);
    const input = { ...body, level: "separate" };
    const preview = await send("review", input);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const { reviewDigest, parentTaskId } = preview.body.data;
    const approved = { ...input, reviewDigest, confirmed: true };
    const start = await send("run", approved);
    expect(start.body.data?.state, JSON.stringify(start.body)).toBe("working");
    const seen = await waitForDrafts(send, approved);
    expect(seen.state, JSON.stringify(seen)).toBe("separate");
    expect(seen.children).toHaveLength(2);
    expect(seen).not.toHaveProperty("mergeDigest");
    // Both polls succeeded. The sibling's last append lands during the sealed reply read.
    const practice = await import(pathToFileURL(resolve("dist/studio/nativePractice.js")).href) as typeof import("../../src/studio/nativePractice.js");
    const { SessionHistoryRefused } = await import(pathToFileURL(resolve("dist/session/sessionHistoryReader.js")).href) as typeof import("../../src/session/sessionHistoryReader.js");
    const read = vi.spyOn(practice, "readTrialReply");
    try {
      read.mockImplementationOnce(() => { throw new SessionHistoryRefused("CHANGED", "Another writer appended."); });
      const pending = await send("read", approved);
      expect(pending.status).toBe(200);
      expect(pending.body.data).toEqual({ state: "working", parentTaskId });
      read.mockImplementationOnce(() => { throw new SessionHistoryRefused("TAMPERED", "Changed evidence."); });
      const refusal = await f.request(path + "/trial/drafts/read", { body: approved });
      expect(refusal.status).toBe(409);
      expect(refusal.body.code).toBe("A4_EVIDENCE_UNAVAILABLE");
    } finally { read.mockRestore(); }
    expect((await send("read", approved)).body.data).toEqual(seen);
    expect(taskQueue(f.workspace).read(parentTaskId)?.reason).toBe("DRAFTS_SEPARATE");
    const more = { ...approved, mergeDigest: "a".repeat(64) };
    expect((await send("merge", more)).status).toBe(409);
    initActionPolicy(f.workspace, { ...defaultActionPolicy(), parallelDrafts: "review-merge" });
    expect((await send("merge", { ...more, level: "review-merge" })).status).toBe(409);
  } finally { await f.close(); }
}, 300_000);

zipTest("declining the ZIP closes the pair, preserves the separate replies and blocks a late merge", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const { body, send } = await project(f);
    const { reviewDigest, parentTaskId } = (await send("review", body)).body.data;
    const approved = { ...body, reviewDigest, confirmed: true };
    await send("run", approved);
    const seen = await waitForDrafts(send, approved);
    const decision = { ...approved, mergeDigest: seen.mergeDigest };
    const declined = await send("keep", decision);
    expect(declined.status, JSON.stringify(declined.body)).toBe(200);
    expect(declined.body.data).toMatchObject({ state: "separate", parentTaskId, children: seen.children });
    expect((await send("merge", decision)).status).toBe(409);
    const queue = taskQueue(f.workspace);
    expect(queue.read(parentTaskId)).toMatchObject({ reason: "DRAFTS_SEPARATE", sessionId: null, teardown: "not-started" });
    for (const child of seen.children)
      expect(queue.read(child.taskId)).toMatchObject({ reason: "DRAFT_SEPARATE", sessionId: child.sessionId, teardown: "sealed" });
  } finally { await f.close(); }
}, 300_000);

test("a Codex pair requires a verified desktop sign-in and two explicit drafts under the same review", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const { body, send } = await project(f);
    const pair = { ...body, provider: "codex", connection: "codex", model: "codex-default", level: "separate" };
    const codexApp = await import(pathToFileURL(resolve("dist/llm/providers/codexApp.js")).href) as typeof import("../../src/llm/providers/codexApp.js");
    const check = vi.spyOn(codexApp, "codexConnectionIssue").mockResolvedValue("Check the signed-in account.");
    vi.stubEnv("AMC_STUDIO_DESKTOP", "0");
    expect((await send("review", pair)).body.code).toBe("A4_CODEX_UNAVAILABLE");
    vi.stubEnv("AMC_STUDIO_DESKTOP", "1");
    vi.spyOn(codexApp, "codexInstalled").mockReturnValue(true);
    for (const edit of [{ provider: "stub" }, { connection: "local" }, { model: "other" }])
      expect((await send("review", { ...pair, ...edit })).status).not.toBe(200);
    expect(check).not.toHaveBeenCalled();
    expect((await send("review", pair)).body.code).toBe("A4_CODEX_LOGIN");
    check.mockResolvedValue(null);
    const preview = await send("review", pair);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const { reviewDigest, parentTaskId, children } = preview.body.data;
    expect(preview.body.data).toMatchObject({ mayIncurCharges: true, promptCount: 2, upstreamActions: "unknown" });
    expect(children).toHaveLength(2);
    // requests[0].systemPromptSha256 in each of the 82 Codex records signed by private build 35.
    expect(sha256Hex(children[0].systemPrompt)).toBe("fdc0269dc83e2dc688ed038b326e98cedce6edf02ab07efbd25521be3bbaed90");
    expect(children[0].prompt).toContain("Draft a notice.");
    expect(children[0].prompt).not.toContain("List two details");
    const html = reviewPair(preview.body.data, pair.drafts);
    expect(html).toContain("two requests");
    expect(html).toContain("ChatGPT plan");
    expect(html).toContain("Send both to Codex");
    expect(html).not.toMatch(/your local server|cannot use tools/);
    const run = { ...pair, confirmed: true, reviewDigest };
    expect((await send("run", { ...run, drafts: pair.drafts.slice().reverse() })).status).toBe(409);
    check.mockResolvedValue("No longer signed in.");
    expect((await send("run", run)).body.code).toBe("A4_CODEX_LOGIN");
    expect(taskQueue(f.workspace).read(parentTaskId)).toBeNull();
  } finally {
    vi.restoreAllMocks(); vi.unstubAllEnvs(); await f.close();
  }
}, 90_000);

async function useCodexPairFixture() {
  const codex = await import(pathToFileURL(resolve("dist/llm/providers/codexApp.js")).href) as typeof import("../../src/llm/providers/codexApp.js");
  const { AMCNativeClient } = await import(pathToFileURL(resolve("dist/sdk/nativeAgentClient.js")).href) as typeof import("../../src/sdk/nativeAgentClient.js");
  const start = AMCNativeClient.start.bind(AMCNativeClient);
  const fixture = pathToFileURL(resolve("tests/fixtures/codexPair.mjs")).href;
  const launch = vi.spyOn(AMCNativeClient, "start").mockImplementation(options =>
    start(Object.assign(options, { command: [process.execPath, "--experimental-loader", fixture, resolve("dist/cli.js")] as const })));
  vi.stubEnv("AMC_STUDIO_DESKTOP", "1");
  const installed = vi.spyOn(codex, "codexInstalled").mockReturnValue(true);
  const signIn = vi.spyOn(codex, "codexConnectionIssue").mockResolvedValue(null);
  return { installed, signIn, launch };
}

async function runCodexFixturePair(f: Fixture, secondExample: string) {
  const { body, send, path, agentId } = await project(f);
  await useCodexPairFixture();
  body.drafts[1]!.example = secondExample;
  const pair = { ...body, provider: "codex", connection: "codex", model: "codex-default" };
  const preview = await send("review", pair);
  expect(preview.status, JSON.stringify(preview.body)).toBe(200);
  const approved = { ...pair, reviewDigest: preview.body.data.reviewDigest, confirmed: true };
  expect((await send("run", approved)).status).toBe(200);
  return { send, path, agentId, approved };
}

zipTest.each([
  { example: "Fictional office electricity report.", id: "evh:office_a_energy_use_may_june", privatePrefix: "evh:office_a" },
  { example: "Fictional nested reference list.", id: "office_b", privatePrefix: "office_b" },
  { example: "Fictional item with a label.", id: "id: office_a", privatePrefix: "office_a" },
  { example: "Fictional second item after punctuation.", id: "id: office_b", privatePrefix: "office_b" }
])("an AMC evidence ID keeps the replies separate without wording checks for $example", async ({ example, id, privatePrefix }) => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const { send, path, agentId, approved } = await runCodexFixturePair(f, example);
    // Ask to combine before anything reads the pair. The refusal then comes from the reply text, not from a recorded outcome.
    await waitForBothRecords(f, agentId);
    const combine = () => f.request(path + "/trial/drafts/merge", { body: { ...approved, mergeDigest: "2".repeat(64) } });
    let refused = await combine();
    // The second record can still be settling. That answer changes nothing, so ask again.
    for (let tries = 0; refused.body.code === "A4_EVIDENCE_UNAVAILABLE" && tries < 40; tries++) { await delay(500); refused = await combine(); }
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.code).toBe("A4_DRAFT_EVIDENCE_ID");
    expect(refused.body.error).toContain("looks like an AMC evidence ID");
    expect(JSON.stringify(refused.body)).not.toContain(privatePrefix);
    const seen = await waitForDrafts(send, approved);
    expect(seen.children[1].text).toContain(id);
    expect(seen.state).toBe("separate");
    expect(seen).not.toHaveProperty("mergeDigest");
    expect(seen).not.toHaveProperty("archive");
    expect((await send("merge", { ...approved, mergeDigest: "2".repeat(64) })).body.code).toBe("A4_REVIEW_CHANGED");
  } finally {
    vi.restoreAllMocks(); vi.unstubAllEnvs(); await f.close();
  }
}, 300_000);

zipTest("a sample pair is not read for an AMC evidence ID, because a sample repeats the owner's input", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const { body, send } = await project(f);
    body.drafts[1]!.example = "The Oak desk opens on Tuesday. EvidenceRef: evh:office_a";
    const review = await send("review", body);
    expect(review.status, JSON.stringify(review.body)).toBe(200);
    const approved = { ...body, reviewDigest: review.body.data.reviewDigest, confirmed: true };
    expect((await send("run", approved)).status).toBe(200);
    const seen = await waitForDrafts(send, approved);
    expect(seen.children[1].text).toContain("EvidenceRef: evh:office_a");
    expect(seen.state).toBe("review");
    expect(seen.mergeDigest).toMatch(/^[a-f0-9]{64}$/);
  } finally { await f.close(); }
}, 300_000);

zipTest("an empty reference list leaves the two replies ready to combine", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const { send, approved } = await runCodexFixturePair(f, "Fictional empty reference list.");
    const seen = await waitForDrafts(send, approved);
    expect(seen.children[1].text).toBe('{"content":"Third fictional draft.","evidenceRefs":[]}');
    expect(seen.state).toBe("review");
    expect(seen.mergeDigest).toMatch(/^[a-f0-9]{64}$/);
  } finally {
    vi.restoreAllMocks(); vi.unstubAllEnvs(); await f.close();
  }
}, 300_000);

test.each(["incomplete reply", "new policy"])("a Codex pair stops before the second dispatch after a first %s", async reason => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const { body, send, path } = await project(f);
    const { launch } = await useCodexPairFixture();
    if (reason === "incomplete reply") body.drafts[0]!.example = "Fictional incomplete reply.";
    const pair = { ...body, provider: "codex", connection: "codex", model: "codex-default", level: "separate" };
    const preview = await send("review", pair);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const { reviewDigest, parentTaskId, children } = preview.body.data;
    const log = join(f.workspace, "pair-transport.jsonl");
    const request = f.request(path + "/trial/drafts/run", { body: { ...pair, confirmed: true, reviewDigest } });
    if (reason === "new policy") {
      await vi.waitFor(() => expect(existsSync(log)).toBe(true), { timeout: 30_000, interval: 50 });
      initActionPolicy(f.workspace, { ...defaultActionPolicy(), parallelDrafts: "deny" });
    }
    const stopped = await request;
    expect(stopped.body).toMatchObject({ data: { state: "blocked", parentTaskId, reason: "DRAFT_FAILED" } });
    expect(launch).toHaveBeenCalledTimes(1);
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
    expect(taskQueue(f.workspace).read(children[1].taskId)).toMatchObject({ sessionId: null, teardown: "not-started" });
  } finally {
    vi.restoreAllMocks(); vi.unstubAllEnvs(); await f.close();
  }
}, 120_000);

test("two recorded Codex drafts reopen after a moving ledger, missed first rule and unavailable CLI", async () => {
  const studio = await import(pathToFileURL(resolve("dist/studio/nativeTaskService.js")).href) as typeof import("../../src/studio/nativeTaskService.js");
  const opened = vi.spyOn(studio, "createNativeTaskService");
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const { body, send } = await project(f);
    const service = opened.mock.results[0]!.value as ReturnType<typeof studio.createNativeTaskService>;
    const poll = service.poll.bind(service);
    let moving = true;
    vi.spyOn(service, "poll").mockImplementation((...args) => {
      const result = poll(...args);
      if (!moving || result.task.state !== "closed") return result;
      moving = false;
      return { ...result, task: { ...result.task, history: unavailableTaskHistory(true, "Moving ledger", true), turnEndReason: null } };
    });
    const drafts = body.drafts.map((entry, i) => ({ ...entry, checks: { include: i ? "Second fictional" : "Missing phrase" } }));
    const pair = { ...body, provider: "codex", connection: "codex", model: "codex-default", level: "separate", drafts };
    const { installed, signIn } = await useCodexPairFixture();
    const preview = await send("review", pair);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const { reviewDigest, children } = preview.body.data;
    const approved = { ...pair, reviewDigest, confirmed: true };
    const run = await send("run", approved);
    expect(run.body).toMatchObject({ data: { state: "working" } });
    const seen = await waitForDrafts(send, approved);
    expect(seen.state).toBe("separate");
    expect(moving).toBe(false);
    expect(seen.children).toMatchObject([
      { taskId: children[0].taskId, text: "First fictional draft.", check: { status: "did-not-pass" } },
      { taskId: children[1].taskId, text: "Second fictional checklist.", check: { status: "passed" } }
    ]);
    expect(seen.children[0].sessionId).not.toBe(seen.children[1].sessionId);
    installed.mockReturnValue(false);
    expect((await send("read", approved)).body.data).toEqual(seen);
    expect((await send("review", pair)).body.code).toBe("A4_CODEX_UNAVAILABLE");
    expect(signIn).toHaveBeenCalledTimes(2);
    const calls = readFileSync(join(f.workspace, "pair-transport.jsonl"), "utf8").trim().split("\n");
    expect(calls).toHaveLength(2);
    for (const line of calls) {
      expect(line).not.toMatch(/Missing phrase|Second fictional/);
      expect(drafts.filter(draft => line.includes(draft.example))).toHaveLength(1);
    }
  } finally {
    vi.restoreAllMocks(); vi.unstubAllEnvs(); await f.close();
  }
}, 180_000);

test("a pair needs two free native slots before either child can start", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const { body: setup, send } = await project(f);
    const body = { ...setup, level: "separate" };
    const { reviewDigest, parentTaskId } = (await send("review", body)).body.data;
    for (let index = 0; index < 3; index++) {
      const started = await f.request("/api/v1/native-tasks", { body: {
        clientRequestId: randomUUID(), agentId: "default", provider: "stub", tools: "none", prompt: "Please keep this task open."
      } });
      expect(started.status, JSON.stringify(started.body)).toBeLessThan(300);
    }
    const refused = await send("run", { ...body, reviewDigest, confirmed: true });
    expect(refused.status, JSON.stringify(refused.body)).toBe(429);
    expect(taskQueue(f.workspace).read(parentTaskId)).toBeNull();
  } finally { await f.close(); }
}, 300_000);
