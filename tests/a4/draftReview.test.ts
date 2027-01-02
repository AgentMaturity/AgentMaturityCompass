import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { publicTaskHttpFixture, type PublicTaskFixture } from "../helpers/publicTaskHttpFixture.js";
import { localTaskModel } from "../helpers/localTaskModel.js";
import { aspireAnswers } from "./a4Harness.js";
import { industryStarters } from "../../src/a4/industryStarters.js";
import { replyEvidenceBytes } from "../../src/attest/replyEvidence.js";
import { verifyRunFile } from "../../src/attest/runManifestVerification.js";
import { getSigningPublicKeyPem } from "../../src/crypto/keys.js";
import { trialChecksDigest } from "../../src/studio/nativeTrial.js";
import { listVerifiedUsers, setUserRoles } from "../../src/auth/authApi.js";
import { openA4Store } from "../../src/a4/a4Store.js";
import { loadVerifiedApprovalPolicy } from "../../src/approvals/approvalPolicyEngine.js";
import { NativeTaskDescriptors } from "../../src/studio/nativeTaskDescriptors.js";
import { signedTrial } from "../../src/studio/nativeTrialManifest.js";
import { loadTrustContext } from "../../src/trust/trustContext.js";
import { canonicalize } from "../../src/utils/json.js";
import { sha256Hex } from "../../src/utils/hash.js";

const answer = "The date is missing on notice C. Ask for the date first.";
const sheet = "Fictional notice C arrived without a date.";
const login = "LOCAL_USER:";
const requestId = () => ({ clientRequestId: randomUUID() });
const ok = async (request: ReturnType<PublicTaskFixture["request"]>) => {
  const { status, body } = await request;
  expect(status, JSON.stringify({ status, code: body.code, error: body.error })).toBeLessThan(300);
  return body.data;
};

async function makeTrial(f: PublicTaskFixture, connection: "sample" | "local",
  choice: string | ReturnType<typeof industryStarters>[number], addReviewer = true) {
  const starter = typeof choice === "string" ? undefined : choice;
  const pack = starter ?? industryStarters().find(p=>p.stationId==="health")!;
  const created = await ok(f.request("/api/v1/a4/projects", { body: { ...requestId(), name: starter?.name ?? "Notice desk",
    expertise: "novice", packId: pack.id, packDigest: pack.digest } }));
  const path = "/api/v1/a4/projects/" + created.projectId;
  const people = await ok(f.request(path + "/members"));
  const ada = people.candidates.find((u: { username: string })=>u.username===f.identities.ada!.username).principalKey;
  const member = addReviewer ? await ok(f.request(path + "/members", { body: { ...requestId(), expectedHeadSeq: created.seq,
    event: "added", principalKey: ada, projectRoles: ["approver"] } })) : created;
  const job = starter ? {
    agent: starter.name + ": " + starter.task, problem: starter.task, goals: [starter.task], audience: ["reviewers"],
    constraints: ["Use only the supplied input."], forbiddenActions: [starter.never], successMetrics: [starter.check]
  } : {
    agent: "Notice desk. Begin with Notice C. Say what is missing and ask for it in one sentence.",
    problem: "Reviewers need to spot a missing date.", audience: ["records reviewers"], goals: ["Flag missing dates."],
    constraints: ["Use the supplied notice only."], forbiddenActions: ["Invent dates or send messages."],
    successMetrics: ["All missing dates named without invention."]
  };
  const saved = await ok(f.request(path + "/stages/aspire/answers", { body: { ...requestId(), expectedHeadSeq: member.seq,
    answers: aspireAnswers({ ...job, stations: [pack.stationId], governance: pack.governance, riskTier: pack.riskTier }) } }));
  const setup = connection==="sample" ? { provider: "stub" } : { provider: "llamacpp", model: "notice-fixture" };
  const checks = typeof choice === "string" ? { include: choice } : { include: choice.examplePhrase, ...choice.exampleChecks };
  const body = { ...requestId(), ...setup, connection, example: starter?.example ?? sheet, checks, expectedHeadSeq: saved.seq };
  const reviewed = await ok(f.request(path + "/trial/review", { body }));
  const { task } = await ok(f.request(path + "/trial/run", { body: { ...body, reviewDigest: reviewed.reviewDigest, confirmed: true } }));
  const query = "/api/v1/native-tasks/" + task.taskId + "?agentId=" + created.agentId;
  const current = async () => (await ok(f.request(query))).task;
  await expect.poll(async () => (await current()).state, { timeout: 90_000, interval: 250 }).toBe("closed");
  const ref = { taskId: task.taskId, sessionId: (await current()).sessionId, expectedHeadSeq: saved.seq };
  const send = (action: string, data: object, identity = "owner", headers?: Record<string, string | undefined>) =>
    f.request(path + "/trial/handoff/" + action, { identity, headers, body: data });
  return { path, ref, ada, send, prompt: reviewed.prompt, packId: pack.id };
}

test("a sample result stays private and cannot open an A4 draft review", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const { send, ref } = await makeTrial(f, "sample", "a");
    const result = await send("preview", ref);
    expect(result.status).toBe(409);
    expect(result.body.code).toBe("A4_REVIEW_REAL_RUN");
    expect((await send("preview", ref, "other")).status).toBe(403);
    expect((await send("preview", ref, "owner", { "x-forwarded-for": "127.0.0.1" })).status).toBe(403);
    expect((await send("preview", ref, "owner", { "x-amc-native-csrf": undefined })).status).toBe(403);
  } finally { await f.close(); }
}, 200_000);

async function countedModel(reply = answer) {
  let calls = 0;
  const server = localTaskModel("notice-fixture", () => { calls++; return reply; });
  server.listen(9931, "127.0.0.1");
  await once(server, "listening");
  return { calls: () => calls, close: () => server.close() };
}

// Opt in to the dedicated loopback fixture port. Never accept a pre-existing provider.
if (process.env.AMC_DRAFT_REVIEW_TEST === "1") test.each([
  "EvidenceRef: evh:notice_c", "EvidenceRefs:\n- none\n- https://example.invalid/notice_c",
  "EvidenceRefs: none, https://example.invalid/notice_c"
])("an AMC evidence ID written by the model blocks sharing even if the selected words passed (%s)", async suffix => {
  const model = await countedModel(answer + "\n" + suffix);
  try {
    const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, localInference: true });
    try {
      const { ref, send } = await makeTrial(f, "local", "notice C");
      const preview = await send("preview", ref);
      expect(preview.status).toBe(409);
      expect(preview.body.code).toBe("A4_REVIEW_EVIDENCE_ID");
      // The same sentence answers an owner's preview and an invited reviewer's open, so it tells neither of them to run or share.
      expect(preview.body.error).toMatch(/: The reply contains what looks like an AMC evidence ID\. AMC supplied none for this example, so AMC does not share this reply for review\.$/);
      expect(JSON.stringify(preview.body)).not.toContain("notice_c");
      expect(model.calls()).toBe(1);
    } finally { await f.close(); }
  } finally { model.close(); }
}, 200_000);

if (process.env.AMC_DRAFT_REVIEW_TEST === "1") test.each([
  { suffix: "", status: "passed" },
  { suffix: " EvidenceRef: evh:office_a", status: "did-not-pass" }
])("the signed electricity checks replay as $status with an empty reference list and suffix $suffix", async ({ suffix, status }) => {
  const starter = industryStarters().find(pack => pack.id === "ubiquity-to-utility")!;
  const checks = { include: starter.examplePhrase, ...starter.exampleChecks };
  const reply = JSON.stringify({ content: "Electricity use fell by 15 kWh." + suffix, evidenceRefs: [] });
  const model = await countedModel(reply);
  try {
    const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, localInference: true });
    try {
      const { path, ref, send } = await makeTrial(f, "local", starter);
      const { taskId, sessionId } = ref;
      const record = await ok(f.request(path + "/trial/manifest", { body: { taskId, sessionId } }));
      expect(record.replyRulesSha256).toBe(trialChecksDigest(checks));
      const file = await replyEvidenceBytes(record, reply, checks);
      const verified = await verifyRunFile(file, record.runCode);
      expect(verified.key).toBe(sha256Hex(getSigningPublicKeyPem(f.workspace, "artifact-seal")));
      expect(verified.run.trial?.packDigest).toBe(starter.digest);
      expect(verified.replyEvidence).toEqual({ matched: true, replayed: 3 });
      expect(verified.checked).toMatchObject({ status, textDigest: sha256Hex(reply), rules: [
        { kind: "include", passed: true }, { kind: "avoid", passed: !suffix }, { kind: "requiredTerms", passed: true }
      ] });
      const preview = await send("preview", ref);
      if (suffix) {
        expect(preview.status).toBe(409);
        expect(preview.body.code).toBe("A4_REVIEW_CHECK_REQUIRED");
        expect(JSON.stringify(preview.body)).not.toContain("evh:office_a");
      } else {
        expect(preview.status).toBe(200);
        expect(preview.body.data.reply).toBe(reply);
      }
      expect(model.calls()).toBe(1);
    } finally { await f.close(); }
  } finally { model.close(); }
}, 200_000);

if (process.env.AMC_DRAFT_REVIEW_TEST === "1") test.each([
  { title: "still opens after the descriptor binding upgrade", reply: answer, marked: false },
  { title: "opens for a negative flag without references", reply: JSON.stringify({ content: answer, hasEvidenceRefs: false }), marked: false },
  { title: "stays private when the second list item is an ID", reply: answer + "\nEvidenceRefs:\n- none\n- notice_c", marked: true },
  { title: "with a flagged reply stays private and can be withdrawn", reply: answer + "\nEvidenceRef: evh:notice_c", marked: true }
])("a pending early v1 invitation $title", async ({ reply, marked }) => {
  const model = await countedModel(reply);
  try {
    const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, localInference: true });
    try {
      const { ref, ada, send, prompt, packId } = await makeTrial(f, "local", "notice C");
      const task = new NativeTaskDescriptors(f.workspace).read(ref.taskId)!;
      const projectId = task.trial!.projectId;
      const signed = signedTrial(f.workspace, task, ref.sessionId, projectId, loadTrustContext(), { recordedOnly: true });
      if (!("replyCheck" in signed) || !signed.replyCheck) throw Error("Expected the checked reply");
      const { signerFingerprint } = listVerifiedUsers(f.workspace);
      // Recreate the view emitted by 8defa2123 even when today's preview would withhold it.
      const view = { prompt, reply, provider: task.provider, model: task.model, packId,
        checked: ["include"], checkedAt: signed.replyCheck.recordedAt, creator: f.identities.owner!.username,
        recipients: [{ key: ada, name: f.identities.ada!.username }] };
      const digest = sha256Hex(canonicalize({ ...view, signerFingerprint, taskId: ref.taskId, projectId,
        policy: loadVerifiedApprovalPolicy(f.workspace).policy, runDigest: signed.replyCheck.runDigest, fingerprint: signed.keyFingerprint }));
      if (!marked) {
        const { digest: current, ...preview } = await ok(send("preview", ref));
        expect(preview).toEqual(view);
        expect(digest).not.toEqual(current);
      }
      const store = openA4Store(f.workspace), reviewId = randomUUID();
      try {
        const ownerKey = store.readHead(projectId)!.created_by_key;
        const requestedAt = Date.now(), expiresAt = requestedAt + 86_400_000;
        const item = store.addComment(projectId, { actor: { key: ownerKey, username: view.creator },
          cardId: "draft-review", expectedHeadSeq: ref.expectedHeadSeq, body: "Early local feedback request.",
          draftReview: { schema: "amc.a4-draft-review/v1", reviewId, digest, taskId: ref.taskId,
            ownerKey, recipient: ada, status: "waiting", requestedAt, expiresAt } });
        if (item.replay) throw Error("Expected a new signed invitation");
        const at = { reviewId, expectedHeadSeq: item.seq };
        if (marked) {
          const held = await send("preview", { ...ref, expectedHeadSeq: item.seq });
          expect(held.body.code).toBe("A4_REVIEW_PENDING");
          for (const response of [await send("open", at, "ada"),
            await send("decide", { ...at, ...requestId(), choice: "keep", digest }, "ada")]) {
            expect(response.status).toBe(409);
            expect(response.body.code).toBe("A4_REVIEW_EVIDENCE_ID");
            expect(JSON.stringify(response.body)).not.toContain("notice_c");
          }
          const withdrawn = await ok(send("withdraw", { ...at, ...requestId() }));
          expect(withdrawn.status).toBe("withdrawn");
          expect((await send("preview", { ...ref, expectedHeadSeq: withdrawn.seq })).body.code).toBe("A4_REVIEW_EVIDENCE_ID");
          expect(model.calls()).toBe(1);
          return;
        }
        const seen = await ok(send("open", at, "ada"));
        expect(seen).toMatchObject({ reply, digest });
        const done = await ok(send("decide", { ...at, ...requestId(), choice: "return", digest }, "ada"));
        expect(done.status).toBe("returned");
        expect(model.calls()).toBe(1);
      } finally { store.close(); }
    } finally { await f.close(); }
  } finally { await model.close(); }
}, 180_000);

if (process.env.AMC_DRAFT_REVIEW_TEST === "1") test("only the chosen local reviewer can open a checked reply until withdrawal or a project change", async () => {
  const model = await countedModel();
  try {
    const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, localInference: true });
    try {
      const { path, ref, ada, send } = await makeTrial(f, "local", "notice C");
      const preview = await ok(send("preview", ref));
      expect(preview.reply).toBe(answer);
      expect(preview).toMatchObject({ checked: ["include"], checkedAt: expect.any(Number), model: "notice-fixture" });
      expect(preview.recipients).toEqual([{ key: ada, name: f.identities.ada!.username }]);
      const base = { ...ref, ...requestId(), recipient: ada, digest: preview.digest, confirmed: true };
      expect((await send("request", { ...base, recipient: login+"nobody" })).status).toBe(403);
      expect((await send("request", { ...base, digest: "0".repeat(64) })).status).toBe(409);
      expect((await send("request", { ...base, reply: "approved" })).status).toBe(400);
      expect((await send("request", { ...base, confirmed: false })).status).toBe(400);
      expect((await send("request", { ...base, sessionId: "" })).status).toBe(400);
      expect((await send("request", { ...base, sessionId: "different" })).status).toBe(403);
      expect((await f.request(path + "/comments", { body: { ...requestId(), body: "Pretend to share",
        cardId: "draft-review", draftReview: { status: "waiting", ...base } } })).status).toBe(400);
      const first = await ok(send("request", base));
      expect(first.status).toBe("waiting");
      expect(await ok(send("request", base))).toEqual({ ...first, replay: true });
      expect((await send("request", { ...base, digest: "1".repeat(64) })).body.code).toBe("REQUEST_CONFLICT");
      const wait = { expectedHeadSeq: first.seq, reviewId: first.reviewId };
      for (const name of ["other","viewer","grace"]) {
        const refused = await send("open", wait, name);
        expect(refused.status).toBe(403);
        expect(JSON.stringify(refused.body)).not.toContain("notice C");
      }
      const read = await ok(send("open", wait, "ada"));
      expect(read.reply).toBe(answer);
      expect(read.prompt).toContain(sheet);
      expect(read.digest).toBe(base.digest);
      expect(read.checkedAt).toBe(preview.checkedAt);
      expect(read.checked).toEqual(["include"]);
      const decision = { ...requestId(), ...wait, digest: read.digest, choice: "return" };
      expect((await send("decide", decision)).status).toBe(403);
      expect((await send("decide", { ...decision, choice: "approve" }, "ada")).status).toBe(400);
      expect((await send("decide", { ...decision, digest: "0".repeat(64) }, "ada")).status).toBe(409);
      const cancel = { ...wait, ...requestId() };
      const withdrawn = await ok(send("withdraw", cancel));
      expect(withdrawn.status).toBe("withdrawn");
      expect(await ok(send("withdraw", cancel))).toEqual({ ...withdrawn, replay: true });
      expect(await ok(send("request", base))).toEqual({ ...first, replay: true });
      expect((await send("open", wait, "ada")).status).toBe(409);
      expect((await send("decide", decision, "ada")).status).toBe(409);
      const next = { ...ref, expectedHeadSeq: withdrawn.seq };
      const digest = (await ok(send("preview", next))).digest;
      const second = await ok(send("request", { ...base, ...requestId(), ...next, digest }));
      expect(second.reviewId).not.toBe(first.reviewId);
      const at = { expectedHeadSeq: second.seq, reviewId: second.reviewId };
      const reviewed = await ok(send("open", at, "ada"));
      const chosen = { ...at, ...requestId(), choice: "keep", digest: reviewed.digest };
      const done = await ok(send("decide", chosen, "ada"));
      expect(done).toMatchObject({ status: "kept", effect: "feedback-only" });
      expect(await ok(send("decide", chosen, "ada"))).toEqual({ ...done, replay: true });
      // An interrupted client can retry. The cache is not the signed review.
      const db = new Database(join(f.workspace, ".amc/evidence.sqlite"), { fileMustExist: true });
      try {
        const edited = db.prepare("UPDATE a4_requests SET response_json = ? WHERE client_request_id = ?")
          .run(JSON.stringify({ ...done, status: "returned", extra: "stale result" }), chosen.clientRequestId);
        expect(edited.changes).toBe(1);
      } finally { db.close(); }
      expect(await ok(send("decide", chosen, "ada"))).toEqual({ ...done, replay: true });
      expect((await send("decide", { ...chosen, choice: "return" }, "ada")).body.code).toBe("REQUEST_CONFLICT");
      const incomplete = new Database(join(f.workspace, ".amc/evidence.sqlite"), { fileMustExist: true });
      try {
        incomplete.prepare("UPDATE a4_requests SET response_json = ? WHERE client_request_id = ?")
          .run('{"status":', chosen.clientRequestId);
      } finally { incomplete.close(); }
      expect(await ok(send("decide", chosen, "ada"))).toEqual({ ...done, replay: true });
      expect((await send("open", at, "ada")).status).toBe(409);
      const project = await ok(f.request(path));
      expect(project.stage).toBe("aspire");
      expect(project.headSeq).toBe(done.seq);
      const comments = await ok(f.request(path+"/comments"));
      expect(JSON.stringify(comments)).not.toContain(answer);
      expect(JSON.stringify(comments)).not.toContain(sheet);
      expect(model.calls()).toBe(1);
      async function again(seq: number) {
        const updated = { ...ref, expectedHeadSeq: seq };
        const { digest } = await ok(send("preview", updated));
        const waiting = await ok(send("request", { ...base, ...requestId(), ...updated, digest }));
        return { reviewId: waiting.reviewId, expectedHeadSeq: waiting.seq };
      }
      const third = await again(done.seq);
      expect((await ok(send("inbox", { expectedHeadSeq: third.expectedHeadSeq }, "ada"))).status).toBe("waiting");
      const note = await ok(f.request(path + "/comments", { body: { ...requestId(), body: "Check the date.",
        cardId: "draft-review" } }));
      expect((await send("open", third, "ada")).status).toBe(409);
      expect((await send("open", { ...third, expectedHeadSeq: note.seq }, "ada")).status).toBe(409);
      expect((await ok(send("inbox", { expectedHeadSeq: note.seq }, "ada"))).status).toBe("none");
      const fourth = await again(note.seq);
      const removed = await ok(f.request(path + "/members", { body: { ...requestId(), event: "removed",
        expectedHeadSeq: fourth.expectedHeadSeq, principalKey: ada } }));
      const refused = await send("open", { ...fourth, expectedHeadSeq: removed.seq }, "ada");
      expect([403, 409]).toContain(refused.status);
      expect((await send("decide", chosen, "ada")).status).toBe(403);
      expect((await send("request", base)).status).toBe(403);
      expect(JSON.stringify(refused.body)).not.toContain(sheet);
      const restored = await ok(f.request(path + "/members", { body: { ...requestId(), event: "added",
        expectedHeadSeq: removed.seq, principalKey: ada, projectRoles: ["reviewer"] } }));
      const fifth = await again(restored.seq);
      expect((await ok(send("open", fifth, "ada"))).reply).toBe(answer);
      const failing = await makeTrial(f, "local", "missing words");
      const unchecked = await failing.send("preview", failing.ref);
      expect(unchecked.status).toBe(409);
      expect(unchecked.body.code).toBe("A4_REVIEW_CHECK_REQUIRED");
      setUserRoles({ workspace: f.workspace, username: f.identities.ada!.username, roles: ["VIEWER"] });
      const revoked = await send("open", fifth, "ada");
      expect([401, 403]).toContain(revoked.status);
      expect([401, 403]).toContain((await send("decide", chosen, "ada")).status);
      expect(JSON.stringify(revoked.body)).not.toContain(sheet);
      expect(model.calls()).toBe(2);
    } finally { await f.close(); }
  } finally { model.close(); }
}, 300_000);

// Run with the packed browser dependencies and the same isolated Studio as the API tests.
// The fixture exposes no external URL or account and counts any accidental second inference.
if (process.env.AMC_DRAFT_REVIEW_BROWSER === "1") test("two signed-in local people hand off one reply in Studio", async () => {
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const { submitFixtureLogin } = await import("../e2e/fixture-login.mjs");
  const model = await countedModel();
  try {
    const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, localInference: true });
    const browser = await (process.env.AMC_REVIEW_WEBKIT === "1" ? webkit : chromium).launch({ headless: true })
      .catch(async error => { await f.close(); throw error; });
    try {
      const { ref, path } = await makeTrial(f, "local", "notice C", false);
      const projectId = path.split("/").pop()!;
      const errors: string[] = [];
      async function signIn(person: string, url: string) {
        const page = await browser.newPage({ viewport: { width: process.env.AMC_DESKTOP_BROWSER === "1" ? 1280 : person === "ada" ? 375 : 1080, height: 840 }, serviceWorkers: "block" });
        page.setDefaultTimeout(40_000);
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => new URL(route.request().url()).origin === f.base
          ? route.continue() : route.abort("blockedbyclient"));
        await page.goto(f.base + "/console/" + url);
        await page.locator('a[href*="login?next="]').click();
        await submitFixtureLogin(page, f.identities[person]!);
        await page.waitForURL(url => !url.pathname.endsWith("login"));
        return page;
      }
      const owner = await signIn("owner", "a4?try=1&project=" + projectId + "&task=" + ref.taskId);
      const share = owner.locator("[data-review-draft]");
      const picture = async (page: typeof owner, step: string) => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
        const region = page.locator(".a4-draft-review");
        if (process.env.AMC_TRIAL_SHOTS) await region.screenshot({ path: process.env.AMC_TRIAL_SHOTS + "/" + step + ".png", animations: "disabled" });
      };
      const trialUrl = owner.url();
      await share.getByRole("button", { name: "Preview what to share" }).click();
      await share.getByRole("link", { name: "See project members" }).click();
      const members = owner.locator(".a4-members");
      await check(members).toBeVisible({ timeout: 30_000 });
      const name = f.identities.ada!.username;
      await members.getByRole("combobox", { name: "Project role for " + name }).selectOption("reviewer");
      const added = owner.waitForResponse(response => response.url().endsWith("/members") && response.request().method() === "POST");
      await members.getByRole("button", { name: "Add " + name + " to the project" }).click();
      expect((await added).ok()).toBe(true);
      await check(members.getByRole("combobox", { name: "Project role for " + name })).toHaveCount(0, { timeout: 30_000 });
      await owner.goto(trialUrl);
      await share.getByRole("button", { name: "Preview what to share" }).click();
      await check(share).toContainText(sheet);
      await check(share).toContainText(answer);
      await check(share).toContainText("Must include");
      await check(share).toContainText("notice-fixture");
      await share.getByRole("combobox").selectOption({ label: f.identities.ada!.username });
      await check(share.getByRole("button", { name: "Ask for feedback" })).toBeDisabled();
      await share.getByRole("checkbox").check();
      await picture(owner, "confirm");
      await share.getByRole("button", { name: "Ask for feedback" }).click();
      await check(share).toContainText("Waiting for feedback");
      const ada = await signIn("ada", "a4Project?project=" + projectId);
      const review = ada.locator(".a4-draft-review");
      await check(review).toContainText("Your feedback was requested", { timeout: 30_000 });
      await check(ada.locator("body")).not.toContainText(answer);
      await picture(ada, "waiting");
      await review.getByRole("button", { name: "Open draft" }).click();
      await check(review).toContainText(answer, { timeout: 30_000 });
      await check(review).toContainText(sheet);
      await check(review).toContainText("Must include");
      await check(review).toContainText("notice-fixture");
      await picture(ada, "review");
      await review.getByRole("button", { name: "Return for changes" }).click();
      await check(review).toContainText("asked for changes", { timeout: 30_000 });
      await check(ada.locator("body")).not.toContainText(answer);
      await share.getByRole("button", { name: "Check for feedback" }).click();
      await check(share).toContainText("asked for changes", { timeout: 30_000 });
      await owner.reload();
      await check(share).toContainText("asked for changes", { timeout: 30_000 });
      await picture(owner, "feedback");
      for (const target of [ada, owner]) {
        await target.route("**/trial/handoff/inbox", route => route.fulfill({ status: 403,
          json: { code: "AMC_RESIDENCY_EGRESS_BLOCKED", error: "Review storage before opening feedback." } }));
        await target.reload();
        await check(target.locator("#a4StorageHold")).toBeVisible({ timeout: 12_000 });
        await check(target.locator("[data-a4-action], .a4-draft-review, [data-review-draft]")).toHaveCount(0);
        await check(target.locator("#app")).not.toContainText(answer);
      }
      expect(model.calls()).toBe(1);
      expect(errors).toEqual([]);
    } finally { await browser.close(); await f.close(); }
  } finally { model.close(); }
}, 300_000);

test("an approver sees the case and result for a project version without the private trial text", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const { path, ref, prompt, packId } = await makeTrial(f, "sample", "a");
    const results = path + "/trial/results";
    expect((await f.request(results, { identity: "grace" })).status).toBe(403);
    const data = await ok(f.request(results, { identity: "ada" }));
    expect(data.items).toMatchObject([{ caseId: expect.any(String), revisionNo: expect.any(Number),
      provider: "stub", status: expect.stringMatching(/^(passed|did-not-pass)$/), checks: [{ kind: "include", passed: expect.any(Boolean) }] }]);
    expect(data.items[0].earlierPack).toBe(false);
    // The fixture serves the compiled catalog. Leave the signed project and the original reply untouched.
    const catalog = await import(pathToFileURL(resolve("dist/domains/industryPacks.js")).href) as typeof import("../../src/domains/industryPacks.js");
    const pack = catalog.getPackById(packId)!;
    const version = pack.version;
    try {
      pack.version = "next";
      const history = await ok(f.request(results, { identity: "ada" }));
      expect(history.items).toEqual([{ ...data.items[0], earlierPack: true }]);
    } finally { pack.version = version; }
    const shown = JSON.stringify(data);
    for (const hidden of [sheet, ref.sessionId, ref.taskId, prompt, answer]) expect(shown).not.toContain(hidden);
  } finally { await f.close(); }
}, 420_000);
