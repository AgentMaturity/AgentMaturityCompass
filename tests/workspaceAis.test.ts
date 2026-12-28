import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { directRoute } from "../src/assurance/directRoute.js";
import { keyPlaceFor } from "../src/llm/companyKeys.js";
import { addressRefusal, agentKeyId, agentKeyName, AIS_FILE, broughtAis, checkedAddress, keyForAgent, keyAtOwnAddress,
  ownAddresses, parseAis, proposedAgentKey, searchOrigin, shownHost } from "../src/llm/workspaceAis.js";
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
  expect(() => parse({ openai: baseUrl })).toThrow(/Name the key/);
  expect(() => parse({ openai: baseUrl + " OPENAI_API_KEY" })).toThrow(/FIRM/);
  expect(() => parse({ openai: baseUrl + " " + key, anthropic: "https://other.org " + key })).toThrow(/belongs/);
});
