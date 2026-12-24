import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createDraftDirectory, discardDraftDirectory, draftGitVersion, draftZipAvailable, supportsDraftZip } from "../../src/a4/draftWorktrees.js";
import { initUsersConfig } from "../../src/auth/authApi.js";
import { defaultActionPolicy, initActionPolicy } from "../../src/governor/actionPolicyStore.js";
import { openSessionEventStore } from "../../src/persistence/openSessionEventStore.js";
import { AMCNativeClient } from "../../src/sdk/nativeAgentClient.js";
import { taskQueue } from "../../src/studio/taskQueueStore.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { validationOperatorFixture } from "../helpers/nativeValidationOperator.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import { a4, A4Project, aspireAnswers, serviceFor } from "./a4Harness.js";

// Beside its other work the delivery test waits up to 90 seconds for both drafts.
const LOADED_MS = 300_000;
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

test("cleanup is bound to a private checkout's identity even after a temporary directory change", () => {
  const { root, identity } = createDraftDirectory();
  try {
    expect(() => discardDraftDirectory({ ...identity, name: "../outside" })).toThrow("Invalid private draft directory");
    expect(() => discardDraftDirectory({ ...identity, parent: "." })).toThrow("Private draft location changed");
    expect(() => discardDraftDirectory({ ...identity, fingerprint: "different" })).toThrow("identity changed");
    expect(existsSync(root)).toBe(true);
    vi.stubEnv("TMPDIR", root);
  } finally { discardDraftDirectory(identity); }
  expect(existsSync(root)).toBe(false);
  expect(() => discardDraftDirectory(identity)).not.toThrow();
});

const zip = draftZipAvailable() && supportsDraftZip(await draftGitVersion());

test("two reviewed replies require a separate matching merge decision before ZIP delivery", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "draft-delivery-")));
  const workspace = join(root, "workspace");
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(root, "credentials.yaml"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_A4_PREVIEW", "1");
  validationOperatorFixture(workspace, "success");
  try {
    openSessionEventStore(workspace, "sqlite").close();
    const owner = { userId: initUsersConfig({ workspace, username: "desk-owner", password: randomUUID() }).owner.userId };
    pinWorkspaceMonitor(workspace);
    // Preserve the launch identity while redirecting the child to the compiled entry point.
    const start = AMCNativeClient.start.bind(AMCNativeClient);
    vi.spyOn(AMCNativeClient, "start").mockImplementation(options =>
      start(Object.assign(options, { command: [process.execPath, resolve("dist/cli.js")] as const })));
    const project = await A4Project.create(workspace, owner);
    await project.ok(owner, "/stages/aspire/answers", { answers: aspireAnswers() });
    const post = (action: string, body: object) =>
      a4(workspace, owner, "POST", project.path + "/trial/drafts/" + action, body, { local: true });
    const drafts = [{ file: "first.txt", example: "Fictional parcel A arrived." },
      { file: "second.txt", example: "Fictional parcel B is late." }];
    const body = { clientRequestId: randomUUID(), expectedHeadSeq: project.head, provider: "stub", connection: "sample",
      level: "review-merge", drafts };
    initActionPolicy(workspace, { ...defaultActionPolicy(), parallelDrafts: "separate" });
    expect((await post("review", body)).body.code).toBe("A4_DRAFT_POLICY");
    expect((await post("review", { ...body, level: "separate" })).status).toBe(200);
    expect((await post("review", { ...body, model: "not-a-stub" })).body.code).toBe("INPUT_INVALID");
    initActionPolicy(workspace, { ...defaultActionPolicy(), parallelDrafts: "review-merge" });
    const preview = await post("review", body);
    if (!zip) {
      // A computer without Git 2.38 or newer cannot combine drafts. AMC says so before it queues anything.
      expect([preview.status, preview.body.code]).toEqual([409, "A4_DRAFT_ZIP_UNAVAILABLE"]);
      return;
    }
    expect(preview.status, preview.body.code).toBe(200);
    const { parentTaskId, reviewDigest } = preview.body.data!;
    const queue = taskQueue(workspace);
    const approved = { ...body, confirmed: true, reviewDigest };
    expect((await post("run", { ...approved, drafts: [...drafts].reverse() })).body.code).toBe("A4_REVIEW_CHANGED");
    expect((await post("read", approved)).body.code).toBe("A4_REVIEW_CHANGED");
    expect(queue.read(String(parentTaskId))).toBeNull();
    expect((await post("run", approved)).body.data?.state).toBe("working");
    const read = async () => (await post("read", approved)).body.data;
    await expect.poll(async () => (await read())?.state, { timeout: 90_000, interval: 250 }).toBe("review");
    const ready = await read();
    expect(ready).not.toHaveProperty("archive");
    expect(ready?.children).toMatchObject(drafts.map(({ file }) => ({ file, text: expect.any(String) })));
    for (const action of ["keep", "merge"]) {
      expect((await post(action, { ...approved, mergeDigest: "0".repeat(64) })).body.code).toBe("A4_REVIEW_CHANGED");
    }
    const delivery = { ...approved, mergeDigest: ready?.mergeDigest };
    const merged = await post("merge", delivery);
    expect(merged.body.data).toMatchObject({ state: "combined", parentTaskId });
    const bytes = Buffer.from(String(merged.body.data!.archive), "base64");
    expect(sha256Hex(bytes)).toBe(merged.body.data!.archiveSha256);
    expect(bytes.subarray(0, 4)).toEqual(Buffer.from([80, 75, 3, 4]));
    for (const draft of drafts) expect(bytes.includes(Buffer.from(draft.file))).toBe(true);
    expect((await post("merge", delivery)).body.code).toBe("A4_REVIEW_CHANGED");
  } finally {
    await serviceFor(workspace).close();
    lockVault(workspace);
    rmSync(root, { recursive: true, force: true });
  }
}, LOADED_MS);
