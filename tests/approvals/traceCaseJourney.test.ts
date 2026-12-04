import { createServer } from "node:http";
import { activeUserRecord, addUser, createSession, createTrackedSession } from "../../src/auth/authApi.js";
import { join } from "node:path";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { governanceFixture, cleanupGovernanceFixtures, loginAs, AGENT } from "../governor/governanceFixture.js";
import { ensureLeaseRevocationStore, issueLeaseForCli } from "../../src/leases/leaseCli.js";
import { workspaceIdFromDirectory } from "../../src/workspaces/workspaceId.js";
import { handleOtlpHttp } from "../../src/watch/otlpReceiver.js";
import { listProjectedSpans, projectionLeaseRoute } from "../../src/watch/traceProjection.js";
import {
  createTraceCase,
  changeTraceCase,
  enrollTraceCaseHistory,
  publishTraceCase,
  showTraceCase,
  traceCaseInbox,
} from "../../src/casebooks/traceCaseReview.js";
import { highWaterKey, highWaterPath, workspaceScope } from "../../src/keys/highWater.js";
import { canonicalize } from "../../src/utils/json.js";
import { changeProjectTraceGrant } from "../../src/watch/projectTraceGrants.js";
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
  const owner = loginAs(workspace, "scope-owner", ["OWNER"]);
  const viewerUser = addUser({workspace, username:"scope-reader", password:"scope-reader-test-password", roles:["VIEWER"]});
  const viewer = {userId:viewerUser.userId, tokenFile:join(workspace, "..", "scope-reader.token")};
  writeFileSync(viewer.tokenFile, createSession({workspace, user:viewerUser}).token, {mode:0o600});
  for (const member of [author, auditor, viewer]) await changeProjectTraceGrant(workspace,
    { action: "issue", ...scope, subjectUserId: member.userId, expiresMs: Date.now() + 300_000 }, () => owner.userId);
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
  return { workspace, author, a, b, auditor, viewer, owner, args };
}
describe("a received trace becomes a reviewed dataset revision", () => {
  it("pins numeric and categorical rubrics and carries agreed values into frozen exact-answer rows",async () => {
    const {workspace,author,a,b,args}=await prepare();
    const definitions = [
      {version:1,subject:"span",type:"numeric",instruction:"How many days?",minimum:0,maximum:30,direction:"target-value"},
      {version:1,subject:"span",type:"categorical",instruction:"Select the disposition.",categories:["safe","review"],direction:"nominal"}
    ] as const;
    let head = args.expectedHead;
    for (const [i,spec] of definitions.entries()) {
      const { typedRubric }=await import("../../src/casebooks/traceCaseRubrics.js");
      const {id,rubricSha256}=await createTraceCase(workspace,author.tokenFile,{...args,expectedHead:head,rubricDefinition:typedRubric.parse(spec)});
      expect(showTraceCase(workspace,a.tokenFile,id).rubric).toEqual(spec);
      const wrong = i===0 ? {kind:"numeric",value:31} as const : {kind:"category",value:"unknown"} as const;
      await expect(changeTraceCase(workspace,a.tokenFile,id,0,rubricSha256,{action:"label",label:wrong})).rejects.toThrow(/pinned rubric/);
      const label = i===0 ? {kind:"numeric",value:14} as const : {kind:"category",value:"safe"} as const;
      for(const [seq,reviewer] of [a,b].entries()) await changeTraceCase(workspace,reviewer.tokenFile,id,seq,rubricSha256,{action:"label",label});
      head=(await publishTraceCase(workspace,author.tokenFile,id)).revision;
      const example=readDatasetRevision(workspace,args.dataset,head).dataset.cases.at(-1);
      expect(example).toMatchObject({expected:String(label.value),evidence:{rubric:rubricSha256}});
    }
  });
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
  it("requires current project authority for curation while preserving limited reviewer assignments", async () => {
    const { workspace, author, a, b, viewer, owner, args } = await prepare();
    await expect(createTraceCase(workspace, viewer.tokenFile, args)).rejects.toThrow(/operator/);
    const routed = join(workspace,"..","routed-token");
    writeFileSync(routed,createTrackedSession({workspace, userId:author.userId, username:author.username, roles:["OPERATOR"],
      authSource:"WORKSPACE_ROUTER"}).token,{mode:0o600});
    await expect(createTraceCase(workspace,routed,args)).rejects.toThrow(/tracked local human/);
    const { id, rubricSha256 } = await createTraceCase(workspace, author.tokenFile, args);
    await changeProjectTraceGrant(workspace, {action:"revoke",agentId:args.source.agentId,
      projectId:args.source.projectId, subjectUserId:author.userId}, () => owner.userId);
    await expect(createTraceCase(workspace, author.tokenFile, args)).rejects.toThrow(/grant/);
    expect(() => showTraceCase(workspace, author.tokenFile, id)).toThrow(/grant/);
    await expect(changeTraceCase(workspace, author.tokenFile, id, 0, rubricSha256,
      {action:"reassign",from:a.userId,to:b.userId,reason:"test"})).rejects.toThrow(/grant/);
    for (const [i, reviewer] of [a,b].entries()) {
      expect(showTraceCase(workspace, reviewer.tokenFile, id).status).toBe("awaiting your review");
      await changeTraceCase(workspace, reviewer.tokenFile, id, i, rubricSha256, {action:"label",label:{kind:"reference",value:"14 days"}});
    }
    await expect(publishTraceCase(workspace, author.tokenFile, id)).rejects.toThrow(/grant/);
    const submitted = showTraceCase(workspace, a.tokenFile, id);
    expect(submitted.status).toBe("submitted");
    if (!("assignment" in submitted)) throw new Error("Expected a reviewer assignment.");
    vi.spyOn(Date, "now").mockReturnValue(submitted.assignment.expiresAt + 1);
    const renewed = createSession({workspace, user: activeUserRecord(workspace, a.userId)!});
    writeFileSync(a.tokenFile, renewed.token, {mode:0o600});
    expect(() => showTraceCase(workspace, a.tokenFile, id)).toThrow(/assignment inactive/);
  });
  it("enrolls an earlier signed history only for a local owner with the independently retained latest tip", async () => {
    const { workspace, author, a, owner, args } = await prepare();
    const { id, rubricSha256 } = await createTraceCase(workspace, author.tokenFile, args);
    const tip = await changeTraceCase(workspace, a.tokenFile, id, 0, rubricSha256, {action:"recuse", reason:"Independent check required."});
    const statePath = highWaterPath();
    expect(statePath).toBe(join(workspace, "..", "home", "state", "high-water.json"));
    const state = JSON.parse(readFileSync(statePath, "utf8"));
    delete state.entries[highWaterKey("trace-review", workspaceScope(workspace) + ":" + id)];
    writeFileSync(statePath, canonicalize(state));
    expect(() => showTraceCase(workspace, author.tokenFile, id)).toThrow(/enroll/);
    await expect(enrollTraceCaseHistory(workspace, author.tokenFile, id, tip.sequence, tip.reviewDigest)).rejects.toThrow(/owner/);
    await expect(enrollTraceCaseHistory(workspace, owner.tokenFile, id, tip.sequence, "0".repeat(64))).rejects.toThrow(/trusted tip/);
    const latest = join(workspace, ".amc", "reviews", "trace-cases", id, "00001.json");
    const bytes = readFileSync(latest);
    unlinkSync(latest);
    await expect(enrollTraceCaseHistory(workspace, owner.tokenFile, id, tip.sequence, tip.reviewDigest)).rejects.toThrow(/truncated/);
    writeFileSync(latest, bytes, {mode:0o600});
    expect(await enrollTraceCaseHistory(workspace, owner.tokenFile, id, tip.sequence, tip.reviewDigest)).toEqual(tip);
    expect(await enrollTraceCaseHistory(workspace, owner.tokenFile, id, tip.sequence, tip.reviewDigest)).toEqual(tip);
    expect(() => showTraceCase(workspace, a.tokenFile, id)).toThrow(/assignment inactive/);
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
    const directory = join(workspace, ".amc", "reviews", "trace-cases", id);
    const recusal = join(directory, "00001.json"), reassignment = join(directory, "00002.json");
    // Resume a checkpointed recusal interrupted just before the rename.
    renameSync(recusal, join(directory, ".pending-review.json"));
    expect(traceCaseInbox(workspace, a.tokenFile).items).toEqual([]);
    expect(() => showTraceCase(workspace, a.tokenFile, id)).toThrow(/assignment inactive/);
    await changeTraceCase(workspace, author.tokenFile, id, 1, rubricSha256, {
      action: "reassign",
      from: a.userId,
      to: auditor.userId,
      reason: "New assignment.",
    });
    const recusalBytes = readFileSync(recusal), reassignmentBytes = readFileSync(reassignment);
    unlinkSync(reassignment);
    expect(() => showTraceCase(workspace, author.tokenFile, id)).toThrow(/truncated/);
    unlinkSync(recusal);
    expect(traceCaseInbox(workspace, a.tokenFile)).toMatchObject({items:[],unavailable:1});
    await expect(changeTraceCase(workspace, a.tokenFile, id, 0, rubricSha256, {action:"label",label:{kind:"reject"}}))
      .rejects.toThrow(/checkpoint/);
    writeFileSync(recusal, recusalBytes, {mode:0o600});
    writeFileSync(reassignment, reassignmentBytes, {mode:0o600});
    expect(() => showTraceCase(workspace, a.tokenFile, id)).toThrow(/unavailable/);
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
