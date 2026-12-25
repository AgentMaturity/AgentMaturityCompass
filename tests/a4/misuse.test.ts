import { afterEach, expect, test } from "vitest";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { A4Project, a4Workspace } from "./a4Harness.js";

afterEach(() => cleanupGovernanceFixtures());

test("a forbidden action in the brief is a written instruction", async () => {
  const { workspace, alice } = a4Workspace();
  const p = await A4Project.create(workspace, alice);
  await p.proposeAspire();
  const revision = (await p.get(alice)).body.data!.revisionNo;
  expect((await p.get(alice, `/revisions/${revision}`)).body.data!.spec).toMatchObject({
    misuse: [{ mitigation: "Written into the plan. AMC does not check it by itself." }]
  });
}, 60_000);
