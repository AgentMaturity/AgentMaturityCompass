/**
 * HP-37 part B: landing an evolved persona through version approval, end to end on the stub route, and one test per
 * refusal. The evaluation workspaces run two IMPROVED loops and one TEST_SPENT loop (beforeAll) and export them; each
 * test builds a fresh deployment workspace (tests/evolve/landingFixture.ts) whose production version (preset prod) the
 * quorum granted first.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { budgetsPath, defaultBudgets, signBudgetsConfig } from "../../src/budgets/budgets.js";
import { budgetMeta, readBudgetEvents } from "../../src/budgets/nativeBudgetUsage.js";
import { getSigningKey, signHexDigest } from "../../src/crypto/keys.js";
import { exportBundle, type EvolveBundle } from "../../src/evolve/evolveBundle.js";
import { runEvolve } from "../../src/evolve/evolveLoop.js";
import { receiptPath, type EvolveReceipt } from "../../src/evolve/evolveReceipt.js";
import { proposals, recordProposal } from "../../src/evolve/evolveTrust.js";
import { presetCompositionDigest, readPresets, savePresets } from "../../src/presets/agentPresets.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { canonicalize } from "../../src/utils/json.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { trustFolderForTest } from "../helpers/trustFolder.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { installNativeUpdatePolicy } from "../../src/lifecycle/nativeUpdatePolicy.js";
import { amc, approve, BASE, deployment as fixtureDeployment, DIR, grant, lastDecision, NOTIFY, observed, request, start, type Deployment } from "./landingFixture.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 600_000 });
const cwd = process.cwd();
let evalWs: string, evalWs2: string, shared: string, bundlePath: string, secondPath: string, spentPath: string, candidatePath: string, evalKey: string;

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
  // The evaluator's operator pins each evaluation workspace's monitor key before export (M2-5).
  pinWorkspaceMonitor(evalWs); bundlePath = exportBundle(evalWs, "land", join(shared, "land.json")).path;
  pinWorkspaceMonitor(evalWs2); secondPath = exportBundle(evalWs2, "again", join(shared, "again.json")).path;
  pinWorkspaceMonitor(evalWs); spentPath = exportBundle(evalWs, "spent", join(shared, "spent.json")).path;
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
  candidatePath = `${bundlePath}.persona.txt`;
  expect(readFileSync(candidatePath, "utf8")).toBe(improved.receipt.candidate!.persona);
  evalKey = getSigningKey(evalWs, "config-signature");
});
afterAll(() => { removeWorkspace(evalWs); removeWorkspace(evalWs2); rmSync(shared, { recursive: true, force: true }); });
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; cleanupGovernanceFixtures(); });

const deployment = (opts: Omit<Parameters<typeof fixtureDeployment>[0], "keyFile"> & { pinKey?: boolean } = {}) =>
  fixtureDeployment({ ...opts, keyFile: opts.pinKey === false ? null : `${bundlePath}.evaluator-key.pem` });
const propose = (d: Deployment, bundle = bundlePath, persona = candidatePath, ...extra: string[]) =>
  amc("evolve", "propose", "--receipt", bundle, "--persona", persona, "--agent", "default", "--session-token-file", d.owner.tokenFile, ...extra);
const refusalRows = (ws: string) => readBudgetEvents(ws).filter((row) => row.event_type === "audit" && budgetMeta(row).auditType === "EVOLVE_PROPOSE_REFUSED").map((row) => budgetMeta(row));
const bundleDigest = (body: unknown): string => sha256Hex(`amc.evolve-bundle/v1\n${canonicalize(body)}`);

/** The bundle with `change` applied, re-signed with the evaluator key. */
function forged(change: (bundle: EvolveBundle) => EvolveBundle, name: string, key = evalKey): string {
  const { signature, ...body } = change(JSON.parse(readFileSync(bundlePath, "utf8")) as EvolveBundle);
  const digestSha256 = bundleDigest(body);
  const path = join(shared, `${name}.json`);
  writeFileSync(path, JSON.stringify({ ...body, signature: { ...signature, digestSha256, signature: signHexDigest(digestSha256, key) } }));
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
    const d = await deployment(); // production (preset prod) was granted first, so the evolved version supersedes a real grant
    const baseVersion = lastDecision(d).versionDigest;
    const proposed = await propose(d);
    expect(proposed.failed, proposed.err).toBe(false);
    expect(proposed.out).toContain("preset evolve-land carries the persona loop land measured (verdict IMPROVED, isolation same-user)");
    expect(proposed.out).toContain("While the update policy stays block, it is refused until a quorum approves it");
    trustFolderForTest(d.ws); // the signed presets changed
    expect((await start(d, "evolve-land")).failed).toBe(true);
    const evolvedVersion = lastDecision(d).versionDigest;
    expect(lastDecision(d)).toMatchObject({ decision: "refuse" });
    expect(evolvedVersion).not.toBe(baseVersion);

    const raised = await request(d);
    expect(raised.review).toMatchObject({ contentSchema: "amc.evolve-review/v1", contentDigest: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(raised.review.harnessDiff ?? [], "the harness diff is the production diff only").not.toContainEqual(expect.stringMatching(/evolve review/));
    expect(JSON.parse(raised.ran.out).evolveReview).toEqual({ loopId: "land", contentDigest: raised.review.contentDigest, show: `amc evolve show land --approval ${raised.id}` });
    const pointer = await amc("approvals", "show", "--agent", "default", raised.id);
    expect(JSON.parse(pointer.out).request.authorizationIntent.review).toMatchObject({ contentDigest: raised.review.contentDigest, contentSchema: "amc.evolve-review/v1" });
    expect(pointer.err).toContain(`This request changes the agent's instructions: an evolved persona from loop land. Review content sha256 ${raised.review.contentDigest}.`);
    expect(pointer.err).toContain(`Review exactly what is approved with amc evolve show land --approval ${raised.id}.`);

    const shown = await amc("evolve", "show", "land", "--approval", raised.id);
    expect(shown.failed, shown.err).toBe(false);
    const content = shown.lines[0]!;
    expect(sha256Hex(content), "what show prints is what the request binds").toBe(raised.review.contentDigest);
    expect(content).toContain(`| ${readFileSync(candidatePath, "utf8").split("\n")[0]}`);
    expect(content).toContain("--- a/persona");
    expect(content).toContain("Isolation: same-user. Only stub workflows are verified; no real improvement has been measured.");
    expect(shown.out).toContain("Update policy: block.");
    expect(shown.out).toContain(`--expect-request-digest ${raised.digest}`);

    const wrong = await amc("approvals", "approve", "--agent", "default", "--mode", "execute", "--reason", "r", "--username", d.reviewers[0]!.username, "--user-id", d.reviewers[0]!.userId,
      "--roles", "OWNER", "--session-token-file", d.reviewers[0]!.tokenFile, "--expect-request-digest", "0".repeat(64), raised.id);
    expect(wrong.failed).toBe(true);
    expect(wrong.err).toMatch(/review it again/);
    await approve(d, raised.id, raised.digest);
    const decided = await amc("evolve", "show", "land", "--approval", raised.id);
    expect(decided.failed, "a decided request is shown without an approve command").toBe(true);
    expect(decided.out).toMatch(/This request cannot be approved: its status is \w+, not PENDING/);
    expect(decided.out).not.toContain("Each reviewer decides");
    const landed = await start(d, "evolve-land");
    expect(landed.failed, landed.err).toBe(false);
    expect(lastDecision(d)).toEqual({ decision: "allow", versionDigest: evolvedVersion });
    expect((await start(d, "prod")).failed, "going back needs a fresh quorum").toBe(true);
    expect(lastDecision(d)).toMatchObject({ decision: "refuse", versionDigest: baseVersion });
    const back = await request(d);
    expect(back.review.contentDigest, "an ordinary request binds no evolve review").toBeUndefined();
    await approve(d, back.id, back.digest);
    expect((await start(d, "prod")).failed, "the re-granted production version runs again").toBe(false);
  });

  it("refuses a base preset production does not run: at propose, and at the request when the grant moved after propose; and an agent with no grant", async () => {
    const prod2 = { ...BASE, id: "prod2", persona: "A completely different production persona." };
    const other = await deployment({ presets: [BASE, prod2], grant: "prod2" });
    expect((await propose(other)).err).toMatch(/production runs preset prod2 .* for agent default, but the loop measured preset prod .*; measure a new loop against preset prod2/);
    expect(proposals(other.ws)).toEqual([]);
    cleanupGovernanceFixtures();
    expect((await propose(await deployment({ grant: false }))).err).toMatch(/agent default has no granted version here[\s\S]*Grant the production version first/);
    cleanupGovernanceFixtures();
    const d = await deployment();
    expect((await propose(d)).failed).toBe(false);
    const presets = readPresets(d.ws);
    savePresets(d.ws, [...(presets.ok ? presets.presets : []), prod2]);
    trustFolderForTest(d.ws);
    await grant(d, "prod2");
    expect((await start(d, "evolve-land")).failed).toBe(true);
    const raised = await amc("lifecycle", "update-status", "--agent", "default", "--request", observed(d).sessionId, "--session-token-file", d.owner.tokenFile);
    expect(raised.failed).toBe(true);
    expect(raised.err).toMatch(/production runs preset prod2/);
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
    const shown = await amc("evolve", "show", "odd", "--approval", odd.id);
    expect(shown.failed).toBe(false);
    expect(shown.lines[0]).toContain("Be kind.\\u001b[31m red \\u202e reversed\\u0007");
    expect(shown.lines[0]).not.toMatch(/[\u001b\u202e\u0007]/);
    // The policy switched to notify after the proposal: show says so in plain words.
    await installNativeUpdatePolicy({ workspace: d.ws, sessionTokenFile: d.owner.tokenFile, bytes: NOTIFY });
    expect((await amc("evolve", "show", "odd", "--approval", odd.id)).out).toMatch(/Update policy: notify, not block\. Under it a version can run without this approval/);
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
    const digest = bundleDigest(body);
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
    cleanupGovernanceFixtures();
    const changed = await deployment({ presets: [{ ...BASE, description: "Production persona, edited" }] });
    expect((await propose(changed)).err).toMatch(/preset prod here is not the preset the loop measured/);
  });

  it("a safety suite nobody approved and a workspace without a block policy", async () => {
    expect((await propose(await deployment({ approveSuite: false }))).err).toMatch(/safety suite this loop ran .* is not approved here/);
    cleanupGovernanceFixtures();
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
    const refusals = refusalRows(d.ws);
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
    const refusals = refusalRows(d.ws);
    expect(refusals.map((meta) => [meta.command, meta.actor])).toEqual([["evolve propose", null], ["evolve trust remove", null], ["evolve trust add", null]]);
  });

  it("export from the CLI and its refusal, trust list and remove, a file that is no bundle, and a rerun that completes a proposal whose preset was not written", async () => {
    process.chdir(evalWs);
    const unpinned = await amc("evolve", "export", "land", "--out", join(shared, "cli-unpinned.json"));
    expect(unpinned.err).toContain("AMC_EXPECTED_MONITOR_FINGERPRINT to the sha256"); // M2-5: the refusal names the pin step
    pinWorkspaceMonitor(evalWs);
    const exported = await amc("evolve", "export", "land", "--out", join(shared, "cli.json"));
    expect(exported.out).toMatch(/Exported loop land \(verdict IMPROVED, signature and evidence verified\)[\s\S]*fingerprint [0-9a-f]{64}[\s\S]*exactly as measured .*cli\.json\.persona\.txt/);
    expect((await amc("evolve", "export", "land", "--out", join(shared, "cli.json"))).err).toMatch(/cli\.json already exists; export never overwrites a file/);
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
    const receiptFile = receiptPath(evalWs, "land"), bytes = readFileSync(receiptFile, "utf8");
    writeFileSync(receiptFile, bytes.replace('"verdict": "IMPROVED"', '"verdict": "INCONCLUSIVE"'));
    try { expect((await amc("evolve", "export", "land", "--out", join(shared, "bad.json"))).err).toMatch(/does not match its evidence, so it is not exported/); }
    finally { writeFileSync(receiptFile, bytes); }
    const d = await deployment();
    const listing = JSON.parse((await amc("evolve", "trust", "list", "--json")).out) as { entries: Array<{ kind: string; id: string }>; anchor: { state: string }; ignored: string[] };
    expect(listing).toMatchObject({ anchor: { state: "anchored" }, ignored: [] });
    const listed = listing.entries;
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
    const text = (await amc("evolve", "trust", "list")).out;
    expect(text).toMatch(/^Rollback check: this machine's record matches these entries\.$/m);
    expect(text).toMatch(/^safety-suite +[0-9a-f]{64}  added by /m);
  });
});

