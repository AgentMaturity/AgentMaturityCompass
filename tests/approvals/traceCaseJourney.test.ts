import { createServer } from "node:http";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { governanceFixture, cleanupGovernanceFixtures, loginAs, AGENT } from "../governor/governanceFixture.js";
import { ensureLeaseRevocationStore, issueLeaseForCli } from "../../src/leases/leaseCli.js";
import { workspaceIdFromDirectory } from "../../src/workspaces/workspaceId.js";
import { handleOtlpHttp } from "../../src/watch/otlpReceiver.js";
import { listProjectedSpans, projectionLeaseRoute } from "../../src/watch/traceProjection.js";
import {
  createTraceCase,
  changeTraceCase,
  publishTraceCase,
  showTraceCase,
  traceCaseInbox,
} from "../../src/casebooks/traceCaseReview.js";
import { readDatasetRevision, editDataset } from "../../src/eval/datasetRevisions.js";

afterEach(cleanupGovernanceFixtures);
async function prepare() {
  const { workspace } = governanceFixture();
  const author = loginAs(workspace, "case-author", ["OPERATOR"]),
    a = loginAs(workspace, "review-left", ["APPROVER"]),
    b = loginAs(workspace, "review-right", ["APPROVER"]),
    auditor = loginAs(workspace, "review-auditor", ["AUDITOR"]);
  const projectId = "support",
    scope = { projectId, agentId: AGENT };
  ensureLeaseRevocationStore(workspace);
  const { token } = issueLeaseForCli({
    workspace,
    workspaceId: workspaceIdFromDirectory(workspace),
    agentId: AGENT,
    ttl: "5m",
    scopes: "hook:observe",
    routes: "/hooks/otlp," + projectionLeaseRoute(projectId),
    models: "*",
    rpm: 100,
    tpm: 100,
    claimKind: "synthetic_example",
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    void handleOtlpHttp({ workspace, req, res, url, pathname: url.pathname });
  });
  await new Promise<void>((ok, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", ok);
  });
  try {
    const span = {
      traceId: "b".repeat(32),
      spanId: "a".repeat(16),
      name: "RAW-SENTINEL",
      attributes: [{ key: "openinference.span.kind", value: { stringValue: "TOOL" } }],
      status: { code: 2 },
    };
    const response = await fetch("http://127.0.0.1:" + (server.address() as { port: number }).port + "/v1/traces", {
      method: "POST",
      headers: { "content-type": "application/json", "x-amc-lease": token },
      body: JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [span] }] }] }),
    });
    expect(response.status).toBe(200);
    await response.text();
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
  const [span] = listProjectedSpans(workspace, scope).spans;
  expect(span).toBeDefined();
  const { revision } = editDataset(workspace, "support", "new", "create", () => {});
  const args = {
    dataset: "support",
    expectedHead: revision,
    prompt: "How many days does the reviewed policy allow?",
    source: { ...scope, leaseId: span!.leaseId, eventId: span!.eventId },
    reviewers: [a.userId, b.userId] as [string, string],
  };
  return { workspace, author, a, b, auditor, args };
}
describe("a received trace becomes a reviewed dataset revision", () => {
  it("joins signed source, independent blind answers, adjudication and one immutable published example", async () => {
    const { workspace, author, a, b, auditor, args } = await prepare();
    await expect(
      createTraceCase(workspace, author.tokenFile, { ...args, source: { ...args.source, projectId: "other" } })
    ).rejects.toThrow();
    const [first, second] = await Promise.all([1, 2].map(() => createTraceCase(workspace, author.tokenFile, args)));
    expect(first!.id).toBe(second!.id);
    expect([first!.created, second!.created].sort()).toEqual([false, true]);
    const { id, rubricSha256 } = first!;
    expect(traceCaseInbox(workspace, a.tokenFile).items.map((r) => r.id)).toEqual([id]);
    expect(traceCaseInbox(workspace, auditor.tokenFile).items).toEqual([]);
    await expect(publishTraceCase(workspace, author.tokenFile, id)).rejects.toThrow(/reference/);
    await changeTraceCase(workspace, a.tokenFile, id, 0, rubricSha256, {
      action: "label",
      label: { kind: "reference", value: "14 days" },
    });
    for (const user of [b, auditor, author])
      expect(JSON.stringify(showTraceCase(workspace, user.tokenFile, id))).not.toContain("14 days");
    await expect(
      changeTraceCase(workspace, b.tokenFile, id, 1, "0".repeat(64), { action: "label", label: { kind: "reject" } })
    ).rejects.toThrow(/rubric/);
    await changeTraceCase(workspace, b.tokenFile, id, 1, rubricSha256, {
      action: "label",
      label: { kind: "reference", value: "30 days" },
    });
    expect(showTraceCase(workspace, author.tokenFile, id).status).toBe("disputed");
    await expect(publishTraceCase(workspace, author.tokenFile, id)).rejects.toThrow(/reference/);
    await changeTraceCase(workspace, auditor.tokenFile, id, 2, rubricSha256, {
      action: "adjudicate",
      label: { kind: "reference", value: "14 days" },
      reason: "Checked the dated return policy.",
    });
    const [p, q] = await Promise.all([1, 2].map(() => publishTraceCase(workspace, author.tokenFile, id)));
    expect(p).toEqual(q);
    const cases = readDatasetRevision(workspace, args.dataset, p!.revision).dataset.cases;
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({
      expected: "14 days",
      evidence: { sourceTrust: "self-reported", source: { trafficClass: "synthetic_example" } },
    });
    expect(JSON.stringify(cases)).not.toContain("RAW-SENTINEL");
    expect(readDatasetRevision(workspace, args.dataset, args.expectedHead).dataset.cases).toHaveLength(0);
    editDataset(workspace, args.dataset, "existing", "append", (d) => {
      d.description = "An unrelated change.";
    });
    expect(await publishTraceCase(workspace, author.tokenFile, id)).toEqual(p);
    editDataset(workspace, args.dataset, "existing", "remove", (d) => {
      d.cases = [];
    });
    expect(await publishTraceCase(workspace, author.tokenFile, id)).toEqual(p);
    expect(readDatasetRevision(workspace, args.dataset).dataset.cases).toHaveLength(0);
    const file = join(workspace, ".amc", "reviews", "trace-cases", id, "00002.json");
    writeFileSync(file, readFileSync(file, "utf8").replace("30 days", "42 days"));
    await expect(publishTraceCase(workspace, author.tokenFile, id)).rejects.toThrow(/verification/);
  });
  it("honors recusal, restricted assignment and a changed target revision", async () => {
    const { workspace, author, a, b, auditor, args } = await prepare();
    const outsider = loginAs(workspace, "unassigned", ["APPROVER"]);
    const { id, rubricSha256 } = await createTraceCase(workspace, author.tokenFile, args);
    expect(() => showTraceCase(workspace, outsider.tokenFile, id)).toThrow(/unavailable/);
    await changeTraceCase(workspace, a.tokenFile, id, 0, rubricSha256, {
      action: "recuse",
      reason: "Previously wrote this reference.",
    });
    expect(traceCaseInbox(workspace, a.tokenFile).items).toEqual([]);
    await changeTraceCase(workspace, author.tokenFile, id, 1, rubricSha256, {
      action: "reassign",
      from: a.userId,
      to: auditor.userId,
      reason: "New assignment.",
    });
    await changeTraceCase(workspace, auditor.tokenFile, id, 2, rubricSha256, {
      action: "label",
      label: { kind: "reference", value: "14 days" },
    });
    await changeTraceCase(workspace, b.tokenFile, id, 3, rubricSha256, {
      action: "label",
      label: { kind: "reference", value: "14 days" },
    });
    editDataset(workspace, args.dataset, "existing", "append", (d) => {
      d.description = "A newer edit.";
    });
    await expect(publishTraceCase(workspace, author.tokenFile, id)).rejects.toThrow(/conflict/i);
    expect(readDatasetRevision(workspace, args.dataset).dataset.cases).toHaveLength(0);
  });
});
