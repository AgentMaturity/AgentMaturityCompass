import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { A4Project, a4, aspireAnswers, settled, type Reply, type Who } from "../../a4/a4Harness.js";
import { handleAllowedAisRoute } from "../../../src/api/allowedAisRouter.js";
import { ACTIVATE_ANSWERS, ADAPT_ANSWERS, ASSEMBLE_ANSWERS, Journey, team, type Team } from "../../a4/a4Journey.js";
import type { Answers } from "./standIn.js";

/**
 * Real agent plans at every point of their way, made through the real routes (tests/a4/a4Journey.ts) and written down as
 * one person sees them. A stand-in server then gives the same answers to a page. No AI company, no network.
 */
export interface World { id: string; me: NonNullable<Answers["me"]>; replies: Record<string, Reply> }
export type Worlds = Record<string, World>;
const ROLES: Record<string, string[]> = { alice: ["OWNER"], bob: ["OWNER"], audrey: ["AUDITOR"] };

/** AMC_WORLDS names a folder that keeps what was written down, so that a person who works on the pages waits once. */
export async function kept(name: string, make: () => Promise<Worlds>): Promise<Worlds> {
  const file = process.env.AMC_WORLDS ? join(process.env.AMC_WORLDS, `${name}.json`) : null;
  if (file && existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as Worlds;
  const worlds = await make();
  if (file) writeFileSync(file, JSON.stringify(worlds));
  return worlds;
}

async function look(journey: Journey, name: "alice" | "bob" | "audrey"): Promise<World> {
  const who: Who = journey.t[name], base = journey.p.path, replies: World["replies"] = {};
  const read = async (path: string, query = "") => (replies[path] = await a4(journey.t.workspace, who, "GET", path + query));
  const project = (await read(base)).body.data!.project ?? replies[base]!.body.data;
  const { revisionNo, stage } = project as { revisionNo: number; stage: string };
  await read("/api/v1/a4/options");
  for (const tail of ["/gates", "/revisions", "/transitions", "/trial/results", "/comments", "/members", "/releases", "/value", "/monitor"]) await read(base + tail);
  await read(`${base}/readiness`, `?stage=${stage}`);
  await read(`${base}/evidence`, `?revision=${revisionNo}`);
  if (revisionNo > 1) await read(`${base}/revisions/diff`, `?from=${revisionNo - 1}&to=${revisionNo}`);
  for (let at = 1; at <= revisionNo; at += 1) await read(`${base}/revisions/${at}/resolved`);
  const { headSeq } = project as { headSeq: number };
  await read(`${base}/events`, `?cursor=${headSeq + 1}`);
  for (const { releaseId } of (replies[`${base}/releases`]?.body.data?.releases ?? []) as { releaseId: string }[]) await read(`${base}/releases/${releaseId}`);
  return { id: journey.p.projectId, me: { userId: who.userId, username: name, roles: ROLES[name]! }, replies };
}
/** The project and the session each report presence independently of changes to the plan. */
export function planPost(path: string, method: string): boolean {
  return method === "POST" && path !== "/auth/here" && !path.endsWith("/presence");
}

/** Answers of one world, for a stand-in. `more` answers first. Nothing is written. */
export const inWorld = ({ replies }: World, more: NonNullable<Answers["instead"]> = () => false): NonNullable<Answers["instead"]> => (path, method) =>
  more(path, method) || (path.startsWith("/approvals/requests/") ? { status: 200, body: { ok: true, data: null } } : method === "POST" && path.endsWith("/presence") ? { status: 200, body: { ok: true, data: { presence: [] } } } : method === "GET" && replies[path] ? { status: replies[path]!.status, body: replies[path]!.body } : false);

const start = async (t: Team, name: string): Promise<Journey> => {
  const p = await A4Project.create(t.workspace, t.alice, name);
  for (const member of [t.bob, t.owner]) await p.addMember(t.alice, member, ["approver", "reviewer"]);
  await p.addMember(t.alice, t.audrey, ["approver", "reviewer"]);
  return new Journey(t, p);
};
const BRIEF = { agent: "Visit Helper", problem: "Find visits that have no time yet.", goals: ["Find visits that have no time yet."], audience: ["My team"], constraints: ["It may read only: Visit lists/"],
  forbiddenActions: ["Change a record", "Send anything"], successMetrics: ["Every line names its file"], riskTier: "high", governance: "regulated", stations: ["health"], markets: [] };

/** A job from its answers to a yes, and to a no. */
export async function planWorlds(): Promise<Worlds> {
  const t = team(), job = await start(t, "Visit Helper"), worlds: Worlds = {};
  await job.p.ok(t.alice, "/stages/aspire/answers", { answers: aspireAnswers({ ...BRIEF, audience: [] }) });
  worlds.missing = await look(job, "alice");
  await job.p.ok(t.alice, "/stages/aspire/answers", { answers: aspireAnswers(BRIEF) });
  await job.p.ok(t.alice, "/stages/aspire/understand");
  worlds.checks = await look(job, "alice");
  worlds.checksOfAnAuditor = await look(job, "audrey");
  await job.p.proposeAspire(aspireAnswers({ ...BRIEF, markets: ["US"] }));
  worlds.acknowledge = await look(job, "alice");
  await job.acknowledge("aspire", "sod.self_provisioned");
  worlds.written = await look(job, "alice");
  const gate = await job.p.openGate(t.alice);
  worlds.asked = await look(job, "alice");
  worlds.vote = await look(job, "bob");
  worlds.mayNot = await look(job, "audrey");
  await job.p.decide(t.bob, gate, "deny", { reason: "It must not read the lists of other houses. <img src=x onerror=alert(1)>" });
  worlds.denied = await look(job, "alice");
  // Two people of this workspace may decide, and nobody has put them on this plan.
  const alone = new Journey(t, await A4Project.create(t.workspace, t.alice, "Order Helper"));
  await alone.p.ok(t.alice, "/stages/aspire/answers", { answers: aspireAnswers(BRIEF) });
  await alone.p.ok(t.alice, "/stages/aspire/understand");
  await alone.p.proposeAspire(aspireAnswers({ ...BRIEF, markets: ["US"] }));
  worlds.nobody = await look(alone, "alice");
  return worlds;
}
/** A finished agent on its way to live work. */
export async function releaseWorlds(): Promise<Worlds> {
  const t = team(), way = await start(t, "Visit Helper"), worlds: Worlds = {};
  await way.throughAspire();
  worlds.setup = await look(way, "alice");
  await way.propose("assemble", { capabilities: ["draft refund replies"], autonomy: "advise", providers: "stub", path: "other" });
  await way.complete("assemble", await way.approve("assemble", "direction"));
  await way.build("assemble");
  const signed = await way.approve("assemble", "completion"), asked = async (): Promise<Record<string, unknown>> => (await way.transitions()).filter((link) => link.kind === "EFFECT_GATE_OPENED").at(-1)!.body;
  worlds.setupAsk = await look(way, "alice");
  await way.openEffect("assemble", "completion", signed, []);
  worlds.setupWait = await look(way, "alice");
  worlds.setupVote = await look(way, "bob");
  for (const who of [t.bob, t.owner]) await way.engineDecide(who, await asked());
  worlds.finishSetup = await look(way, "alice");
  await way.complete("assemble", signed);
  worlds.rules = await look(way, "alice");
  await way.stage("adapt", { audiences: ["support staff"], languages: ["en"] });
  worlds.ready = await look(way, "alice");
  await way.recordDeployChecks();
  await way.propose("activate", ACTIVATE_ANSWERS);
  const gate = await way.approve("activate", "direction");
  worlds.yesOnce = await look(way, "alice");
  await way.openEffect("activate", "direction", gate, []);
  worlds.askedTwice = await look(way, "alice");
  worlds.voteTwice = await look(way, "bob");
  const opened = await asked();
  for (const who of [t.bob, t.owner]) await way.engineDecide(who, opened);
  worlds.yesTwice = await look(way, "alice");
  const made = (await way.p.ok(t.alice, "/releases", { gateId: gate.gateId })).body.data! as { release: { releaseId: string; packageDigest: string }; staging: { leaseId: string } };
  await settled();
  await way.p.sync();
  worlds.packed = await look(way, "alice");
  const { releaseId, packageDigest } = made.release;
  await way.deploy(releaseId, { packageDigest, leaseIds: [made.staging.leaseId] });
  await way.verify(releaseId);
  worlds.testPlace = await look(way, "alice");
  await way.reviewActivate();
  const sign = await way.approve("activate", "completion");
  worlds.signedOff = await look(way, "alice");
  const live = (await way.complete("activate", sign)).body.data! as { production: { leaseId: string } };
  worlds.liveKey = await look(way, "alice");
  await way.deploy(releaseId, { packageDigest, leaseIds: [live.production.leaseId] }, { environment: "production" });
  worlds.live = await look(way, "alice");
  return worlds;
}

/** The same project while each part asks, before and after the rules depend on an unanswered fact. */
export async function partWorlds(): Promise<Worlds> {
  const t = team(), way = await start(t, "Reply Helper"), worlds: Worlds = {};
  await way.throughAspire();
  await way.p.ok(t.alice, "/stages/assemble/understand");
  worlds.setup = await look(way, "alice");
  await way.stage("assemble", { capabilities: ["draft refund replies"], autonomy: "advise", providers: "stub", path: "other" });
  await way.p.ok(t.alice, "/stages/adapt/understand");
  worlds.rules = await look(way, "alice");
  const answers = { audiences: ["support staff"], languages: ["en"] };
  await way.propose("adapt", answers, {}, []);
  worlds.unresolved = await look(way, "alice");
  worlds.reader = await look(way, "audrey");
  await way.acknowledge("adapt", "plan_unresolved");
  await way.complete("adapt", await way.approve("adapt", "direction"));
  await way.build("adapt");
  await way.complete("adapt", await way.approve("adapt", "completion"));
  worlds.live = await look(way, "alice");
  return worlds;
}

export async function signedRules(strict: boolean): Promise<Journey> {
  const j = await Journey.start();
  await j.p.proposeAspire(aspireAnswers({ markets: ["US"], stations: ["wealth", "technology"],
    ...(strict ? { riskTier: "high", governance: "regulated" } : {}) }));
  if (strict) await j.acknowledge("aspire", "sod.self_provisioned");
  await j.complete("aspire", await j.approve("aspire", "direction"));
  await j.build("aspire");
  await j.complete("aspire", await j.approve("aspire", "completion"));
  await j.stage("assemble", { ...ASSEMBLE_ANSWERS, providers: "anthropic:example" });
  await j.propose("adapt", { ...ADAPT_ANSWERS, primaryStation: "wealth", domains: ["technology.platforms-data"],
    jurisdictions: ["US"], roles: ["deployer"], entityTypes: ["non_bank_financial_institution"],
    dataClasses: ["customer_financial"], useCases: ["reconciliation"] }, {}, []);
  await j.complete("adapt", await j.approve("adapt", "direction"));
  await j.build("adapt", []);
  await j.approve("adapt", "completion");
  return j;
}

export async function switchWorlds(): Promise<Worlds> {
  const worlds: Worlds = {};
  for (const strict of [true, false]) {
    const j = await signedRules(strict), { alice, bob, owner, workspace } = j.t;
    const signed = await look(j, "alice");
    const policy = "/api/v1/policy/allowed-ais";
    signed.replies[policy] = await a4(workspace, alice, "GET", policy + "?project=" + signed.id, undefined, { local: true,
      router: (p, m, req, res, ctx) => handleAllowedAisRoute(p, m, req, res, { ...ctx, roles: new Set(["OWNER"]) }) });
    worlds[strict ? "strict" : "optional"] = signed;
    if (!strict) continue;
    const path = "/stages/adapt/storage";
    const input = { jurisdiction: "US", ais: [{ provider: "anthropic", jurisdiction: "US" }], allowOfflineProbe: true };
    const review = await j.p.ok(alice, path, { ...input, action: "inspect" });
    const saved = await j.p.ok(alice, path, { ...input, action: "prepare", reviewDigest: review.body.data!.reviewDigest, confirmLocalStorage: true });
    const gate = (await j.p.get(alice)).body.data!.gates as { completion: Parameters<Journey["complete"]>[1] };
    await j.p.ok(alice, "/stages/adapt/effects/a4.adapt.activate_plan/open",
      { gateId: gate.completion.gateId, expectedRegistrySha256: saved.body.data!.registrySha256 });
    worlds.approver = await look(j, "bob");
    const opened = (await j.transitions()).filter(link => link.kind === "EFFECT_GATE_OPENED").at(-1)!.body;
    for (const who of [bob, owner]) await j.engineDecide(who, opened);
    worlds.agreed = await look(j, "alice");
    await j.complete("adapt", gate.completion);
    worlds.switched = await look(j, "alice");
  }
  return worlds;
}
