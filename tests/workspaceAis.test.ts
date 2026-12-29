import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import YAML from "yaml";
import { directRoute } from "../src/assurance/directRoute.js";
import { keyPlaceFor } from "../src/llm/companyKeys.js";
import { addressRefusal, agentKeyId, agentKeyName, AIS_FILE, broughtAis, checkedAddress, keyForAgent, keyAtOwnAddress,
  ownAddresses, parseAis, proposedAgentKey, searchOrigin, shownHost } from "../src/llm/workspaceAis.js";
import { signFileWithAuditor } from "../src/org/orgSigner.js";
import { aiDestinations } from "../src/residency/allowedAis.js";
import type { KeptValues } from "../src/settings/kept/keeper.js";
import { changeKept, keptView } from "../src/settings/keptSettings.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";
import { at } from "./settings/home.js";
import { ownWorkspace } from "./settings/workspace.js";

ownWorkspace();
const baseUrl = "https://firm.example.org/ai", key = "FIRM_AI_API_KEY", mine = "FIRM_AI_SHOP_API_KEY";
const agent = { id: "shop", provider: { templateId: "openai", routePrefix: "/", upstreamId: "openai", openaiCompatible: true,
  baseUrl: "https://api.openai.com", auth: { type: "bearer_env" as const, env: "OPENAI_API_KEY" } } };

test("a signed route binds a separate agent key to its company address", async () => {
  const workspace = at.project;
  trustFolderForTest(workspace);
  expect(directRoute(workspace, agent, undefined).keyName).toBe("OPENAI_API_KEY");
  expect(() => directRoute(workspace, { ...agent, provider: { ...agent.provider, baseUrl } }, undefined)).toThrow(/goes only/);
  expect(proposedAgentKey("openai", "shop", true)).toBe(mine);
  expect(proposedAgentKey("openai", "shop", false)).toBe("AGENT_SHOP_OPENAI_API_KEY");
  expect(agentKeyId("shop", "openai-responses")).toBe("shop/openai");
  await changeKept({ workspace, ownerId: "owner", checkOwner: () => undefined, confirmed: true,
    seen: keptView(workspace).files.find(file => file.file === AIS_FILE)!.seen,
    values: { "ai.addresses": { openai: baseUrl + " " + key }, "ai.agent-keys": { "shop/openai": mine + " " + baseUrl } } });
  expect(broughtAis(workspace)?.hosts).toEqual(["firm.example.org"]);
  expect(shownHost(workspace, "openai-responses")).toBe("firm.example.org");
  expect(ownAddresses(workspace)).toMatchObject([{ address: baseUrl, keyName: key }]);
  expect(keyPlaceFor(workspace, "openai", baseUrl).keyName).toBe(key);
  expect(() => keyPlaceFor(workspace, "openai", "https://other.org")).toThrow(/changed/);
  expect(keyAtOwnAddress({ baseUrl, keyName: key, own: true })).toContain(key);
  expect(directRoute(workspace, agent, undefined)).toEqual({ baseUrl, keyName: mine, company: "openai" });
  expect(() => directRoute(workspace, agent, "https://other.org")).toThrow(/only/);
  expect(directRoute(workspace, { ...agent, id: "other" }, undefined).keyName).toBe(key);
  const borrowed = { ...agent, id: "other", provider: { ...agent.provider, auth: { type: "bearer_env" as const, env: key } } };
  expect(() => directRoute(workspace, borrowed, "https://other.org")).toThrow(/belongs/);
  const route = { providerId: "openai-responses", baseUrl, credentialRef: key };
  expect(keyForAgent(workspace, "shop", route)).toBe(mine);
  expect(() => keyForAgent(workspace, "other", { ...route, credentialRef: mine })).toThrow(/belongs/);
  expect(() => keyForAgent(workspace, "shop", { ...route, credentialRef: "OTHER" })).toThrow(/uses only/);
  expect(agentKeyName(workspace, "openai", "shop", "https://other.org")).toBeNull();
  expect(addressRefusal(workspace, "openai", new URL(baseUrl + "/v1/models"))).toBeNull();
  expect(addressRefusal(workspace, "openai", new URL(baseUrl + "2"))).toBe("ai_has_another_address");
  writeFileSync(join(workspace, AIS_FILE), "changed");
  expect(addressRefusal(workspace, "openai", new URL(baseUrl))).toBe("ai_addresses_unverifiable");
  expect(broughtAis(workspace)).toBeNull();
});

test("only a local service may use HTTP and each key belongs to one destination", () => {
  expect(checkedAddress("openai", baseUrl + "/v1/")).toBe(baseUrl);
  for (const url of ["bad", "http://example.org", "https://user@example.org", "https://api.openai.com"]) {
    expect(() => checkedAddress("openai", url)).toThrow();
  }
  expect(() => checkedAddress("gemini", baseUrl)).toThrow(/without a path/);
  expect(() => checkedAddress("ollama", baseUrl)).toThrow(/this computer/);
  expect(() => searchOrigin("example.org")).toThrow(/address/);
  expect(() => searchOrigin("http://example.org")).toThrow(/https/);
  const parse = (addresses: Record<string, string>) => parseAis(Buffer.from(JSON.stringify({ ais: { version: 1, addresses } })));
  // A name or a password in an address is refused, typed or in the file, and the answer repeats neither.
  for (const refused of [() => checkedAddress("openai", "https://user@example.org"), () => parse({ openai: "https://user@example.org " + key })])
    expect(refused).toThrow(/^Leave out names, passwords, question marks and # signs\. A key has a place of its own\.$/);
  expect(() => parse({ openai: baseUrl })).toThrow(/Name the key/);
  expect(() => parse({ openai: baseUrl + " OPENAI_API_KEY" })).toThrow(/FIRM/);
  expect(() => parse({ openai: baseUrl + " " + key, anthropic: "https://other.org " + key })).toThrow(/belongs/);
});

test("AMC takes only an address that also fits on the list of allowed AIs", () => {
  const typed = (address: string) => () => checkedAddress("openai", address);
  for (const [address, words] of [["https://ai_gate.example.org", /The sign _ cannot stand/], ["https://ai.example.org.", /dot at the end/],
    ["https://*.example.org", /star/], ["https://-ai.example.org", /begins and ends/], ["https://ai..example.org", /begins and ends/],
    [`https://${"long.".repeat(51)}org`, /253/], ["https://ai.example.org/a%2Fb", /%2F/], ["https://ai.example.org//b", /one slash/],
    ["https://ai.example.org/k/AKIAIOSFODNN7EXAMPLE", /seems to hold a key/]] as const)
    expect(typed(address), address).toThrow(words);
  for (const [address, kept] of [["https://AI-1.Example.org:8443/a_b/", "https://ai-1.example.org:8443/a_b"], ["https://b\u00fccher.example.org", "https://xn--bcher-kva.example.org"],
    ["https://10.0.0.5:8443", "https://10.0.0.5:8443"], ["https://[2001:db8::1]", "https://[2001:db8::1]"], ["https://gate", "https://gate"],
    ["https://ai.example.org/v1/0123456789abcdef0123456789abcdef/gate/openai", "https://ai.example.org/v1/0123456789abcdef0123456789abcdef/gate/openai"]] as const)
    expect(typed(address)(), address).toBe(kept);
});

test("a saved address that does not fit on the list stays in force and does not hold up another change", async () => {
  const workspace = at.project, file = join(workspace, AIS_FILE), old = `https://ai_gate.example.org ${key}`;
  trustFolderForTest(workspace);
  writeFileSync(file, YAML.stringify({ ais: { version: 1, addresses: { openai: old } } }));
  signFileWithAuditor(workspace, file);
  const change = (values: KeptValues, confirmed = true) => changeKept({ workspace, ownerId: "owner", checkOwner: () => undefined, confirmed, values,
    seen: keptView(workspace).files.find(one => one.file === AIS_FILE)!.seen });
  expect(ownAddresses(workspace)).toMatchObject([{ address: "https://ai_gate.example.org" }]);
  await change({ "web.open-pages": true });
  await change({ "ai.addresses": { openai: old, anthropic: `https://firm.example.org ${mine}` } });
  const before = readFileSync(file, "utf8");
  // The sentence comes before the question whether the owner wants a less strict AMC.
  await expect(change({ "ai.addresses": { openai: old, anthropic: `https://ai_two.example.org ${mine}` } }, false)).rejects.toThrow(/The sign _ .* Nothing changed\./);
  await expect(change({ "ai.agent-keys": { "shop/openai": `FIRM_AI_TWO_API_KEY https://ai_three.example.org` } })).rejects.toThrow(/The sign _/);
  expect(readFileSync(file, "utf8")).toBe(before);
  expect(() => aiDestinations([{ provider: "openai", jurisdiction: "US" }], "US", [], workspace)).toThrow(/address of OpenAI.*The sign _/);
});
