import { afterEach, expect, test, vi } from "vitest";
import { openA4Store } from "../../src/a4/a4Store.js";
import { waitingList } from "../../src/approvals/waitingList.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { a4, A4Project, a4Workspace, routerSession } from "./a4Harness.js";
import { Journey } from "./a4Journey.js";

const build = vi.hoisted(() => ({ open: false }));
vi.mock("../../src/a4/assembleBuild.js", async importOriginal => {
  const real = await importOriginal<typeof import("../../src/a4/assembleBuild.js")>();
  return { ...real, reviewRefusals: (...args: Parameters<typeof real.reviewRefusals>) => build.open ? ["BUILD_SESSION_OPEN"] : real.reviewRefusals(...args) };
});
afterEach(() => { build.open = false; cleanupGovernanceFixtures(); });

test("a project writer, an independent owner and a hosted namesake see their own gate permissions", async () => {
  const { workspace, owner, alice } = a4Workspace();
  const project = await A4Project.create(workspace, owner);
  await project.proposeAspire();
  const gate = await project.openGate(owner);
  const read = (user: { userId: string }) => waitingList(workspace, { workspace, principalId: "session:LOCAL_USER:" + user.userId });
  expect(read(owner).items).toMatchObject([{ id: gate.gateId, you: "only_no" }]);
  expect(read(alice).items).toMatchObject([{ id: gate.gateId, you: "decide" }]);
  const admin = waitingList(workspace, { workspace, principalId: "bootstrap-admin" });
  expect(admin.items).toMatchObject([{ id: gate.gateId, askedBy: { username: null }, you: "no_role", canDecide: expect.any(Number) }]);
  routerSession(workspace, "outsider", "alice", ["APPROVER"]);
  const outside = waitingList(workspace, { workspace, principalId: "session:WORKSPACE_ROUTER:outsider" });
  expect(outside.person).toMatchObject({ username: "alice", roles: ["APPROVER"] });
  expect(outside.items).toEqual([]);
  expect((await project.decide(alice, gate)).status).toBe(201);
  expect(read(alice).items).toEqual([]);
});

test("the inbox keeps both projects and evaluates each for the caller", async () => {
  const { workspace, owner, alice } = a4Workspace();
  const first = await A4Project.create(workspace, owner);
  await first.proposeAspire();
  await first.openGate(owner);
  const second = await A4Project.create(workspace, alice, "Another project");
  const response = await a4(workspace, alice, "GET", "/api/v1/a4/inbox");
  expect(response.body.data?.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ projectId: first.projectId, agentId: expect.any(String), hold: false, gates: expect.any(Object),
      allowed: expect.objectContaining({ decide: expect.objectContaining({ allowed: true }) }) }),
    expect.objectContaining({ projectId: second.projectId, allowed: expect.objectContaining({ decide: expect.objectContaining({ allowed: false }) }) })
  ]));
});

test("the inbox holds a review while a build session is open, as the project page does", async () => {
  const j = await Journey.start();
  await j.throughAspire();
  build.open = true;
  const page = (await j.p.get(j.t.alice, "/readiness?stage=assemble")).body.data!;
  const { items } = (await a4(j.t.workspace, j.t.alice, "GET", "/api/v1/a4/inbox")).body.data as { items: { allowed: Record<string, unknown> }[] };
  expect(items[0]!.allowed.review).toMatchObject({ allowed: false, reasonCodes: expect.arrayContaining(["BUILD_SESSION_OPEN"]) });
  expect(items[0]!.allowed).toEqual((page as { allowed: unknown }).allowed);
}, 60_000);

test("a damaged project hides neither a good gate nor the fact that the list is incomplete", async () => {
  const { workspace, owner } = a4Workspace();
  const good = await A4Project.create(workspace, owner);
  await good.proposeAspire();
  const gate = await good.openGate(owner);
  const damaged = await A4Project.create(workspace, owner, "Other project");
  const store = openA4Store(workspace);
  try {
    const db = store.ledger.db;
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'a4_projects'").all() as { name: string }[]) {
      db.exec('DROP TRIGGER "' + name + '"');
    }
    expect(db.prepare("UPDATE a4_projects SET head_digest = 'damaged' WHERE project_id = ?").run(damaged.projectId).changes).toBe(1);
  } finally { store.close(); }
  const read = (key: string) => waitingList(workspace, { workspace, principalId: "session:" + key });
  const result = read("LOCAL_USER:" + owner.userId);
  expect(result.sources.projects).toBe("partly");
  expect(result.items).toMatchObject([{ id: gate.gateId }]);
  expect(result.problems).toContainEqual(expect.objectContaining({ projectId: damaged.projectId }));
  routerSession(workspace, "outsider", "outsider", ["APPROVER"]);
  const outside = read("WORKSPACE_ROUTER:outsider");
  expect(outside.sources.projects).toBe("partly");
  expect(JSON.stringify(outside)).not.toContain(damaged.projectId);
});
