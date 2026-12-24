import { mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { a4ProjectsRoot } from "../../src/a4/a4Blobs.js";
import { projectComments } from "../../src/a4/a4Comments.js";
import type { A4Route } from "../../src/a4/a4Router.js";
import { openA4Store } from "../../src/a4/a4Store.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { A4Project, a4Workspace } from "./a4Harness.js";

const LOADED_MS = 120_000;
afterEach(() => cleanupGovernanceFixtures());

test("a comment whose private text is damaged, gone or unreadable stays in the list with its reason", async () => {
  const { workspace, owner } = a4Workspace({ solo: true });
  const project = await A4Project.create(workspace, owner);
  const dir = join(a4ProjectsRoot(workspace), project.projectId, "private");
  const write = async (body: string) => {
    const before = new Set(readdirSync(dir));
    await project.ok(owner, "/comments", { cardId: "aspire.brief", body, expectedHeadSeq: undefined });
    const [added, ...more] = readdirSync(dir).filter(name => name.endsWith(".enc") && !before.has(name));
    expect(more).toEqual([]);
    return join(dir, added!);
  };
  const damaged = await write("Damaged note");
  const gone = await write("Lost note");
  const folder = await write("Replaced note");
  await write("Readable note");
  writeFileSync(damaged, "not the sealed bytes");
  renameSync(gone, gone + ".moved");
  renameSync(folder, folder + ".moved");
  mkdirSync(folder);
  const { status, body } = await project.get(owner, "/comments?card=aspire.brief");
  expect(status).toBe(200);
  const comments = body.data!.comments as { body: string | null; reasonCode: string | null; via: string | null }[];
  expect(comments.map(row => [row.body, row.reasonCode, row.via])).toEqual([
    [null, "BLOB_INTEGRITY", "studio"], [null, "BLOB_MISSING", "studio"], [null, "BLOB_UNREADABLE", "studio"],
    ["Readable note", null, "studio"]
  ]);
  expect((await project.get(owner, "/comments?card=other")).body.data?.comments).toEqual([]);
}, LOADED_MS);

test("a comment recorded before AMC noted where it was written says so instead of naming Studio", async () => {
  const { workspace, owner } = a4Workspace({ solo: true });
  const project = await A4Project.create(workspace, owner);
  await project.ok(owner, "/comments", { cardId: "aspire.brief", body: "Early note", expectedHeadSeq: undefined });
  const store = openA4Store(workspace);
  try {
    const listed = (snapshot: (id: string) => ReturnType<typeof store.snapshot>) =>
      projectComments({ workspace, store: { snapshot } } as unknown as A4Route, project.projectId).map(({ body, via }) => [body, via]);
    expect(listed(id => store.snapshot(id))).toEqual([["Early note", "studio"]]);
    // An older signed COMMENT has no `via`. Today's writer always records one, so take it out of the verified copy.
    expect(listed(id => {
      const now = store.snapshot(id);
      return { ...now, links: now.links.map(link => ({ ...link, body: { ...link.body, via: undefined } })) };
    })).toEqual([["Early note", null]]);
  } finally { store.close(); }
}, LOADED_MS);
