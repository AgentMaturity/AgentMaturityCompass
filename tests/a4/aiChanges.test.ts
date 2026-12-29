import { appendFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { handleAllowedAisRoute } from "../../src/api/allowedAisRouter.js";
import { decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { getApprovalInboxItem } from "../../src/approvals/approvalInbox.js";
import { activeUserRecord } from "../../src/auth/authApi.js";
import { getAgentPaths } from "../../src/fleet/paths.js";
import { AIS_FILE } from "../../src/llm/workspaceAis.js";
import type { DestinationRecordV1, DestinationRegistryV1 } from "../../src/residency/types.js";
import { aiChanges, aisSchema, declaredAis, pageList } from "../../src/residency/allowedAis.js";
import { changeKept, keptView } from "../../src/settings/keptSettings.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { trustFolderForTest } from "../helpers/trustFolder.js";
import { a4, requestId } from "./a4Harness.js";
import { aiReviewWorkspace } from "./aiReviewFixture.js";

test("a wider list includes a different place or any different part of the reason, even with removals", () => {
  const basis = { kind: "contract", reference: "Schedule B", reviewedBy: "Lee" };
  const ai = { provider: "openai", jurisdiction: "DE", basis };
  const other = { provider: "openai-responses", jurisdiction: "DE", basis };
  const before = aisSchema.parse([ai, other]);
  expect(aiChanges(before, before.slice().reverse())).toEqual({ added: [], changed: [], removed: [] });
  expect(aiChanges(before, [before[0]!])).toEqual({ added: [], changed: [], removed: ["openai-responses"] });
  for (const change of [{ jurisdiction: "FR" }, { basis: undefined }, { basis: { ...basis, kind: "decision" } },
    { basis: { ...basis, reference: "Schedule C" } }, { basis: { ...basis, reviewedBy: "Ali" } }]) {
    expect(aiChanges(before, aisSchema.parse([{ ...ai, ...change }, { provider: "ollama", jurisdiction: "US" }])))
      .toEqual({ added: ["ollama"], changed: ["openai"], removed: ["openai-responses"] });
  }
});

const whole = { hosts: ["firm.example.org"], pathPrefixes: ["/ai"], port: 8443 };
test("another server, port or path counts as a change even when the place and reason stay the same", () => {
  const row = { provider: "openai", jurisdiction: "US", match: whole } as const;
  expect(aiChanges([row], [{ ...row, match: { ...whole } }]).changed).toEqual([]);
  for (const other of [{ hosts: ["second.example.org"] }, { pathPrefixes: ["/other"] }, { port: 9443 }])
    expect(aiChanges([row], [{ ...row, match: { ...whole, ...other } }]).changed).toEqual(["openai"]);
  expect(aisSchema.safeParse([row]).success).toBe(false);
});

const row = { destinationId: "a4-ai-openai.openai-responses", match: { hosts: ["firm.example.org"] },
  channels: ["provider"], region: { jurisdiction: "US", code: "declared-by-owner" }, transferBasis: null } as const;
const listOf = (...rows: DestinationRecordV1[]): DestinationRegistryV1 => ({ schemaVersion: "amc.residency-destinations/v1",
  profile: { path: ".amc/residency/a4-" + "a".repeat(64) + ".json", storageUrl: "https://workspace.invalid/evidence" },
  destinations: [{ destinationId: "a4-local", match: { hosts: ["workspace.invalid"], pathPrefixes: ["/evidence"] },
    channels: ["storage"], region: { jurisdiction: "US", code: "local-sqlite" }, transferBasis: null }, ...rows],
  rules: [{ ruleId: "a4-local-only", controlId: "L0-DAT-04", appliesTo: { dataClasses: ["customer_financial"], jurisdictions: ["US"] },
    allowedJurisdictions: ["US"], acceptsTransferBasis: false }] });

test("the page recognises one exact address per group and leaves operator settings alone", () => {
  const check = (...rows: DestinationRecordV1[]) => pageList(listOf(...rows));
  expect(check(row)).toBe(true);
  expect(check({ ...row, match: { hosts: ["api.openai.com"] } })).toBe(true);
  expect(check({ ...row, match: { hosts: ["*.example.org"] } })).toBe(false);
  expect(check({ ...row, match: { hosts: ["first.example.org", "second.example.org"] } })).toBe(false);
  expect(check({ ...row, match: { ...row.match, pathPrefixes: ["/v1"] } })).toBe(false);
  expect(check({ ...row, match: whole })).toBe(true);
  for (const match of [{ hosts: whole.hosts, port: 8443 }, { ...whole, hosts: ["127.0.0.1"] }, { ...whole, pathPrefixes: ["/ai", "/other"] }])
    expect(check({ ...row, match }), JSON.stringify(match)).toBe(false);
  // Two companies can answer at one server, each under a path of its own.
  expect(check({ ...row, match: whole }, { ...row, destinationId: "a4-ai-anthropic", match: { ...whole, pathPrefixes: ["/other"] } })).toBe(true);
  expect(check({ ...row, destinationId: "a4-ai-ollama" })).toBe(false);
  expect(check({ ...row, destinationId: "a4-ai-chatgpt" })).toBe(false);
  expect(check({ ...row, destinationId: "a4-ai-openai" },
    { ...row, destinationId: "a4-ai-openai-responses", match: { hosts: ["different.example.org"] } })).toBe(false);
  expect(check(row, { ...row, destinationId: "a4-ai-anthropic" })).toBe(false);
  expect(check({ ...row, region: { ...row.region, jurisdiction: "DE" } })).toBe(false);
});

test("a person reads the address of an AI where it is not the usual one, and after a move the old one too", () => {
  const openai = (match: DestinationRecordV1["match"]) => listOf({ ...row, destinationId: "a4-ai-openai", match });
  const read = (now: DestinationRegistryV1, before?: DestinationRegistryV1) => {
    const [{ address, addressBefore } = {}] = declaredAis(now, false, before);
    return [address, addressBefore];
  };
  const usual = openai({ hosts: ["api.openai.com"] }), firm = openai(whole), plain = openai({ hosts: ["firm.example.org"], pathPrefixes: ["/"], port: 443 });
  expect(read(usual, usual)).toEqual([undefined, undefined]);
  expect(Object.keys(declaredAis(usual, true, usual)[0]!)).not.toContain("address");
  expect(read(firm)).toEqual(["firm.example.org:8443/ai", undefined]);
  expect(read(firm, firm)).toEqual(["firm.example.org:8443/ai", undefined]);
  expect(read(plain, usual)).toEqual(["firm.example.org", "api.openai.com"]);
  expect(read(firm, plain)).toEqual(["firm.example.org:8443/ai", "firm.example.org"]);
  expect(read(usual, firm)).toEqual(["api.openai.com", "firm.example.org:8443/ai"]);
  expect(read(openai({ hosts: ["127.0.0.1"] }), usual)).toEqual(["127.0.0.1", "api.openai.com"]);
  expect(declaredAis(listOf({ ...row, destinationId: "a4-ai-ollama", match: { hosts: ["127.0.0.1"] } }))[0]).not.toHaveProperty("address");
});

describe("an open question about the list", () => {
  afterEach(cleanupGovernanceFixtures);

  test.each([["nothing", 202, "CANCELLED"], ["the proposal", 409, "PENDING"], ["a vote", 409, "PENDING"]])("after its AI moved, with damage to %s: %i, %s", async (damaged, status, left) => {
    const { workspace, alice, bob } = aiReviewWorkspace();
    const list = (body?: object) => a4(workspace, alice, body ? "POST" : "GET", "/api/v1/policy/allowed-ais", body, { local: true,
      router: (path, method, req, res, ctx) => handleAllowedAisRoute(path, method, req, res, { ...ctx, principalId: ctx.nativeTasks?.principalId, browserOwnerId: alice.userId, roles: new Set(["OWNER"]) }) });
    const expectedRegistrySha256 = (await list()).body.data!.registrySha256;
    const ask = (ai: object) => list({ clientRequestId: requestId(), expectedRegistrySha256, ais: [ai] });
    const asked = await ask({ provider: "openai", jurisdiction: "DE", basis: { kind: "contract", reference: "Terms", reviewedBy: "Lee" } });
    const { approvalRequestId } = asked.body.data!.waiting as { approvalRequestId: string };
    const question = () => getApprovalInboxItem({ workspace, agentId: "default", approvalRequestId });
    if (damaged === "the proposal") appendFileSync(join(workspace, ".amc/residency", question().request.intentId + ".json"), "\n");
    if (damaged === "a vote") {
      decideApprovalForIntent({ workspace, approvalId: approvalRequestId, agentId: "default", reviewerAuthentication: "authenticated", decision: "APPROVED",
        mode: "EXECUTE", reason: "Checked", userId: bob.userId, userRoles: ["OWNER"], username: activeUserRecord(workspace, bob.userId)!.username });
      const votes = join(getAgentPaths(workspace, "default").rootDir, "approvals/decisions");
      appendFileSync(join(votes, readdirSync(votes).find(name => name.endsWith(".json"))!), "\n");
    }
    clearAgentMarkersForTest();
    trustFolderForTest(workspace);
    await changeKept({ workspace, ownerId: "owner", checkOwner: () => undefined, confirmed: true, seen: keptView(workspace).files.find(({ file }) => file === AIS_FILE)!.seen,
      values: { "ai.addresses": { openai: "http://127.0.0.1:45678 FIRM_AI_API_KEY" } } });
    const next = await ask({ provider: "ollama", jurisdiction: "US" });
    expect([next.status, next.body.code]).toEqual([status, status === 409 ? "AI_REVIEW_OPEN" : undefined]);
    expect(question().status).toBe(left);
  }, 60_000);
});
