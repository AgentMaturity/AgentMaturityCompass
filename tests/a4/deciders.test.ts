import { afterEach, expect, test, vi } from "vitest";
import { addUser, setUserRoles } from "../../src/auth/authApi.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { A4Project, a4Workspace, refusal, requestId, routerSession, type Who } from "./a4Harness.js";
import { ASSEMBLE_ANSWERS, Journey } from "./a4Journey.js";

afterEach(() => { vi.unstubAllEnvs(); cleanupGovernanceFixtures(); });

test("only the asker, eligible voters, auditors and owners see sign-in names", async () => {
  const { workspace, alice, bob } = a4Workspace();
  const p = await A4Project.create(workspace, alice);
  const user = (username: string, role: "APPROVER" | "OPERATOR" | "VIEWER" | "AUDITOR") =>
    addUser({ workspace, username, roles: [role], password: requestId() });
  const asker = user("asker", "OPERATOR"), builder = user("builder", "OPERATOR");
  const reviewer = user("ren", "APPROVER"), viewer = user("reader", "VIEWER");
  const auditor = user("auditor", "AUDITOR"), outside = user("outside", "APPROVER");
  await p.addMember(alice, asker, ["builder"]);
  await p.addMember(alice, builder, ["builder"]);
  await p.addMember(alice, reviewer);
  await p.addMember(alice, viewer, ["viewer"]);
  const read = async (who: Who) => (await p.get(who, "/readiness")).body.data?.deciders;
  expect(await read(alice)).toBeNull();
  await p.proposeAspire();
  const before = { gate: "direction", gateId: null, count: 3, people: ["a4-owner", "bob", "ren"] };
  for (const who of [alice, bob, reviewer, auditor]) expect(await read(who)).toEqual(before);
  for (const who of [asker, builder, viewer, "admin"] as const) expect(await read(who)).toEqual({ ...before,
    people: null, count: who === "admin" ? null : before.count });
  expect(refusal(await p.get(outside, "/readiness"))).toEqual([403, "A4_NOT_A_MEMBER"]);
  const { gateId } = await p.openGate(asker);
  for (const who of [alice, reviewer, auditor, asker]) expect(await read(who)).toEqual({ ...before, gateId });
  for (const who of [builder, viewer]) expect(await read(who)).toEqual({ ...before, gateId, people: null });
  setUserRoles({ workspace, username: "ren", roles: ["VIEWER"] });
  expect(await read(reviewer)).toEqual({ ...before, gateId, people: null, count: 2 });
  routerSession(workspace, "external", "outside", ["OWNER"]);
  expect(await read(asker)).toEqual({ ...before, gateId, count: null, people: null });
}, 60_000);

test("Setup counts the people who can sign off before the owner asks for review", async () => {
  const j = await Journey.start();
  const { alice, bob, workspace } = j.t;
  await j.throughAspire();
  await j.propose("assemble", ASSEMBLE_ANSWERS);
  await j.complete("assemble", await j.approve("assemble", "direction"));
  await j.p.ok(alice, "/stages/assemble/build");
  const read = async () => (await j.p.get(alice, "/readiness")).body.data!;
  expect(await read()).toMatchObject({ nextGate: { gate: "completion", required: 2, eligible: 2 },
    deciders: null, allowed: { requestGate: { allowed: false } } });
  setUserRoles({ workspace, username: "bob", roles: ["VIEWER"] });
  expect((await read()).nextGate).toMatchObject({ required: 2, eligible: 1 });
  expect((await j.p.get(bob, "/readiness")).body.data?.nextGate).toBeNull();
}, 90_000);

test("a builder and a previous voter cannot be the next yes", async () => {
  const j = await Journey.start();
  const { alice, bob, workspace } = j.t;
  await j.throughAspire();
  await j.propose("assemble", ASSEMBLE_ANSWERS);
  await j.complete("assemble", await j.approve("assemble", "direction"));
  await j.build("assemble");
  const read = async () => (await j.p.get(alice, "/readiness")).body.data!.deciders;
  expect(await read()).toMatchObject({ count: 2, people: ["a4-owner", "bob"] });
  const gate = await j.p.openGate(alice, "assemble", "completion");
  expect((await j.p.decide(bob, gate)).status).toBe(201);
  expect(refusal(await j.p.decide(bob, gate))).toEqual([409, "A4_DUPLICATE_DECISION"]);
  setUserRoles({ workspace, username: "bob", roles: ["VIEWER"] });
  expect(await read()).toEqual({ gate: "completion", gateId: gate.gateId, count: 1, people: ["a4-owner"] });
  expect((await j.p.decide(j.t.owner, gate)).status).toBe(201);
  expect(await read()).toBeNull();
}, 90_000);
