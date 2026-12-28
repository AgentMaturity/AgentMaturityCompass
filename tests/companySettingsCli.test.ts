import { beforeEach, expect, test, vi } from "vitest";
import { addressAction, type AddressOptions } from "../src/cli/modelsAddress.js";
import { agentKeyAction, agentsWith, type AgentKeyOptions } from "../src/cli/credentialsAgent.js";
import type { LocalCredentialsService } from "../src/credentials/localCredentialsService.js";

const io = vi.hoisted(() => ({
  change: vi.fn(),
  reset: vi.fn(),
  addresses: vi.fn(),
  place: vi.fn(),
  agents: vi.fn(),
  keep: vi.fn(),
  exists: vi.fn(),
  resolve: vi.fn(),
  close: vi.fn(),
  check: vi.fn()
}));
vi.mock("../src/settings/keptSettings.js", () => ({
  keptView: () => ({
    files: [{ file: ".amc/ais.yaml", seen: "revision" }],
    settings: [
      { id: "ai.addresses", value: { anthropic: "old", openai: "other" } },
      { id: "ai.agent-keys", value: { "shop.anthropic": "old", "art.openai": "kept" } }
    ]
  }),
  changeKept: io.change
}));
vi.mock("../src/settings/kept/ais.js", () => ({ resetAis: io.reset }));
vi.mock("../src/settings/settingsStore.js", () => ({
  SettingsError: class extends Error {
    code = "VAULT_LOCKED";
  }
}));
vi.mock("../src/vault/vaultLockedError.js", () => ({ VAULT_LOCKED_MESSAGE: "Unlock the folder" }));
vi.mock("../src/fleet/paths.js", () => ({ agentExists: io.exists, normalizeAgentId: (name: string) => name.trim() }));
vi.mock("../src/llm/workspaceAis.js", () => ({
  AIS_FILE: ".amc/ais.yaml",
  ownPlace: io.place,
  ownAddresses: io.addresses,
  agentKeys: io.agents,
  keyOptional: () => false,
  checkedAddress: (_: string, url: string) => url,
  checkedKeyName: (name: string) => name,
  addressLine: (url: string, key: string) => [url, key].join(" "),
  agentKeyId: (id: string, provider: string) => id + "." + provider,
  proposedAgentKey: () => "PROPOSED_KEY",
  hostOf: () => "firm.example"
}));
vi.mock("../src/you/aboutYouCompanies.js", () => ({ mainAi: (x: string) => x, aiName: (x: string) => x }));
vi.mock("../src/llm/aiCompanies.js", () => ({ AI_COMPANIES: [{ id: "anthropic", name: "Anthropic", usagePage: "usage.example" }] }));
vi.mock("../src/llm/companyKeys.js", () => ({ keepAgentKey: io.keep, testCompanyKey: io.check }));
vi.mock("../src/llm/companyRequest.js", () => ({
  placedKey: (_: string, provider: string, resolve: (name: string) => unknown) => resolve(provider)
}));
vi.mock("../src/cli-credentials-commands.js", () => ({ openStoreForPerson: () => ({ resolve: io.resolve, close: io.close }) }));
vi.mock("../src/credentials/credentialRef.js", () => ({ credentialRef: (name: string) => name }));

const store = { describe: () => ({ configured: false }) } as unknown as LocalCredentialsService;
const address = (name?: string, options: AddressOptions = {}, url?: string) => addressAction("folder", name, url, options, (x) => x);
const agent = (company?: string, options: AgentKeyOptions = {}, key?: string) =>
  agentKeyAction("folder", store, "shop", company, key, options);
const firm = { provider: "anthropic", baseUrl: "https://firm.example", address: "https://firm.example", keyName: "FIRM_AI_API_KEY" };
beforeEach(() => {
  vi.clearAllMocks();
  io.place.mockReturnValue(null);
  io.addresses.mockReturnValue([]);
  io.agents.mockReturnValue([]);
  io.exists.mockReturnValue(true);
});
test("changing a company address requires a distinct key and informed consent", async () => {
  expect((await address())[0]).toContain("usual address");
  io.addresses.mockReturnValue([firm]);
  expect((await address())[0]).toContain("with the key FIRM_AI_API_KEY");
  const url = "https://new.example";
  await expect(address("anthropic", {}, url)).rejects.toThrow("--key FIRM_AI_ANTHROPIC_API_KEY");
  await expect(address("anthropic", { key: "NEW_KEY" }, url)).rejects.toThrow("can read them");
  expect(io.change).not.toHaveBeenCalled();
  expect((await address("anthropic", { key: "NEW_KEY", yes: true }, url)).join(" ")).toContain("credentials set NEW_KEY");
  expect(io.change).toHaveBeenCalledWith(
    expect.objectContaining({
      seen: "revision",
      confirmed: true,
      values: { "ai.addresses": { openai: "other", anthropic: url + " NEW_KEY" } }
    })
  );
});
test("resetting the file and removing one address have separate confirmations", async () => {
  await expect(address("anthropic", { reset: true, yes: true })).rejects.toThrow("whole file");
  await expect(address(undefined, { reset: true })).rejects.toThrow("--yes");
  await expect(address(undefined, { test: true })).rejects.toThrow("Name the company");
  expect(io.reset).not.toHaveBeenCalled();
  io.place.mockReturnValue(firm);
  expect((await address("anthropic"))[0]).toContain(firm.address);
  await expect(address("anthropic", { remove: true })).rejects.toThrow("--yes");
  expect(io.change).not.toHaveBeenCalled();
  expect((await address("anthropic", { remove: true, yes: true }))[0]).toContain("keeps the key");
  expect(io.change).toHaveBeenCalledWith(expect.objectContaining({ values: { "ai.addresses": { openai: "other" } } }));
  await address(undefined, { reset: true, yes: true });
  expect(io.reset).toHaveBeenCalledWith("folder");
});
test("the key store closes even if the firm's key is missing", async () => {
  io.place.mockReturnValue(firm);
  io.resolve.mockReturnValueOnce(null).mockReturnValueOnce("fixture");
  await expect(address("anthropic", { test: true })).rejects.toThrow("credentials set FIRM_AI_API_KEY");
  expect(io.check).not.toHaveBeenCalled();
  io.check.mockResolvedValue({ reason: "accepted" });
  expect(await address("anthropic", { test: true })).toEqual(["accepted"]);
  expect(io.close).toHaveBeenCalledTimes(2);
});
test("only the named agent changes key, after the key test succeeds", async () => {
  expect((await agent())[0]).toContain("usual key");
  expect((await agent("anthropic"))[1]).toContain("PROPOSED_KEY");
  await expect(agent("unknown")).rejects.toThrow("does not know");
  io.exists.mockReturnValueOnce(false);
  await expect(agent("anthropic", { yes: true }, "OWN_KEY")).rejects.toThrow("agent list");
  await expect(agent("anthropic", {}, "OWN_KEY")).rejects.toThrow("--yes");
  expect(io.keep).not.toHaveBeenCalled();
  io.keep.mockRejectedValueOnce(new Error("refused")).mockResolvedValue({ reason: "accepted", line: "signed" });
  await expect(agent("anthropic", { yes: true }, "OWN_KEY")).rejects.toThrow("refused");
  expect(io.change).not.toHaveBeenCalled();
  expect((await agent("Anthropic", { yes: true }, "OWN_KEY"))[1]).toContain("usage.example");
  expect(io.change).toHaveBeenCalledWith(
    expect.objectContaining({ values: { "ai.agent-keys": { "shop.anthropic": "signed", "art.openai": "kept" } } })
  );
});
test("removing the agent assignment leaves the saved key alone", async () => {
  io.agents.mockReturnValue([{ agentId: "shop", provider: "anthropic", keyName: "STORE_KEY" }]);
  expect(agentsWith("folder", "STORE_KEY")).toBe("shop (anthropic)");
  expect(agentsWith("folder", "OTHER")).toBeNull();
  expect(await agent()).toEqual([expect.stringContaining("credentials set STORE_KEY")]);
  await expect(agent("anthropic", { remove: true })).rejects.toThrow("--yes");
  expect(io.change).not.toHaveBeenCalled();
  expect((await agent("anthropic", { remove: true, yes: true }))[0]).toContain("still saved");
  expect(io.change).toHaveBeenCalledWith(expect.objectContaining({ values: { "ai.agent-keys": { "art.openai": "kept" } } }));
});

test.each([undefined, "anthropic"])("credentials agent names the list for an unknown agent with company %s", async company => {
  io.exists.mockReturnValue(false);
  await expect(agent(company)).rejects.toThrow("AMC does not know an agent shop here. See them: amc agent list");
  expect(io.change).not.toHaveBeenCalled();
});

test("the default agent can name a key for a company", async () => {
  expect(await agentKeyAction("folder", store, "default", undefined, undefined, {})).toEqual([
    "The agent default uses the usual key of each AI company.", "Name one: amc credentials agent default anthropic PROPOSED_KEY"
  ]);
});

test("a key assignment can be read and removed after the agent leaves", async () => {
  io.exists.mockReturnValue(false);
  io.agents.mockReturnValue([{ agentId: "shop", provider: "anthropic", keyName: "SHOP_KEY" }]);
  expect((await agent("anthropic"))[0]).toContain("SHOP_KEY");
  await expect(agent("anthropic", { yes: true }, "NEW_KEY")).rejects.toThrow("agent list");
  expect((await agent("anthropic", { remove: true, yes: true }))[0]).toContain("SHOP_KEY is still saved");
});
