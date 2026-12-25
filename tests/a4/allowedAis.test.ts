import { readFileSync } from "node:fs";
import { decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import YAML from "yaml";
import { aiDestinations, aisSchema } from "../../src/residency/allowedAis.js";
import { afterEach, expect, test } from "vitest";
import { AI_RULE_WORDS, residencyRouteWords } from "../../src/residency/admissionWords.js";
import { checkEgress, compareProvider, EgressBlocked } from "../../src/residency/checkEgress.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { activeUserRecord, createSession } from "../../src/auth/authApi.js";
import { nativeCsrfTokenForSession, NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE } from "../../src/studio/nativeAdmission.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { handleNativeTasksRoute } from "../../src/api/nativeTasksRouter.js";
import { handleAllowedAisRoute } from "../../src/api/allowedAisRouter.js";
import { destinationRegistryPath, initDestinationRegistry, loadDestinationRegistrySnapshot } from "../../src/residency/destinationRegistry.js";
import { a4, aspireAnswers, requestId } from "./a4Harness.js";
import { ADAPT_ANSWERS, ASSEMBLE_ANSWERS, Journey } from "./a4Journey.js";

afterEach(cleanupGovernanceFixtures);
const path = "/stages/adapt/storage";
const anthropic = { provider: "anthropic", jurisdiction: "US" };
const local = { provider: "ollama", jurisdiction: "US" };

const declarations = { ...ADAPT_ANSWERS, primaryStation: "wealth", domains: ["technology.platforms-data"],
  jurisdictions: ["US"], roles: ["deployer"], entityTypes: ["non_bank_financial_institution"],
  dataClasses: ["customer_financial"], useCases: ["reconciliation"] };
async function finance() {
  const j = await Journey.start();
  await j.throughAspire(aspireAnswers({ markets: ["US"], stations: ["wealth", "technology"] }));
  await j.stage("assemble", ASSEMBLE_ANSWERS);
  await j.propose("adapt", declarations, {}, []);
  await j.complete("adapt", await j.approve("adapt", "direction"));
  await j.build("adapt", []);
  return j;
}

test("shared hosts produce one unambiguous destination and require the same declaration", () => {
  const rows = aisSchema.parse(["openai-responses", "openai"].map(provider => ({ provider, jurisdiction: "US" })));
  expect(aiDestinations(rows, "US", [])).toMatchObject([{ destinationId: "a4-ai-openai.openai-responses" }]);
  expect(() => aiDestinations([rows[0]!, { ...rows[1]!, jurisdiction: "CA",
    basis: { kind: "contract", reference: "Agreement", reviewedBy: "Lee" } }], "US", [])).toThrow("share an address");
});

test("a client without ais writes the original storage-only bytes", async () => {
  const j = await finance();
  const { workspace, alice } = j.t;
  await j.approve("adapt", "completion");
  const review = (await j.p.ok(alice, path, { action: "inspect", jurisdiction: "US" })).body.data!;
  await j.p.ok(alice, path, { action: "prepare", jurisdiction: "US", reviewDigest: review.reviewDigest, confirmLocalStorage: true });
  const saved = loadDestinationRegistrySnapshot(workspace);
  if (saved.state !== "verified") throw new Error("missing list");
  expect(readFileSync(destinationRegistryPath(workspace), "utf8")).toBe(YAML.stringify({
    schemaVersion: "amc.residency-destinations/v1", profile: { path: saved.registry.profile!.path, storageUrl: "https://workspace.invalid/evidence" },
    destinations: [{ destinationId: "a4-local", match: { hosts: ["workspace.invalid"], pathPrefixes: ["/evidence"] },
      channels: ["storage"], region: { jurisdiction: "US", code: "local-" + String(review.backend) }, transferBasis: null }],
    rules: [{ ruleId: "a4-local-only", controlId: "L0-DAT-04", appliesTo: { dataClasses: ["customer_financial"], jurisdictions: ["US"] },
      allowedJurisdictions: ["US"], acceptsTransferBasis: false }]
  }));
  const server = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "test-admin-ai" });
  const url = server.url + "/api/v1/policy/allowed-ais";
  const headers = (id: string) => {
    const session = createSession({ workspace, user: activeUserRecord(workspace, id)! });
    return { "content-type": "application/json", origin: server.url, cookie: "amc_session=" + session.token,
      [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE, [NATIVE_CSRF_HEADER]: nativeCsrfTokenForSession(session.payload) };
  };
  const owner = headers(alice.userId), auditor = headers(j.t.audrey.userId);
  const post = async (proof: Record<string, string>, expectedRegistrySha256 = saved.digestSha256) => {
    const response = await fetch(url, { method: "POST", headers: proof, body: JSON.stringify({
      expectedRegistrySha256, ais: [local], clientRequestId: requestId()
    }) });
    await response.text();
    return response.status;
  };
  try {
    expect(await (await fetch(url, { headers: auditor })).json()).toMatchObject({ data: { state: "ready", canChange: false } });
    for (const proof of [auditor, { ...owner, origin: "https://other.invalid" }, { ...owner, [NATIVE_CSRF_HEADER]: "no" },
      { ...owner, [NATIVE_INTENT_HEADER]: "no" }, { ...owner, forwarded: "by=proxy" }]) expect(await post(proof)).toBe(403);
    expect(await post(owner)).toBe(200);
    const current = loadDestinationRegistrySnapshot(workspace);
    if (current.state !== "verified") throw new Error("missing list");
    initDestinationRegistry(workspace, { ...current.registry, destinations: [...current.registry.destinations,
      { destinationId: "operator", match: { hosts: ["api.anthropic.com"] }, channels: ["provider"],
        region: { jurisdiction: "DE", code: "declared" }, transferBasis: null }] });
    const manual = await (await fetch(url, { headers: owner })).json() as { data: { registrySha256: string } };
    expect(manual.data).toMatchObject({ state: "byHand", canChange: false });
    expect(await post(owner, manual.data.registrySha256)).toBe(409);
    try {
      checkEgress({ workspace, channel: "provider", providerId: "anthropic", url: "https://api.anthropic.com/v1/messages" });
      throw new Error("Allowed another place without a basis");
    } catch (error) { expect(error).toMatchObject({ decision: { reason: "region_not_allowed" } }); }
    expect(residencyRouteWords("provider", "destination_unregistered", "destination_unregistered", workspace)).toContain("amc residency init");
  } finally { await server.close(); }
}, 220_000);

test("a switched-on plan admits only the declared AIs, including a local program", async () => {
  const j = await finance();
  const { workspace, alice } = j.t;
  const gate = await j.approve("adapt", "completion");
  const input = { action: "inspect", jurisdiction: "US", allowOfflineProbe: true, ais: [anthropic, local] };
  const policy = "/api/v1/policy/allowed-ais";
  const rules = (who: typeof alice, body?: object) => a4(workspace, who, body ? "POST" : "GET", policy, body, { local: true,
    router: (p, m, req, res, ctx) => handleAllowedAisRoute(p, m, req, res, { ...ctx, principalId: ctx.nativeTasks?.principalId,
      browserOwnerId: who.userId, roles: new Set(["OWNER"]) }) });
  expect((await rules(alice)).body.data).toMatchObject({ state: "none", canChange: false });
  for (const ais of [[{ ...anthropic, host: "example.com" }], [local, local], [{ ...local, jurisdiction: "DE" }],
    [{ ...local, provider: "chatgpt" }], [{ ...local, provider: "codex" }]]) {
    expect((await j.p.post(alice, path, { ...input, ais })).status).toBe(400);
  }
  expect((await j.p.post(alice, path, { ...input, ais: [{ ...anthropic, jurisdiction: "DE" }] })).body.code).toBe("A4_AI_BASIS_REQUIRED");
  const review = await j.p.ok(alice, path, input);
  await j.p.ok(alice, path, { ...input, action: "prepare", reviewDigest: review.body.data!.reviewDigest, confirmLocalStorage: true });
  expect((await j.p.post(alice, "/stages/adapt/effects/a4.adapt.activate_plan/open",
    { gateId: gate.gateId, expectedRegistrySha256: "0".repeat(64) })).body.code).toBe("A4_STORAGE_CHANGED");
  await j.openEffect("adapt", "completion", gate);
  const before = (await rules(alice)).body.data!;
  expect(before).toMatchObject({ state: "ready", place: "US", canChange: true });
  const remove = { expectedRegistrySha256: before.registrySha256, ais: [local], clientRequestId: requestId() };
  expect((await rules(alice, remove)).body.code).toBe("AI_REVIEW_OPEN");
  expect((await j.complete("adapt", gate)).status).toBeLessThan(300);
  expect(compareProvider(workspace, "anthropic")).toBe(true);
  expect(compareProvider(workspace, "openai")).toBe(false);
  const options = await a4(workspace, alice, "GET", "/api/v1/native-tasks/options", undefined, { local: true, router: handleNativeTasksRoute });
  const providers = options.body.data!.providers as { id: string; refused?: string }[];
  expect(providers.find(p => p.id === "openai")?.refused).toBe("rules");
  for (const id of ["anthropic", "ollama", "stub"]) expect(providers.find(p => p.id === id)).not.toHaveProperty("refused");
  expect(residencyRouteWords("provider", "destination_unregistered", "destination_unregistered", workspace)).toBe(AI_RULE_WORDS);
  const ask = (providerId: string, url: string) => checkEgress({ workspace, channel: "provider", providerId, url });
  expect(ask("anthropic", "https://api.anthropic.com/v1/messages").verdict).toBe("allowed");
  expect(ask("ollama", "http://127.0.0.1:11434/api/chat").verdict).toBe("allowed");
  expect(() => ask("openai", "https://api.openai.com/v1/responses")).toThrow(EgressBlocked);
  expect(() => ask("lmstudio", "http://127.0.0.1:1234/v1/chat/completions")).toThrow(EgressBlocked);
  expect((await rules(j.t.audrey, remove)).status).toBe(403);
  await j.p.ok(alice, "/reopen", { toStage: "adapt", reason: "also operate as a provider" });
  await j.propose("adapt", { ...declarations, roles: ["provider", "deployer"] }, {}, []);
  await j.acknowledge("adapt", "sod.self_provisioned");
  await j.complete("adapt", await j.approve("adapt", "direction"));
  await j.build("adapt", []);
  const second = await j.approve("adapt", "completion");
  const preview = (await j.p.ok(alice, path, { action: "inspect", jurisdiction: "US" })).body.data!;
  expect(preview).toMatchObject({ action: "stage", registrySha256: before.registrySha256 });
  await j.p.ok(alice, path, { action: "stage", jurisdiction: "US", reviewDigest: preview.reviewDigest, confirmProfileUpdate: true });
  await j.openEffect("adapt", "completion", second);
  expect((await j.complete("adapt", second)).status).toBeLessThan(300);
  const changed = await rules(alice, remove);
  expect(changed.body.data, String(changed.body.code)).toMatchObject({ ais: [{ provider: "ollama" }] });
  expect(ask("ollama", "http://127.0.0.1:11434/api/chat").verdict).toBe("allowed");
  expect(() => ask("anthropic", "https://api.anthropic.com/v1/messages")).toThrow(EgressBlocked);
  expect((await rules(alice, remove)).status).toBe(409);
  const foreign = { ...anthropic, jurisdiction: "DE", basis: { kind: "contract", reference: "Terms", reviewedBy: "Alice" } };
  const expectedRegistrySha256 = changed.body.data!.registrySha256;
  const widening = await rules(alice, { clientRequestId: requestId(), expectedRegistrySha256, ais: [foreign] });
  expect(widening.status).toBe(202);
  expect(() => ask("anthropic", "https://api.anthropic.com/v1/messages")).toThrow(EgressBlocked);
  const { approvalRequestId } = widening.body.data!.waiting as { approvalRequestId: string };
  for (const { userId } of [j.t.bob, j.t.owner]) decideApprovalForIntent({ workspace, approvalId: approvalRequestId,
    agentId: "default", reviewerAuthentication: "authenticated", decision: "APPROVED", mode: "EXECUTE", reason: "Checked the place",
    userId, userRoles: ["OWNER"], username: activeUserRecord(workspace, userId)!.username });
  expect((await rules(alice, { clientRequestId: requestId(), expectedRegistrySha256, approvalRequestId })).status).toBe(200);
  expect(ask("anthropic", "https://api.anthropic.com/v1/messages").verdict).toBe("allowed");
}, 600_000);
