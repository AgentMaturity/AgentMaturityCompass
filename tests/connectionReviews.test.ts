import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { applyReview, preview } from "../src/a4/reviewedChange.js";
import { initWorkspace } from "../src/workspace.js";

test("one current owner session can apply the reviewed change once within five minutes", async () => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "connection-review-")));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const owner = { workspace, actorId: "owner", session: randomUUID(), kind: "watch" as const, check() {} };
  const second = { ...owner, actorId: "second", session: randomUUID() };
  const publish = vi.fn(async (check: () => void) => { check(); return true; });
  async function prepare(actor = owner) {
    const view = await preview(actor, async () => ({ identities: [], display: { files: [], warnings: [] }, publish }));
    return { action: "apply" as const, reviewId: String(view.reviewId), digest: String(view.digest) };
  }
  const refused = { code: "REVIEW_CHANGED" };
  const review = await prepare();
  await expect(applyReview({ ...owner, session: randomUUID() }, review)).rejects.toMatchObject(refused);
  await expect(applyReview({ ...owner, actorId: "second" }, review)).rejects.toMatchObject(refused);
  const concurrent = await prepare(second);
  const first = applyReview(owner, review);
  await expect(applyReview(second, concurrent)).rejects.toMatchObject(refused);
  await expect(first).resolves.toBe(true);
  await expect(applyReview(owner, review)).rejects.toMatchObject(refused);
  const late = await prepare();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 300_000);
  try { await expect(applyReview(owner, late)).rejects.toMatchObject(refused); }
  finally { clock.mockRestore(); }
  const moved = await prepare();
  renameSync(workspace, workspace + "-moved");
  mkdirSync(workspace);
  await expect(applyReview(owner, moved)).rejects.toMatchObject(refused);
  expect(publish).toHaveBeenCalledTimes(1);
});
