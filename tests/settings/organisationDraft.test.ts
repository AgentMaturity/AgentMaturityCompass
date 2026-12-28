import { expect, test, vi } from "vitest";
import { checkedDraft, draftStart, openedDraft } from "../../src/managed/draftPolicy.js";
import { managedSentence } from "../../src/managed/managedWords.js";
import { organisationView } from "../../src/managed/organisationView.js";
import { installLayer, policyBody } from "../helpers/managedLayer.js";
import { at, PERSON } from "./home.js";
import { ownWorkspace } from "./workspace.js";

vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());
vi.mock("../../src/leaves/leaves.js", async original => ({ ...await original<typeof import("../../src/leaves/leaves.js")>(), connectedAis: () => ["openai"] }));
vi.mock("../../src/mcp/mcpScopes.js", async original => ({
  ...await original<typeof import("../../src/mcp/mcpScopes.js")>(),
  listScopedMcpConfigs: () => ({ entries: [
    { id: "desk", config: { server: { id: "desk", command: "desk", args: ["read"] }, grants: [{ name: "read" }] } },
    { id: "private", config: { server: { id: "private", url: "https://user:password@example.org" } } }
  ] })
}));
ownWorkspace();
const place = () => ({ workspace: at.project, principal: PERSON });

test("a draft omits private addresses and previews local effects without changing the active rules", async () => {
  expect(organisationView()).toMatchObject({ state: "none", message: null, rules: [], policy: null });
  const start = draftStart(place());
  expect(start.left).toEqual(["private"]);
  expect(start.servers).toEqual([{ name: "desk", entry: { command: "desk", args: ["read"] } }]);
  expect(start.tools).toContainEqual({ name: "bash", words: "running commands" });
  const result = await checkedDraft(place(), { ...start.draft, policyId: "acme", floor: {
    tools: { deny: ["bash"] }, extensions: { workspaceMcpServers: false }, models: { allow: [] },
    person: { settings: { "look.theme": "dark", "unknown.option": false }, startSettings: { "ai.web": false } },
    approvalQuorum: { minApprovals: { WRITE_HIGH: 3 } }
  } });
  expect(result.changes.join(" ")).toMatch(/desk/);
  expect(result.changes.join(" ")).toContain("unknown.option");
  expect(result.rules).toContainEqual(expect.objectContaining({ setting: "models.allow", is: "new", words: "No AI may be used." }));
  expect(organisationView().state).toBe("none");
});

test("signed rules advance the sequence and preview removed, changed and unchanged rules separately", async () => {
  const envelope = installLayer({ message: { text: "Use company tools" }, tools: { deny: ["bash"] }, signing: { required: true } });
  expect(organisationView()).toMatchObject({ state: "active", message: { text: "Use company tools", contact: null }, rules: expect.arrayContaining([
    expect.objectContaining({ setting: "tools.deny", words: expect.stringContaining("running commands") })
  ]) });
  const { draft } = draftStart(place());
  expect(openedDraft(JSON.stringify(envelope))).toEqual(draft);
  expect(openedDraft(JSON.stringify(policyBody({})))).toMatchObject({ sequence: 7 });
  const result = await checkedDraft(place(), { ...draft, floor: { message: { text: "Read first" }, signing: { required: true } } });
  expect(result.gone).toContainEqual(expect.objectContaining({ setting: "tools.deny" }));
  expect(result.rules).toContainEqual(expect.objectContaining({ setting: "message.text", is: "changed" }));
  expect(result.rules).toContainEqual(expect.objectContaining({ setting: "signing.required", is: "same" }));
});

test("draft errors identify bad names and entries before the workspace is consulted", async () => {
  expect(() => openedDraft("{")).toThrow(/Choose policy/);
  expect(() => openedDraft(JSON.stringify(policyBody({}, { policyId: "Bad Name" })))).toThrow(/Give the rules a name/);
  await expect(checkedDraft(place(), { policyId: "x", sequence: 1, floor: { tools: { deny: [4] } } })).rejects.toThrow(/entry 1/);
});

test.each<[string, unknown, string]>([
  ["message.contact", "IT", "Ask IT"], ["tools.deny", ["mcp:desk/list"], "list from desk"],
  ["tools.allowOnly", [], "no tool"], ["tools.shellEgress", false, "may not use the network"],
  ["tools.shellEgressHosts", ["example.org"], "example.org"], ["execute.denyClasses", ["DEPLOY"], "going live"],
  ["approvals.requiredClasses", ["FINANCIAL"], "moving money"], ["models.allow", [{ provider: "openai", models: ["mini"] }], "(mini)"],
  ["models.nonModelPaths", [], "only for answers"], ["models.proxyTraffic", "refuse-all", "may not use the web"],
  ["thinking.highest", "low", "think harder"], ["extensions.onlyMcpServers", ["desk"], "only from: desk"],
  ["esign.requireSelectors", ["validation-package", "approval:class:DEPLOY"], "audit and going live"],
  ["residency.rules", ["fr"], "this rule allows: fr"], ["firewall.mode", "block", "stop what"],
  ["sessions.startAuthentication", "full", "all earlier records"], ["person.settings", { unknown: true }, "No setting"],
  ["person.startSettings", { "look.theme": "dark" }, "you can change"], ["person.textForEveryAi", "private", "before anything else"],
  ["requiredHooks", ["before: checker", "after: checker"], "refuse it: checker."],
  ["actionPolicy", { requireRunIntegrityAtLeast: 0.94, minEffectiveQuestionLevels: { Q: 1 } }, "94 percent and a high enough level in one question"],
  ["approvalQuorum", { minApprovals: { DEPLOY: 2 }, requireDistinctUsersFor: ["DEPLOY"], maxTtlMinutes: 1 }, "each yes comes from another person"],
  ["retention.minimumDays", { receipts: 1, logs: 4 }, "receipts for at least a day and logs for at least 4 days"]
])("%s describes the organisation's choice", (name, value, words) => {
  expect(managedSentence(name, value)).toContain(words);
});
