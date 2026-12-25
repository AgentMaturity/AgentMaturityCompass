import { afterEach, expect, test, vi } from "vitest";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { Journey } from "./a4Journey.js";
import { refusal } from "./a4Harness.js";

afterEach(() => { vi.unstubAllEnvs(); cleanupGovernanceFixtures(); });

test.each([
  { receipt: false, contact: false, missing: ["deployment.receipt", "monitoring.source"] },
  { receipt: true, contact: false, missing: ["monitoring.source"] },
  { receipt: true, contact: true, missing: [] }
])("release sign-off with receipt $receipt and contact $contact", async ({ receipt, contact, missing }) => {
  const j = await Journey.start();
  await j.toActivate();
  const rel = await j.release();
  if (receipt) expect((await j.deploy(rel.releaseId, {
    packageDigest: rel.packageDigest, leaseIds: [rel.staging.leaseId]
  })).status).toBe(201);
  if (contact) await j.verify(rel.releaseId);
  await j.reviewActivate(receipt);
  const ready = await j.p.get(j.t.alice, "/readiness");
  const reply = await j.p.post(j.t.alice, "/stages/activate/gates/completion/request");
  if (!missing.length) {
    expect(reply.status).toBe(201);
    return;
  }
  expect(refusal(reply)).toEqual([409, "A4_NOT_READY"]);
  expect(ready.body.data).toMatchObject({ allowed: { requestGate: { allowed: false, reasonCodes: missing } } });
  const detail = reply.body.detail as { reasonCodes: string[]; items: { id: string }[] };
  expect(detail.reasonCodes).toEqual(missing);
  expect(detail.items.map(item => item.id)).toEqual(expect.arrayContaining(missing));
  if (receipt) expect(detail.reasonCodes).not.toContain("deployment.receipt");
}, 300_000);
