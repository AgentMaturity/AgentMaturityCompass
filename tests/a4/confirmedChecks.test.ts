import { afterEach, expect, test } from "vitest";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { A4Project, a4Workspace, aspireAnswers, requestId } from "./a4Harness.js";

afterEach(() => cleanupGovernanceFixtures());

test("confirmation records the marked questions once on the signed step", async () => {
  const { workspace, alice } = a4Workspace();
  const p = await A4Project.create(workspace, alice);
  await p.ok(alice, "/stages/aspire/answers", { answers: aspireAnswers({ markets: ["IN"] }) });
  await p.ok(alice, "/stages/aspire/understand");
  const url = "/stages/aspire/confirm-understanding";
  const head = p.head;
  for (const checked of [["riskTier", "riskTier"], ["notAQuestion"], ["agent", "problem", "markets", "audience"], [1]]) {
    expect((await p.post(alice, url, { confirmed: true, checked })).status).toBe(400);
  }
  const checked = ["riskTier", "governance", "markets"];
  const body = { confirmed: true, checked, expectedHeadSeq: head, clientRequestId: requestId() };
  expect((await p.post(alice, url, body)).status).toBe(201);
  expect(p.head).toBe(head + 1);
  expect((await p.ok(alice, url, body)).body.data!.replay).toBe(true);
  const rows = (await p.get(alice, "/transitions?cursor=" + (head + 1))).body.data!.transitions;
  expect(rows).toMatchObject([{ kind: "STEP", actorUsername: "alice", body: { to: "understood", checked } }]);
  expect((await p.get(alice, "/readiness")).body.data!.integrity).toMatchObject({ valid: true });
}, 60_000);

test.each([{ checked: undefined }, { checked: ["riskTier", "governance"] }])("confirmation keeps the supplied subset %j", async ({ checked }) => {
  const { workspace, alice } = a4Workspace();
  const p = await A4Project.create(workspace, alice);
  await p.ok(alice, "/stages/aspire/answers", { answers: aspireAnswers() });
  await p.ok(alice, "/stages/aspire/understand");
  expect((await p.post(alice, "/stages/aspire/confirm-understanding", { confirmed: true, checked: ["markets"] })).status).toBe(400);
  await p.ok(alice, "/stages/aspire/confirm-understanding", { confirmed: true, checked });
  const rows = (await p.get(alice, "/transitions?cursor=" + p.head)).body.data!.transitions as { body: Record<string, unknown> }[];
  expect(Object.hasOwn(rows[0]!.body, "checked")).toBe(checked !== undefined);
  expect(rows[0]!.body.checked).toEqual(checked);
}, 60_000);
