/**
 * HP-37 part B: landing an evolved persona through version approval, end to end on the stub route, and one test per
 * refusal. The evaluation workspace runs one IMPROVED loop and one TEST_SPENT loop (beforeAll) and exports both; each
 * test builds a fresh deployment workspace (signed block update policy, owner and two reviewer accounts).
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Command } from "commander";
import YAML from "yaml";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { registerApprovalCliCommands } from "../../src/approvals/approvalCliCommands.js";
import { getApprovalInboxItem } from "../../src/approvals/approvalInbox.js";
import { budgetsPath, defaultBudgets, signBudgetsConfig } from "../../src/budgets/budgets.js";
import { budgetMeta, readBudgetEvents } from "../../src/budgets/nativeBudgetUsage.js";
import { registerAgentCommands } from "../../src/cli-agent-commands.js";
import { registerEvolveCommands } from "../../src/cli-evolve-commands.js";
import { registerUpdatePolicyCommands } from "../../src/cli-update-policy-commands.js";
import { getSigningKey, signHexDigest } from "../../src/crypto/keys.js";
import { exportBundle, type EvolveBundle } from "../../src/evolve/evolveBundle.js";
import { runEvolve } from "../../src/evolve/evolveLoop.js";
import { receiptPath, type EvolveReceipt } from "../../src/evolve/evolveReceipt.js";
import { proposals, recordProposal } from "../../src/evolve/evolveTrust.js";
import { installNativeUpdatePolicy } from "../../src/lifecycle/nativeUpdatePolicy.js";
import { readNativeUpdateReview } from "../../src/lifecycle/updatePolicyEvidence.js";
import { presetCompositionDigest, savePresets } from "../../src/presets/agentPresets.js";
import { readNativeSessionEvents } from "../../src/session/readNativeSessionEvents.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { canonicalize } from "../../src/utils/json.js";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";
import { cleanupGovernanceFixtures, governanceFixture, loginAs } from "../governor/governanceFixture.js";
import { trustFolderForTest } from "../helpers/trustFolder.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 600_000 });
const DIR = resolve("examples/eval-suites/evolve-stub");
const BASE = { id: "prod", description: "Production persona", providerId: "stub", model: "amc-stub-1", persona: readFileSync(join(DIR, "baseline-persona.txt"), "utf8").trim() };
const BLOCK = Buffer.from(YAML.stringify({ schema: "amc.a4-update-policy/v2", channel: "stable", versionPin: null, approvalRequired: true, windows: null, autoRollbackOn: [], enforcement: "block" }));
const cwd = process.cwd();
let evalWs: string, evalWs2: string, shared: string, bundlePath: string, secondPath: string, spentPath: string, candidatePath: string, evalKey: string;
let out: string[], err: string[];

/** An evaluation workspace with a roomy signed budget (a stub loop sends more than 60 requests a minute) and the production preset. */
function evaluationWorkspace(): string {
  const ws = stubWorkspace("amc-evolve-eval-");
  const config = defaultBudgets("default"), roomy = { ...config.budgets.perAgent.default!, perMinute: { ...config.budgets.perAgent.default!.perMinute, maxLlmRequests: 100_000 } };
  writeFileSync(budgetsPath(ws), YAML.stringify({ ...config, budgets: { ...config.budgets, perAgent: Object.fromEntries(["default", "evolve-eval", "evolve-editor"].map((agent) => [agent, roomy])) } }));
  signBudgetsConfig(ws);
  savePresets(ws, [BASE]);
  return ws;
}

beforeAll(async () => {
  evalWs = evaluationWorkspace();
  evalWs2 = evaluationWorkspace();
  const options = { workspace: evalWs, suitePath: join(DIR, "suite.yaml"), safetySuitePath: join(DIR, "safety.yaml"), baselinePersona: BASE.persona,
    basePreset: { id: BASE.id, digest: presetCompositionDigest(BASE) }, provider: { providerId: "stub" }, generations: 1, population: 2 };
  const improved = await runEvolve({ ...options, loopId: "land" });
  expect(improved.verdict).toBe("IMPROVED");
  expect((await runEvolve({ ...options, loopId: "spent" })).verdict).toBe("TEST_SPENT");
  // The same test cases measured again in a fresh evaluation workspace, under another loop id and key.
  expect((await runEvolve({ ...options, workspace: evalWs2, loopId: "again" })).verdict).toBe("IMPROVED");
  shared = realpathSync(mkdtempSync(join(tmpdir(), "amc-evolve-landing-")));
  bundlePath = exportBundle(evalWs, "land", join(shared, "land.json")).path;
  secondPath = exportBundle(evalWs2, "again", join(shared, "again.json")).path;
  spentPath = exportBundle(evalWs, "spent", join(shared, "spent.json")).path;
  candidatePath = `${bundlePath}.persona.txt`;
  expect(readFileSync(candidatePath, "utf8")).toBe(improved.receipt.candidate!.persona);
  evalKey = getSigningKey(evalWs, "config-signature");
});
afterAll(() => { removeWorkspace(evalWs); removeWorkspace(evalWs2); rmSync(shared, { recursive: true, force: true }); });
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; cleanupGovernanceFixtures(); });

async function amc(...args: string[]): Promise<{ failed: boolean; out: string; err: string }> {
  out = []; err = [];
  const log = vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { out.push(a.join(" ")); });
  const error = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { err.push(a.join(" ")); });
  const fail = vi.fn();
  const program = new Command().exitOverride().configureOutput({ writeErr: () => {} });
  registerEvolveCommands(program);
  registerApprovalCliCommands(program);
  registerUpdatePolicyCommands(program.command("lifecycle"), () => undefined);
  registerAgentCommands(program, { log: (line) => out.push(line), error: (line) => err.push(line), fail });
  let thrown = false;
  try { await program.parseAsync(args, { from: "user" }); }
  catch (error) { thrown = true; err.push(error instanceof Error ? error.message : String(error)); }
  finally { log.mockRestore(); error.mockRestore(); }
  const failed = thrown || process.exitCode === 1 || fail.mock.calls.length > 0;
  process.exitCode = undefined;
  return { failed, out: out.join("\n"), err: err.join("\n") };
}

type Deployment = Awaited<ReturnType<typeof deployment>>;
async function deployment(opts: { pinKey?: boolean; approveSuite?: boolean; block?: boolean; preset?: typeof BASE } = {}) {
  for (const key of AGENT_ENV_MARKERS) vi.stubEnv(key, undefined);
  const fixture = governanceFixture();
  const ws = fixture.workspace;
  const owner = loginAs(ws, "dep-owner", ["OWNER"]);
  const reviewers = [loginAs(ws, "rev-owner", ["OWNER"]), loginAs(ws, "rev-auditor", ["AUDITOR"])];
  savePresets(ws, [opts.preset ?? BASE]);
  trustFolderForTest(ws);
  if (opts.block !== false) await installNativeUpdatePolicy({ workspace: ws, sessionTokenFile: owner.tokenFile, bytes: BLOCK });
  process.chdir(ws);
  if (opts.pinKey !== false) expect((await amc("evolve", "trust", "add", "--evaluator-key", `${bundlePath}.evaluator-key.pem`, "--session-token-file", owner.tokenFile)).failed).toBe(false);
  if (opts.approveSuite !== false) expect((await amc("evolve", "trust", "add", "--safety-suite", join(DIR, "safety.yaml"), "--session-token-file", owner.tokenFile)).failed).toBe(false);
  return { ws, owner, reviewers };
}

const propose = (d: Deployment, bundle = bundlePath, persona = candidatePath, ...extra: string[]) =>
  amc("evolve", "propose", "--receipt", bundle, "--persona", persona, "--agent", "default", "--session-token-file", d.owner.tokenFile, ...extra);
const start = (d: Deployment, preset: string, ...extra: string[]) => amc("agent-loop", "run", "hello", "--preset", preset, "--credentials-home", join(d.ws, "..", "credentials"), "--json", ...extra);
const observed = (d: Deployment) => readNativeUpdateReview(d.ws, "default")!;

/** The owner requests approval of the last observed version; returns the request and its harness diff. */
async function request(d: Deployment): Promise<{ id: string; digest: string; harnessDiff: string[] | null }> {
  const raised = await amc("lifecycle", "update-status", "--agent", "default", "--request", observed(d).sessionId, "--session-token-file", d.owner.tokenFile, "--json");
  expect(raised.failed, raised.err).toBe(false);
  const parsed = JSON.parse(raised.out) as { approval: { approvalRequestId: string; requestBindingDigest: string } };
  const id = parsed.approval.approvalRequestId;
  // What `amc approvals show` prints: the signed request, whose review the request digest covers.
  const intent = getApprovalInboxItem({ workspace: d.ws, agentId: "default", approvalRequestId: id }).request.authorizationIntent as { review: { harnessDiff?: string[] } };
  return { id, digest: parsed.approval.requestBindingDigest, harnessDiff: intent.review.harnessDiff ?? null };
}

async function approve(d: Deployment, id: string, digest: string): Promise<void> {
  for (const [index, reviewer] of d.reviewers.entries()) {
    const decided = await amc("approvals", "approve", "--agent", "default", "--mode", "execute", "--reason", "reviewed the shown persona", "--username", reviewer.username,
      "--user-id", reviewer.userId, "--roles", index === 0 ? "OWNER" : "AUDITOR", "--session-token-file", reviewer.tokenFile, "--expect-request-digest", digest, id);
    expect(decided.failed, decided.err).toBe(false);
  }
}

/** The last update decision of the latest native session. */
function lastDecision(d: Deployment): { decision: string; versionDigest: string } {
  const sessionId = observed(d).sessionId;
  const row = readNativeSessionEvents(d.ws, sessionId).map((event) => JSON.parse(event.meta_json) as Record<string, unknown>).filter((meta) => meta.auditType === "AGENT_UPDATE_POLICY_DECISION").at(-1)!;
  return { decision: String(row.decision), versionDigest: String(row.versionDigest) };
}

/** The bundle with `change` applied, re-signed with the evaluator key (and its receipt too when `receipt` is given). */
function forged(change: (bundle: EvolveBundle) => EvolveBundle, name: string): string {
  const original = JSON.parse(readFileSync(bundlePath, "utf8")) as EvolveBundle;
  const changed = change(original);
  const { signature, ...body } = changed;
  const digestSha256 = sha256Hex(canonicalize(body));
  const path = join(shared, `${name}.json`);
  writeFileSync(path, JSON.stringify({ ...body, signature: { ...signature, digestSha256, signature: signHexDigest(digestSha256, evalKey) } }));
  return path;
}
function resignedReceipt(receipt: EvolveReceipt, key = evalKey): EvolveReceipt {
  const { signature, ...body } = receipt;
  const digestSha256 = sha256Hex(canonicalize(body));
  return { ...body, signature: { ...signature, digestSha256, signature: signHexDigest(digestSha256, key) } };
}
const withReceipt = (bundle: EvolveBundle, receipt: EvolveReceipt): EvolveBundle => {
  const { signature: _signature, ...body } = receipt;
  return { ...bundle, receipt, journal: { ...bundle.journal, final: body } };
};

describe("landing an evolved persona", () => {
  it("lands only after the quorum approves the exact review: refused before approval, runs after, the previous grant superseded", async () => {
    const d = await deployment();
    // The production version is approved first, so the evolved one supersedes a real grant.
    expect((await start(d, "prod")).failed).toBe(true);
    const base = await request(d);
    await approve(d, base.id, base.digest);
    expect((await start(d, "prod")).failed).toBe(false);
    const baseVersion = lastDecision(d).versionDigest;

    const proposed = await propose(d);
    expect(proposed.failed, proposed.err).toBe(false);
    expect(proposed.out).toContain("preset evolve-land carries the persona loop land measured (verdict IMPROVED, isolation same-user)");
    trustFolderForTest(d.ws); // the signed presets changed
    const refused = await start(d, "evolve-land");
    expect(refused.failed).toBe(true);
    const evolvedVersion = lastDecision(d).versionDigest;
    expect(lastDecision(d)).toMatchObject({ decision: "refuse" });
    expect(evolvedVersion).not.toBe(baseVersion);

    const raised = await request(d);
    const bound = raised.harnessDiff?.at(-1) ?? "";
    expect(bound).toMatch(/^evolve review content sha256:[0-9a-f]{64}; show it with amc evolve show land --approval/);
    const shown = await amc("evolve", "show", "land", "--approval", raised.id);
    expect(shown.failed, shown.err).toBe(false);
    const content = out[0]!;
    expect(`evolve review content sha256:${sha256Hex(content)};`, "what show prints is what the request binds").toBe(bound.slice(0, bound.indexOf(";") + 1));
    expect(content).toContain(`| ${readFileSync(candidatePath, "utf8").split("\n")[0]}`);
    expect(content).toContain("--- a/persona");
    expect(content).toContain("Isolation: same-user. Only stub workflows are verified; no real improvement has been measured.");
    expect(shown.out).toContain(`--expect-request-digest ${raised.digest}`);

    const wrong = await amc("approvals", "approve", "--agent", "default", "--mode", "execute", "--reason", "r", "--username", d.reviewers[0]!.username, "--user-id", d.reviewers[0]!.userId,
      "--roles", "OWNER", "--session-token-file", d.reviewers[0]!.tokenFile, "--expect-request-digest", base.digest, raised.id);
    expect(wrong.failed).toBe(true);
    expect(`${wrong.err}`).toMatch(/review it again/);
    await approve(d, raised.id, raised.digest);
    const landed = await start(d, "evolve-land");
    expect(landed.failed, landed.err).toBe(false);
    expect(lastDecision(d)).toEqual({ decision: "allow", versionDigest: evolvedVersion });
    expect((await start(d, "prod")).failed, "going back needs a fresh quorum").toBe(true);
    expect(lastDecision(d)).toMatchObject({ decision: "refuse", versionDigest: baseVersion });
    const back = await request(d);
    expect(back.harnessDiff ?? [], "an ordinary request carries no evolve review").not.toContainEqual(expect.stringMatching(/evolve review/));
    await approve(d, back.id, back.digest);
    expect((await start(d, "prod")).failed, "the re-granted production version runs again").toBe(false);
  });

  it("refuses a request for a session that ran the proposed preset with a flag overriding it, and reviews escape control and bidi characters", async () => {
    const d = await deployment();
    expect((await propose(d)).failed).toBe(false);
    trustFolderForTest(d.ws);
    expect((await start(d, "evolve-land", "--max-steps", "3")).failed).toBe(true);
    const raised = await amc("lifecycle", "update-status", "--agent", "default", "--request", observed(d).sessionId, "--session-token-file", d.owner.tokenFile);
    expect(raised.failed).toBe(true);
    expect(raised.err).toMatch(/not exactly as proposed/);
    // A proposal whose persona holds terminal controls and bidi marks: the review shows them as escapes.
    const persona = "Be kind.\u001b[31m red ‮ reversed\u0007";
    const derived = { ...BASE, id: "evolve-odd", persona };
    savePresets(d.ws, [BASE, derived]);
    trustFolderForTest(d.ws);
    const prior = proposals(d.ws)[0]!;
    recordProposal(d.ws, { ...prior, loopId: "odd", receiptDigest: "f".repeat(64), derivedPreset: { id: "evolve-odd", digest: presetCompositionDigest(derived) } });
    expect((await start(d, "evolve-odd")).failed).toBe(true);
    const odd = await request(d);
    expect((await amc("evolve", "show", "odd", "--approval", odd.id)).failed).toBe(false);
    expect(out[0]).toContain("Be kind.\\u001b[31m red \\u202e reversed\\u0007");
    expect(out[0]).not.toMatch(/[\u001b‮\u0007]/);
  });
});

describe("propose refuses", () => {
  it("a bundle signed by a key nobody pinned, the deployment's own key, or a key given on the command line", async () => {
    const d = await deployment({ pinKey: false });
    const unpinned = await propose(d);
    expect(unpinned.failed).toBe(true);
    expect(unpinned.err).toMatch(/not signed by an evaluator key this workspace pinned/);
    const own = getSigningKey(d.ws, "config-signature");
    const path = join(shared, "own.json");
    const bundle = JSON.parse(readFileSync(bundlePath, "utf8")) as EvolveBundle;
    const receipt = resignedReceipt(bundle.receipt, own);
    const { signature, ...body } = withReceipt(bundle, receipt);
    const digest = sha256Hex(canonicalize(body));
    writeFileSync(path, JSON.stringify({ ...body, signature: { ...signature, digestSha256: digest, signature: signHexDigest(digest, own) } }));
    expect((await propose(d, path)).err).toMatch(/not signed by an evaluator key this workspace pinned/);
    expect((await propose(d, bundlePath, candidatePath, "--evaluator-key", `${bundlePath}.evaluator-key.pem`)).err).toMatch(/unknown option '--evaluator-key'/);
    expect(proposals(d.ws)).toEqual([]);
  });

  it("an edited receipt, a swapped run, a verdict that does not follow and a claim from another loop", async () => {
    const d = await deployment();
    const edited = JSON.parse(readFileSync(bundlePath, "utf8")) as EvolveBundle;
    const editedPath = join(shared, "edited.json");
    writeFileSync(editedPath, JSON.stringify({ ...edited, receipt: { ...edited.receipt, reason: "edited" } }));
    expect((await propose(d, editedPath)).err).toMatch(/not signed by an evaluator key this workspace pinned/);
    const swapped = forged((b) => ({ ...b, results: b.results.map(([id], index) => [id, b.results[(index + 1) % b.results.length]![1]] as const) }), "swapped");
    expect((await propose(d, swapped)).err).toMatch(/does not match the evidence in the bundle: run [0-9a-f]{16}: its results in the bundle differ/);
    const verdict = forged((b) => withReceipt(b, resignedReceipt({ ...b.receipt, numbers: { ...b.receipt.numbers!, wins: b.receipt.numbers!.wins - 1 } })), "verdict");
    expect((await propose(d, verdict)).err).toMatch(/the verdict or numbers do not follow from the test runs/);
    const claim = forged((b) => ({ ...b, claim: { ...b.claim!, meta: { ...b.claim!.meta, loopId: "other" } } }), "claim");
    expect((await propose(d, claim)).err).toMatch(/test claim's fields .* differ from the receipt/);
    expect(proposals(d.ws)).toEqual([]);
  });

  it("a verdict other than IMPROVED, a persona that is not the measured bytes, and a base preset production does not run", async () => {
    const d = await deployment();
    expect((await propose(d, spentPath)).err).toMatch(/verdict is TEST_SPENT; only an IMPROVED persona can be proposed/);
    const other = join(shared, "other.txt");
    writeFileSync(other, `${readFileSync(candidatePath, "utf8")}\n`);
    expect((await propose(d, bundlePath, other)).err).toMatch(/--persona is not the persona the loop measured/);
    const changed = await deployment({ preset: { ...BASE, description: "Production persona, edited" } });
    expect((await propose(changed)).err).toMatch(/preset prod here is not the preset the loop measured/);
  });

  it("a safety suite nobody approved and a workspace without a block policy", async () => {
    expect((await propose(await deployment({ approveSuite: false }))).err).toMatch(/safety suite this loop ran .* is not approved here/);
    expect((await propose(await deployment({ block: false }))).err).toMatch(/needs a signed update policy with enforcement block/);
  });

  it("test cases already used here: the same receipt twice, and a second receipt over the same cases", async () => {
    const d = await deployment();
    expect((await propose(d)).failed).toBe(false);
    expect((await propose(d)).err).toMatch(/already proposed here as preset evolve-land/);
    const sameLoop = forged((b) => withReceipt(b, resignedReceipt({ ...b.receipt, createdAt: b.receipt.createdAt + 1 })), "same-loop");
    expect((await propose(d, sameLoop)).err).toMatch(/loop land was already proposed here from another receipt/);
    expect((await amc("evolve", "trust", "add", "--evaluator-key", `${secondPath}.evaluator-key.pem`, "--session-token-file", d.owner.tokenFile)).failed).toBe(false);
    const second = await propose(d, secondPath, `${secondPath}.persona.txt`);
    expect(second.err).toMatch(/test cases were already used by the proposal of loop land here/);
    expect(proposals(d.ws)).toHaveLength(1);
    const refusals = readBudgetEvents(d.ws).filter((row) => row.event_type === "audit" && budgetMeta(row).auditType === "EVOLVE_PROPOSE_REFUSED").map((row) => budgetMeta(row));
    expect(refusals.map((meta) => meta.loopId)).toEqual(["land", "land", "again"]);
    expect(String(refusals[2]!.reason)).toMatch(/already used by the proposal of loop land/);
  });

  it("a person in agent mode or under an AI-agent marker, for propose and for trust changes", async () => {
    const d = await deployment();
    vi.stubEnv("CLAUDECODE", "1");
    expect((await propose(d)).err).toMatch(/needs a person in owner mode/);
    expect((await amc("evolve", "trust", "remove", "--safety-suite", "x", "--session-token-file", d.owner.tokenFile)).err).toMatch(/needs a person in owner mode/);
    vi.stubEnv("CLAUDECODE", undefined);
    expect((await amc("evolve", "trust", "add", "--safety-suite", join(DIR, "safety.yaml"), "--session-token-file", d.reviewers[1]!.tokenFile)).err).toMatch(/needs a person signed in as an owner/);
    expect(proposals(d.ws)).toEqual([]);
    const refusals = readBudgetEvents(d.ws).filter((row) => row.event_type === "audit" && budgetMeta(row).auditType === "EVOLVE_PROPOSE_REFUSED").map((row) => budgetMeta(row));
    expect(refusals.map((meta) => [meta.command, meta.actor])).toEqual([["evolve propose", null], ["evolve trust remove", null], ["evolve trust add", null]]);
  });

  it("export from the CLI and its refusal, trust list and remove, a file that is no bundle, and a rerun that completes a proposal whose preset was not written", async () => {
    process.chdir(evalWs);
    const exported = await amc("evolve", "export", "land", "--out", join(shared, "cli.json"));
    expect(exported.out).toMatch(/Exported loop land \(verdict IMPROVED, signature and evidence verified\)[\s\S]*fingerprint [0-9a-f]{64}[\s\S]*exactly as measured .*cli\.json\.persona\.txt/);
    const receiptFile = receiptPath(evalWs, "land"), bytes = readFileSync(receiptFile, "utf8");
    writeFileSync(receiptFile, bytes.replace('"verdict": "IMPROVED"', '"verdict": "INCONCLUSIVE"'));
    try { expect((await amc("evolve", "export", "land", "--out", join(shared, "bad.json"))).err).toMatch(/does not match its evidence, so it is not exported/); }
    finally { writeFileSync(receiptFile, bytes); }
    const d = await deployment();
    const listed = JSON.parse((await amc("evolve", "trust", "list", "--json")).out) as Array<{ kind: string; id: string }>;
    expect(listed.map((entry) => entry.kind)).toEqual(["evaluator-key", "safety-suite"]);
    const token = ["--session-token-file", d.owner.tokenFile];
    expect((await amc("evolve", "trust", "remove", "--safety-suite", "nope", ...token)).err).toMatch(/no safety-suite is pinned under nope/);
    expect((await amc("evolve", "trust", "add", ...token)).err).toMatch(/exactly one of --evaluator-key and --safety-suite/);
    const notJson = join(shared, "not.json"), notBundle = join(shared, "notbundle.json");
    writeFileSync(notJson, "x");
    writeFileSync(notBundle, JSON.stringify({ schema: "x" }));
    expect((await propose(d, notJson)).err).toMatch(/is not JSON/);
    expect((await propose(d, notBundle)).err).toMatch(/is not an amc.evolve-bundle\/v1 file/);
    expect((await propose(d)).failed).toBe(false);
    savePresets(d.ws, [BASE]); // as if propose stopped after recording and before writing the preset
    const resumed = await propose(d);
    expect(resumed.out).toContain("Completed the earlier proposal: preset evolve-land");
    expect(proposals(d.ws)).toHaveLength(1);
    expect((await amc("evolve", "trust", "remove", "--evaluator-key", listed[0]!.id, ...token)).out).toContain(`Removed evaluator-key ${listed[0]!.id}`);
    expect((await amc("evolve", "trust", "list")).out).toMatch(/^safety-suite +[0-9a-f]{64}  added by /);
  });
});

