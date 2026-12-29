import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { registerApprovalCliCommands } from "../../src/approvals/approvalCliCommands.js";
import { listApprovalRequests } from "../../src/approvals/approvalChainStore.js";
import { decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { waitingList } from "../../src/approvals/waitingList.js";
import { approvalCallFor } from "../../src/evidence/sessionAudit.js";
import YAML from "yaml";
import { aiDestinations, aisSchema } from "../../src/residency/allowedAis.js";
import { afterEach, expect, test, vi } from "vitest";
import { AIS_FILE } from "../../src/llm/workspaceAis.js";
import { changeKept, keptView } from "../../src/settings/keptSettings.js";
import * as trust from "../../src/security/workspaceTrust.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { trustFolderForTest } from "../helpers/trustFolder.js";
import { aiReviewWorkspace } from "./aiReviewFixture.js";
import { AI_RULE_WORDS, residencyRouteWords } from "../../src/residency/admissionWords.js";
import { checkEgress, compareProvider, EgressBlocked } from "../../src/residency/checkEgress.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { activeUserRecord, createSession } from "../../src/auth/authApi.js";
import { canonicalize } from "../../src/utils/json.js";
import { nativeCsrfTokenForSession, NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE } from "../../src/studio/nativeAdmission.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { handleNativeTasksRoute } from "../../src/api/nativeTasksRouter.js";
import { handleAllowedAisRoute } from "../../src/api/allowedAisRouter.js";
import { destinationRegistryPath, initDestinationRegistry, loadDestinationRegistrySnapshot } from "../../src/residency/destinationRegistry.js";
import { a4, aspireAnswers, requestId } from "./a4Harness.js";
import { ADAPT_ANSWERS, ASSEMBLE_ANSWERS, Journey } from "./a4Journey.js";

afterEach(() => {
  vi.unstubAllEnvs();
  cleanupGovernanceFixtures();
});
const path = "/stages/adapt/storage";
const anthropic = { provider: "anthropic", jurisdiction: "US" };
const local = { provider: "ollama", jurisdiction: "US" };
const studio = { provider: "lmstudio", jurisdiction: "US" } as const;
const studioUrl = "http://127.0.0.1:45678";

async function addresses(workspace: string, values: Record<string, string>) {
  clearAgentMarkersForTest();
  trustFolderForTest(workspace);
  await changeKept({ workspace, ownerId: "owner", checkOwner: () => undefined, confirmed: true,
    seen: keptView(workspace).files.find(file => file.file === AIS_FILE)!.seen, values: { "ai.addresses": values } });
}

const ownerList = (workspace: string, alice: { userId: string }) =>
  (body?: object) => a4(workspace, alice, body ? "POST" : "GET", "/api/v1/policy/allowed-ais", body, { local: true,
    router: (p, m, req, res, ctx) => handleAllowedAisRoute(p, m, req, res, { ...ctx, principalId: ctx.nativeTasks?.principalId,
      browserOwnerId: alice.userId, roles: new Set(["OWNER"]) }) });

test("an owner renews a moved AI at its new host with two other people's approval", async () => {
  const { workspace, alice, bob, owner } = aiReviewWorkspace([studio]);
  const rules = ownerList(workspace, alice);
  const ask = (url: string) => checkEgress({ workspace, channel: "provider", providerId: "lmstudio", url: url + "/v1/chat/completions" });
  const first = (await rules()).body.data!;
  expect(first).toMatchObject({ state: "ready", canChange: true, ais: [{ onThisComputer: true }] });
  expect(ask("http://127.0.0.1:1234").verdict).toBe("allowed");
  await addresses(workspace, { lmstudio: studioUrl });
  expect(ask(studioUrl).verdict).toBe("allowed");
  expect(() => ask("http://127.0.0.1:1234")).toThrow(EgressBlocked);
  const moved = "http://127.0.0.2:45678", expectedRegistrySha256 = first.registrySha256;
  await addresses(workspace, { lmstudio: moved });
  expect(() => ask(moved)).toThrow(EgressBlocked);
  expect(() => ask(studioUrl)).toThrow(EgressBlocked);
  const message = "LM Studio has a different address from the one on the list. An owner can renew the list.";
  expect((await rules()).body.data).toMatchObject({ state: "ready", canChange: true, registrySha256: expectedRegistrySha256,
    ais: [{ provider: "lmstudio", addressChange: message }], choices: [{ provider: "lmstudio", allowed: false }] });
  const options = await a4(workspace, alice, "GET", "/api/v1/native-tasks/options", undefined, { local: true, router: handleNativeTasksRoute });
  expect(options.body.data!.providers).toContainEqual(expect.objectContaining({ id: "lmstudio", refused: "rules", addressChange: message }));
  const proposal = await rules({ clientRequestId: requestId(), expectedRegistrySha256, ais: [studio], addresses: { lmstudio: "127.0.0.2" } });
  expect(proposal.status).toBe(202);
  const { approvalRequestId } = proposal.body.data!.waiting as { approvalRequestId: string };
  expect(() => ask(moved)).toThrow(EgressBlocked);
  for (const { userId } of [bob, owner]) decideApprovalForIntent({ workspace, approvalId: approvalRequestId,
    agentId: "default", reviewerAuthentication: "authenticated", decision: "APPROVED", mode: "EXECUTE", reason: "Checked the address",
    userId, userRoles: ["OWNER"], username: activeUserRecord(workspace, userId)!.username });
  const use = () => rules({ clientRequestId: requestId(), expectedRegistrySha256, approvalRequestId });
  await addresses(workspace, { lmstudio: "http://127.0.0.3:45678" });
  expect((await use()).body.code).toBe("AI_LIST_CHANGED");
  await addresses(workspace, { lmstudio: moved });
  expect((await use()).status).toBe(200);
  expect(ask(moved).verdict).toBe("allowed");
  await addresses(workspace, { lmstudio: studioUrl });
  expect(() => ask(studioUrl)).toThrow(EgressBlocked);
  expect((await rules()).body.data).toMatchObject({ state: "ready", canChange: true, ais: [{ addressChange: message }] });
  const expected = (await rules()).body.data!.registrySha256;
  const renew = (lmstudio: string) => rules({ clientRequestId: requestId(), expectedRegistrySha256: expected, ais: [studio], addresses: { lmstudio } });
  expect((await renew("127.0.0.1")).status).toBe(202);
  await addresses(workspace, { lmstudio: "http://127.0.0.3:45678" });
  expect((await renew("127.0.0.1")).body.code).toBe("AI_LIST_CHANGED");
  expect((await renew("127.0.0.3")).body.data?.waiting).toMatchObject({ status: "PENDING", yes: 0, needed: 2 });
}, 120_000);

test("an AI moved back to this computer needs fresh answers and two new votes", async () => {
  const { workspace, alice } = aiReviewWorkspace();
  const rules = ownerList(workspace, alice);
  const expectedRegistrySha256 = (await rules()).body.data!.registrySha256;
  const propose = (ai: object, named?: object) => rules({ clientRequestId: requestId(), expectedRegistrySha256, ais: [ai], addresses: named });
  const remote = await propose({ provider: "openai", jurisdiction: "DE", basis: { kind: "contract", reference: "Terms", reviewedBy: "Lee" } });
  expect(remote.status).toBe(202);
  const pending = remote.body.data!.waiting as { approvalRequestId: string };
  await addresses(workspace, { openai: studioUrl + " FIRM_AI_API_KEY" });
  expect((await rules()).body.data!.waiting).toBeNull();
  const fresh = await propose({ provider: "openai", jurisdiction: "US" }, { openai: "127.0.0.1" });
  expect(fresh.status).toBe(202);
  expect(fresh.body.data!.waiting).toMatchObject({ status: "PENDING", yes: 0, needed: 2,
    approvalRequestId: expect.not.stringMatching(pending.approvalRequestId), ais: [{ onThisComputer: true, place: "US" }] });
  expect(compareProvider(workspace, "openai")).toBe(false);
}, 60_000);

const terms = { kind: "contract", reference: "Contract 7", reviewedBy: "Lee" } as const;
const renewal = "OpenAI has a different address from the one on the list. An owner can renew the list.";
/** What `amc approvals show` prints: to anybody, or with a sign-in to this person. */
async function shownInTerminal(workspace: string, id: string, who?: { userId: string }): Promise<string> {
  const file = join(workspace, "reviewer.session"), log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const cwd = vi.spyOn(process, "cwd").mockReturnValue(workspace);
  if (who) writeFileSync(file, createSession({ workspace, user: activeUserRecord(workspace, who.userId)! }).token, { mode: 0o600 });
  const program = new Command();
  registerApprovalCliCommands(program);
  try {
    await program.parseAsync(["approvals", "show", id, "--agent", "default", ...(who ? ["--session-token-file", file] : [])], { from: "user" });
    return String(log.mock.calls.at(-1)?.[0]);
  } finally { log.mockRestore(); cwd.mockRestore(); }
}
/** The owner asks for this list at these addresses, two others say yes, and the owner uses it. Gives back what the two read before. */
async function allowed({ workspace, bob, owner }: ReturnType<typeof aiReviewWorkspace>, rules: ReturnType<typeof ownerList>, ais: object[],
  named?: Record<string, string>, before?: (id: string) => Promise<void>, agreed?: (use: () => ReturnType<typeof rules>) => Promise<void>) {
  const expectedRegistrySha256 = (await rules()).body.data!.registrySha256;
  const asked = await rules({ clientRequestId: requestId(), expectedRegistrySha256, ais, addresses: named });
  expect(asked.status, String(asked.body.error)).toBe(202);
  const waiting = asked.body.data!.waiting as { approvalRequestId: string; ais: object[] }, { approvalRequestId } = waiting;
  const call = approvalCallFor(workspace, listApprovalRequests({ workspace, agentId: "default" })
    .find(row => row.approvalRequestId === approvalRequestId)!, "PENDING") as { title: string; aiReview: string };
  await before?.(approvalRequestId);
  for (const { userId } of [bob, owner]) decideApprovalForIntent({ workspace, approvalId: approvalRequestId,
    agentId: "default", reviewerAuthentication: "authenticated", decision: "APPROVED", mode: "EXECUTE", reason: "Checked the address",
    userId, userRoles: ["OWNER"], username: activeUserRecord(workspace, userId)!.username });
  const use = () => rules({ clientRequestId: requestId(), expectedRegistrySha256, approvalRequestId });
  await agreed?.(use);
  expect((await use()).status).toBe(200);
  return { title: call.title, paper: JSON.parse(call.aiReview).paper as { ais: Record<string, unknown>[] }, waiting: waiting.ais };
}
const records = (workspace: string) => readFileSync(join(workspace, ".amc/studio/audit/human.log"), "utf8").split("\n")
  .filter(line => line.includes("ALLOWED_AIS_REQUESTED"));

test("two people allow an AI elsewhere at one exact address, and another server, port or path needs them again", async () => {
  const people = aiReviewWorkspace(), { workspace, alice } = people;
  const rules = ownerList(workspace, alice), openai = { provider: "openai", jurisdiction: "DE", basis: terms };
  const at = (address: string) => addresses(workspace, { openai: "https://" + address + " FIRM_AI_API_KEY" });
  const ask = (address: string) => checkEgress({ workspace, channel: "provider", providerId: "openai", url: "https://" + address + "/v1/chat/completions" });
  const bonn = "ai.example.org:8443/bonn", dallas = "ai.example.org:8443/dallas";
  await at(bonn);
  const first = await allowed(people, rules, [openai], { openai: bonn });
  expect(first.title).toBe("Allow OpenAI at " + bonn + " for every agent here");
  for (const read of [first.paper.ais, first.waiting]) expect(read).toEqual([expect.objectContaining({ name: "OpenAI", address: bonn })]);
  expect(first.paper.ais[0]).not.toHaveProperty("addressBefore");
  expect(ask(bonn).verdict).toBe("allowed");
  for (const other of ["ai.example.org:9443/bonn", dallas, "other.example.org:8443/bonn"]) {
    await at(other);
    expect(() => ask(other), other).toThrow(EgressBlocked);
    expect((await rules()).body.data, other).toMatchObject({ ais: [{ address: bonn, addressChange: renewal }],
      choices: [{ provider: "openai", allowed: false, address: other, addressBefore: bonn }] });
  }
  await at(bonn);
  expect(ask(bonn).verdict).toBe("allowed");
  await at(dallas);
  const change = "Change where OpenAI may answer: OpenAI at " + dallas + " instead of " + bonn;
  const second = await allowed(people, rules, [openai], { openai: dallas }, async id => {
    // The question in the terminal takes its words from this list.
    expect(waitingList(workspace).items).toContainEqual(expect.objectContaining({ id, toolName: "residency.allowed-ais", summary: change }));
    expect(await shownInTerminal(workspace, id)).not.toContain("example.org");
    const { call } = JSON.parse(await shownInTerminal(workspace, id, people.bob));
    expect(call.title).toContain("OpenAI at " + dallas + " instead of " + bonn);
    expect(JSON.parse(call.aiReview).paper.ais[0]).toMatchObject({ address: dallas, addressBefore: bonn, reviewedBy: "Lee" });
  }, async use => {
    for (const other of ["ai.example.org:8443/essen", "ai.example.org:9443/dallas"]) {
      await at(other);
      expect((await use()).body.code, other).toBe("AI_LIST_CHANGED");
    }
    await at(dallas);
  });
  expect(second.title).toBe(change);
  for (const read of [second.paper.ais, second.waiting]) expect(read).toEqual([expect.objectContaining({ address: dallas, addressBefore: bonn })]);
  expect(ask(dallas).verdict).toBe("allowed");
  expect(records(workspace).at(-1)).toContain(`"address":"${dallas}","addressBefore":"${bonn}"`);
}, 120_000);

test("the yes of an owner counts for the addresses that the page named, and for no other", async () => {
  const openai = { provider: "openai", jurisdiction: "US" } as const, { workspace, alice } = aiReviewWorkspace([openai], false);
  const rules = ownerList(workspace, alice), at = (address: string) => addresses(workspace, { openai: "https://" + address + " FIRM_AI_API_KEY" });
  const read = async () => (await rules()).body.data as { registrySha256: string; choices: { provider: string; address?: string }[] };
  const save = (expectedRegistrySha256: string, named?: object) => rules({ clientRequestId: requestId(), expectedRegistrySha256, ais: [openai], addresses: named });
  let page = await read();
  const { registrySha256 } = page, refused = { status: 409, body: { code: "AI_LIST_CHANGED" } };
  for (const moved of ["ai.example.org:8443/bonn", "ai.example.org:9443/bonn", "ai.example.org:9443/dallas", "other.example.org:9443/dallas"]) {
    await at(moved);
    for (const named of [undefined, { openai: page.choices[0]!.address }]) expect(await save(registrySha256, named), moved).toMatchObject(refused);
    page = await read();
    expect(page, moved).toMatchObject({ registrySha256, choices: [{ address: moved, addressBefore: "api.openai.com" }] });
  }
  expect(await save(registrySha256, { openai: page.choices[0]!.address })).toMatchObject({ status: 200,
    body: { data: { waiting: null, ais: [{ provider: "openai", address: "other.example.org:9443/dallas" }] } } });
  expect(records(workspace)).toHaveLength(1);
}, 60_000);

test("a signed list that names only the server of an AI elsewhere needs a renewal", async () => {
  const { workspace, alice } = aiReviewWorkspace([{ provider: "openai", jurisdiction: "US" }]);
  await addresses(workspace, { openai: "https://firm.example.org/ai FIRM_AI_API_KEY" });
  const signed = loadDestinationRegistrySnapshot(workspace);
  if (signed.state !== "verified") throw new Error("missing list");
  initDestinationRegistry(workspace, { ...signed.registry, destinations: signed.registry.destinations.map(row =>
    row.destinationId === "a4-ai-openai" ? { ...row, match: { hosts: ["firm.example.org"] } } : row) });
  expect(() => checkEgress({ workspace, channel: "provider", providerId: "openai", url: "https://firm.example.org/ai/v1/chat/completions" })).toThrow(EgressBlocked);
  expect((await ownerList(workspace, alice)()).body.data).toMatchObject({ state: "ready", canChange: true,
    ais: [{ provider: "openai", addressChange: renewal }], choices: [{ provider: "openai", allowed: false }] });
}, 60_000);

test("two companies at one server each keep a place, also where one address lies below the other", async () => {
  const { workspace } = aiReviewWorkspace();
  await addresses(workspace, { openai: "https://gate.example.org FIRM_AI_API_KEY", anthropic: "https://gate.example.org/claude FIRM_AI_CLAUDE_API_KEY" });
  const signed = loadDestinationRegistrySnapshot(workspace);
  if (signed.state !== "verified") throw new Error("missing list");
  initDestinationRegistry(workspace, { ...signed.registry, rules: signed.registry.rules.map(rule => ({ ...rule, acceptsTransferBasis: true })),
    destinations: [...signed.registry.destinations, ...aiDestinations([{ provider: "openai", jurisdiction: "US" },
      { provider: "anthropic", jurisdiction: "DE", basis: terms }], "US", [], workspace)] });
  const ask = (providerId: string, path: string) => checkEgress({ workspace, channel: "provider", providerId, url: "https://gate.example.org" + path });
  expect(ask("openai", "/v1/chat/completions")).toMatchObject({ verdict: "allowed", destinationId: "a4-ai-openai" });
  expect(ask("anthropic", "/claude/v1/messages")).toMatchObject({ verdict: "allowed", destinationId: "a4-ai-anthropic" });
  expect(() => ask("anthropic", "/v1/messages")).toThrow(EgressBlocked);
  for (const path of ["/v1/responses", "/claude/v1/responses"]) expect(() => ask("openai-responses", path), path).toThrow(EgressBlocked);
}, 60_000);

test("usual addresses leave no word on the list, in the request or in the record", async () => {
  const people = aiReviewWorkspace(), { workspace, alice } = people;
  const ais = aisSchema.parse([{ provider: "openai", jurisdiction: "DE", basis: terms }, local]);
  expect(YAML.stringify(aiDestinations(ais, "US", [], workspace)[0]!.match)).toBe("hosts:\n  - api.openai.com\n");
  const { title, paper } = await allowed(people, ownerList(workspace, alice), ais);
  expect(title).toBe("Allow OpenAI, Ollama for every agent here");
  // The exact words that two people signed before addresses stood here.
  expect(canonicalize(paper)).toBe('{"added":["openai","ollama"],"ais":[{"basisKind":"contract","id":"a4-ai-openai","name":"OpenAI","onThisComputer":false,"place":"DE",'
    + '"provider":"openai","reference":"Contract 7","reviewedBy":"Lee"},{"basisKind":null,"id":"a4-ai-ollama","name":"Ollama","onThisComputer":true,"place":"US",'
    + '"provider":"ollama"}],"changed":[],"deviceModel":null,"place":"US","practice":false,"removed":[],"removedNames":[],"title":"Allow OpenAI, Ollama for every agent here"}');
  for (const record of records(workspace)) expect(record).not.toContain("address");
}, 60_000);

test("a signed list needs trusted, readable workspace addresses before a real AI can answer", async () => {
  const { workspace, alice } = aiReviewWorkspace([studio]);
  const rules = ownerList(workspace, alice);
  await addresses(workspace, { lmstudio: studioUrl });
  const ask = () => checkEgress({ workspace, channel: "provider", providerId: "lmstudio", url: studioUrl + "/v1/chat/completions" });
  vi.stubEnv("AMC_TRUST_WORKSPACE", "");
  const verdict = vi.spyOn(trust, "workspaceTrustVerdict").mockReturnValue({ state: "refused", reason: "Folder not trusted" });
  try {
    expect(ask).toThrow(/ai_addresses_untrusted/);
    expect(compareProvider(workspace, "lmstudio")).toBe(false);
    expect((await rules()).body.data).toMatchObject({ state: "held", canChange: false });
  } finally { verdict.mockRestore(); }
  writeFileSync(join(workspace, AIS_FILE), "changed");
  expect(ask).toThrow(/ai_addresses_unverifiable/);
  expect(compareProvider(workspace, "lmstudio")).toBe(false);
  const held = (await rules()).body.data!;
  expect(held).toMatchObject({ state: "held", canChange: false });
  expect((await rules({ clientRequestId: requestId(), expectedRegistrySha256: held.registrySha256, ais: [] })).status).toBe(409);
}, 60_000);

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
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-ai-list-")));
  const rows = aisSchema.parse(["openai-responses", "openai"].map(provider => ({ provider, jurisdiction: "US" })));
  expect(aiDestinations(rows, "US", [], workspace)).toMatchObject([{ destinationId: "a4-ai-openai.openai-responses" }]);
  expect(() => aiDestinations([rows[0]!, { ...rows[1]!, jurisdiction: "CA",
    basis: { kind: "contract", reference: "Agreement", reviewedBy: "Lee" } }], "US", [], workspace)).toThrow("share an address");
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
  await addresses(workspace, { lmstudio: studioUrl, openai: "https://firm.example.org/ai FIRM_AI_API_KEY" });
  const remote = { provider: "openai", jurisdiction: "DE", basis: { kind: "contract", reference: "Terms", reviewedBy: "Lee" } };
  const input = { action: "inspect", jurisdiction: "US", allowOfflineProbe: true, ais: [anthropic, local, studio, remote] };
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
  expect((await j.p.post(alice, path, { ...input, ais: [{ provider: "openai" }] })).status).toBe(400);
  expect((await j.p.post(alice, path, { ...input, ais: [{ ...remote, basis: undefined }] })).body.code).toBe("A4_AI_BASIS_REQUIRED");
  const review = await j.p.ok(alice, path, input), firm = "firm.example.org/ai";
  expect(review.body.data!.ais).toEqual(expect.arrayContaining([{ provider: "openai", jurisdiction: "DE", basisKind: "contract", address: firm },
    { provider: "anthropic", jurisdiction: "US", basisKind: null }]));
  await j.p.ok(alice, path, { ...input, action: "prepare", reviewDigest: review.body.data!.reviewDigest, confirmLocalStorage: true });
  expect(readFileSync(join(workspace, ".amc/studio/audit/human.log"), "utf8")).toContain(`"address":"${firm}"`);
  expect((await j.p.post(alice, "/stages/adapt/effects/a4.adapt.activate_plan/open",
    { gateId: gate.gateId, expectedRegistrySha256: "0".repeat(64) })).body.code).toBe("A4_STORAGE_CHANGED");
  await j.openEffect("adapt", "completion", gate);
  const voting = (await j.p.get(j.t.bob)).body.data!.planStorage;
  expect(voting).toMatchObject({ matchesReview: true, ais: expect.arrayContaining([expect.objectContaining({ provider: "openai", reference: "Terms", address: firm })]),
    destinations: expect.arrayContaining([expect.objectContaining({ id: "a4-ai-openai", hosts: ["firm.example.org"], pathPrefixes: ["/ai"], port: 443 })]) });
  const before = (await rules(alice)).body.data!;
  expect(before).toMatchObject({ state: "ready", place: "US", canChange: true });
  expect(before.choices).toContainEqual(expect.objectContaining({ provider: "openai", onThisComputer: false }));
  expect(before.choices).toContainEqual(expect.objectContaining({ provider: "lmstudio", onThisComputer: true }));
  const signed = loadDestinationRegistrySnapshot(workspace);
  if (signed.state !== "verified") throw new Error("missing signed list");
  expect(signed.registry.destinations.find(row => row.destinationId === "a4-ai-openai")?.match.hosts).toEqual(["firm.example.org"]);
  const remove = { expectedRegistrySha256: before.registrySha256, ais: [local], clientRequestId: requestId() };
  expect((await rules(alice, remove)).body.code).toBe("AI_REVIEW_OPEN");
  expect((await j.complete("adapt", gate)).status).toBeLessThan(300);
  expect(compareProvider(workspace, "anthropic")).toBe(true);
  expect(compareProvider(workspace, "openai")).toBe(true);
  expect(compareProvider(workspace, "openai-responses")).toBe(false);
  const options = await a4(workspace, alice, "GET", "/api/v1/native-tasks/options", undefined, { local: true, router: handleNativeTasksRoute });
  const providers = options.body.data!.providers as { id: string; refused?: string }[];
  expect(providers.find(p => p.id === "openai-responses")?.refused).toBe("rules");
  for (const id of ["anthropic", "ollama", "stub", "lmstudio", "openai"]) expect(providers.find(p => p.id === id)).not.toHaveProperty("refused");
  expect(residencyRouteWords("provider", "destination_unregistered", "destination_unregistered", workspace)).toBe(AI_RULE_WORDS);
  const ask = (providerId: string, url: string) => checkEgress({ workspace, channel: "provider", providerId, url });
  expect(ask("anthropic", "https://api.anthropic.com/v1/messages").verdict).toBe("allowed");
  expect(ask("ollama", "http://127.0.0.1:11434/api/chat").verdict).toBe("allowed");
  expect(ask("lmstudio", studioUrl + "/v1/chat/completions").verdict).toBe("allowed");
  expect(() => ask("ollama", studioUrl + "/api/chat")).toThrow(EgressBlocked);
  expect(() => ask("lmstudio", "http://127.0.0.1:11434/v1/chat/completions")).toThrow(EgressBlocked);
  expect(ask("openai", "https://firm.example.org/ai/v1/chat/completions").verdict).toBe("allowed");
  expect(() => ask("openai", "https://firm.example.org/other/v1/chat/completions")).toThrow(EgressBlocked);
  expect(() => ask("openai-responses", "https://firm.example.org/ai/v1/responses")).toThrow(EgressBlocked);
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
  expect(compareProvider(workspace, "openai")).toBe(false);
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
