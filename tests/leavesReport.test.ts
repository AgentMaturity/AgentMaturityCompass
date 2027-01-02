import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { connectedAis, waysOut } from "../src/leaves/leaves.js";
import { wentOut } from "../src/leaves/wentOut.js";
import { registerLeavesCommands } from "../src/cli-leaves-commands.js";

const io = vi.hoisted(() => ({
  rows: vi.fn(),
  limit: vi.fn(),
  tools: vi.fn(),
  own: vi.fn(),
  store: vi.fn(),
  close: vi.fn(),
  describe: vi.fn(),
  mcp: vi.fn(),
  proxy: vi.fn(),
  read: vi.fn(),
  trust: vi.fn(),
  database: vi.fn()
}));
vi.mock("../src/claims/evidenceProvenance.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/claims/evidenceProvenance.js")>(),
  eventMeta: (row: unknown) => row }));
vi.mock("../src/observability/usageReport.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/observability/usageReport.js")>(),
  readVerifiedNativeRows: io.rows }));
vi.mock("../src/sandbox/egress/reachedList.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/sandbox/egress/reachedList.js")>(),
  siteOfRow: (_: unknown, row: unknown) => row }));
vi.mock("../src/you/aboutYouCompanies.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/you/aboutYouCompanies.js")>(),
  aiName: (ai: string) => ai,
  aiCompanies: () => [{ name: "Company", ais: ["cloud"] }]
}));
vi.mock("../src/llm/studioProviders.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/llm/studioProviders.js")>(),
  STUDIO_LOCAL_PROVIDERS: ["ollama"] }));
vi.mock("../src/llm/workspaceAis.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/llm/workspaceAis.js")>(),
  usualBase: () => "https://usual.example",
  ownAddresses: io.own,
  agentKeys: () => [{ provider: "cloud", keyName: "SPECIAL" }],
  placeOf: (providerWorkspace: string, id: string) => providerWorkspace && { own: false, keyName: id },
  readAis: io.read,
  AIS_BROKEN: "broken",
  AIS_UNTRUSTED: "untrusted",
  AisUntrusted: class extends Error {}
}));
vi.mock("../src/acp/client/hostsConfig.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/acp/client/hostsConfig.js")>(),
  loadVerifiedHosts: () => ({ ok: true, config: { hosts: { delegates: [{ id: "editor" }] } } })
}));
vi.mock("../src/credentials/localCredentialsService.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/credentials/localCredentialsService.js")>(),
  LocalCredentialsService: class {
    constructor(options: object) { io.store(options); }
    describe = io.describe;
    close = io.close;
  }
}));
vi.mock("../src/credentials/credentialRef.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/credentials/credentialRef.js")>(),
  credentialRef: (name: string) => name }));
vi.mock("../src/identity/chatgpt/keptSignIn.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/identity/chatgpt/keptSignIn.js")>(),
  ownerKey: () => "id" }));
vi.mock("../src/integrations/integrationStore.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/integrations/integrationStore.js")>(),
  integrationsConfigPath: () => import.meta.filename,
  integrationsConfigSigPath: () => import.meta.filename,
  loadVerifiedIntegrationsConfig: () => ({
    integrations: {
      channels: [
        { enabled: true, type: "slack_webhook" },
        { enabled: true, url: "https://hook.example/path" },
        { enabled: false, url: "https://unused.example" }
      ]
    }
  })
}));
vi.mock("../src/mcp/mcpScopes.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/mcp/mcpScopes.js")>(),
  listScopedMcpConfigs: io.mcp, scopedMcpDirs: () => [] }));
vi.mock("../src/observability/otelEnvConfig.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/observability/otelEnvConfig.js")>(),
  resolveOtelEnvConfig: () => ({
    config: { enabled: true, targets: [{ endpoint: "http://localhost", signalEndpoints: { logs: "https://logs.example" } }] }
  })
}));
vi.mock("../src/persistence/openSessionEventStore.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/persistence/openSessionEventStore.js")>(),
  resolveSessionStoreBackend: io.database }));
vi.mock("../src/persistence/postgres/syncPgClient.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/persistence/postgres/syncPgClient.js")>(),
  readPostgresUrl: () => "postgres://db.example/data" }));
vi.mock("../src/residency/onlyAis.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/residency/onlyAis.js")>(),
  reachesOnlyAis: io.limit }));
vi.mock("../src/managed/managedFloor.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/managed/managedFloor.js")>(),
  managedShellEgressHosts: (_: unknown, hosts: string[]) => hosts }));
vi.mock("../src/managed/managedPolicy.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/managed/managedPolicy.js")>(),
  loadManagedState: () => ({}) }));
vi.mock("../src/studio/firmProxy.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/studio/firmProxy.js")>(),
  proxyHere: io.proxy }));
vi.mock("../src/studio/nativeTaskTypes.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/studio/nativeTaskTypes.js")>(),
  STUDIO_KEY_PROVIDERS: ["cloud", "openai", "other"] }));
vi.mock("../src/tools/webSearchService.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/tools/webSearchService.js")>(),
  searchState: () => ({ problem: "" }) }));
vi.mock("../src/toolhub/toolhubValidators.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/toolhub/toolhubValidators.js")>(), loadVerifiedToolsConfigSnapshot: io.tools }));
vi.mock("../src/trust/trustConfig.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/trust/trustConfig.js")>(),
  trustConfigPath: () => import.meta.filename,
  verifyTrustConfigSignature: io.trust,
  loadTrustConfig: () => ({ trust: { mode: "NOTARY", notary: { baseUrl: "https://sign.example", unixSocketPath: null } } })
}));
vi.mock("../src/session/chatRows.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/session/chatRows.js")>(), assertChatPerson: vi.fn() }));
vi.mock("../src/you/aboutYouPerson.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/you/aboutYouPerson.js")>(),
  terminalPerson: () => "00000000-0000-4000-8000-000000000001" }));
const workspace = process.env.AMC_HOME!;
beforeEach(() => {
  vi.clearAllMocks();
  io.limit.mockReturnValue(false);
  io.tools.mockReturnValue({
    signatureValid: true,
    config: {
      tools: {
        allowedTools: [
          { allow: { hostAllowlist: ["api.example", "api.example"] }, nativeSandbox: { egress: { allowHosts: ["shell.example"] } } }
        ]
      }
    }
  });
  io.mcp.mockReturnValue({
    entries: [{ config: { server: { url: "https://remote.example", auth: {} } } }, { config: { server: { command: "local" } } }],
    problems: []
  });
  io.own.mockReturnValue([]);
  io.read.mockReturnValue({ file: { ais: { pages: true, search: { service: "https://search.example" } } } });
  io.describe.mockImplementation((key: string) => ({ configured: ["SPECIAL", "openai", "AMC_CHATGPT_SIGN_IN_id"].includes(key) }));
  io.proxy.mockReturnValue({ through: "proxy.example", problem: null });
  io.database.mockReturnValue("postgres");
  io.trust.mockReturnValue({ valid: true });
});
afterEach(() => {
  vi.restoreAllMocks();
});
const ways = (ais: readonly string[] | null = ["openai", "cloud"], env: NodeJS.ProcessEnv = {}) =>
  Object.fromEntries(waysOut({ workspace, env, ais }, true).map((one) => [one.id, one]));

test("connected AIs include per-agent keys and the caller's own sign-in, closing storage on error", async () => {
  expect(await connectedAis(workspace, "pat", {})).toEqual(["cloud", "openai", "chatgpt"]);
  expect(io.store).toHaveBeenCalledWith(expect.objectContaining({ workspace, projectDir: null, includeDotenv: false }));
  expect(await connectedAis(workspace, null, {})).toEqual(["cloud", "openai"]);
  io.describe.mockImplementationOnce(() => {
    throw new Error("unavailable");
  });
  expect(await connectedAis(workspace, null, {})).toBeNull();
  expect(io.close).toHaveBeenCalledTimes(3);
});

test("the owner sees distinct external destinations and counts-only readers get no place list", () => {
  expect(ways()).toMatchObject({
    ais: { state: "open", places: ["cloud (Company)", "openai", "proxy.example (proxy)"] },
    pictures: { state: "asked" },
    sites: { places: ["api.example", "shell.example"] },
    servers: { places: ["remote.example"] },
    "sign-ins": { places: ["remote.example"] },
    messages: { places: ["Slack", "hook.example"] },
    programs: { places: ["editor"] },
    traces: { places: ["logs.example"] },
    database: { places: ["db.example"] },
    signer: { places: ["sign.example"] },
    search: { places: ["search.example"] },
    pages: { state: "asked" }
  });
  expect(waysOut({ workspace, ais: ["cloud"], env: {} }, false).every((x) => x.places.length === 0)).toBe(true);
});

test("AI-only policy closes external services while recording and local helpers remain available", () => {
  io.limit.mockReturnValue(true);
  const restricted = ways();
  for (const id of ["sites", "servers", "sign-ins", "messages", "traces", "search", "pages", "addons", "version"])
    expect(restricted[id]?.state, id).toBe("closed");
  expect(restricted.database?.state).toBe("open");
  expect(restricted.programs?.state).toBe("open");
  io.limit.mockImplementation(() => {
    throw new Error("signature");
  });
  expect(ways().pages?.text).toContain("ops sign");
});

test("local routes, missing keys and unreadable settings have different explanations", () => {
  expect(ways(null).ais?.state).toBe("unknown");
  expect(ways([]).ais?.state).toBe("closed");
  io.own.mockReturnValue([{ provider: "openai", address: "http://[::1]" }]);
  io.trust.mockReturnValue({ valid: false });
  io.mcp.mockReturnValue({ entries: [], problems: ["error"] });
  io.database.mockReturnValue("sqlite");
  io.read.mockReturnValue({ file: { ais: { pages: false, search: { service: "http://localhost" } } } });
  const local = ways(["openai"], { AMC_UNSAFE_UNCONFINED_SHELL: "1" });
  expect(local).toMatchObject({
    ais: { state: "closed" },
    pictures: { state: "closed" },
    sites: { state: "unknown" },
    signer: { state: "unknown" },
    servers: { state: "unknown" },
    "sign-ins": { state: "unknown" },
    database: { state: "closed" },
    search: { state: "closed" },
    pages: { state: "closed" }
  });
  io.tools.mockReturnValue({ signatureValid: false });
  expect(ways().sites?.text).toContain("No signed rules");
});

test("verified rows count refusals separately and omit local destinations and out-of-window rows", () => {
  const site = { auditType: "PAGE_ASKED", site: "site.example" };
  const request = (providerId: string, baseUrl?: string) => ({
    ts: 4,
    event_type: "request/header",
    providerId,
    physicalRoute: { baseUrl }
  });
  io.rows.mockReturnValue({
    rows: [
      { ...site, ts: 5, through: false },
      { ...site, ts: 1, through: true },
      { ...site, ts: 6, through: true },
      { ...site, site: "localhost", ts: 3 },
      request("stub"),
      request("ollama", "http://127.0.0.1"),
      request("ollama", "https://model.example"),
      request("cloud"),
      request("cloud", "https://other.example"),
      { ts: 3, auditType: "PICTURE_INTENDED" },
      { ts: 2, auditType: "INTEGRATION_DISPATCHED", channelId: "alerts" },
      { ts: 2, auditType: "INTEGRATION_DISPATCHED" }
    ]
  });
  const went = wentOut(workspace, 1, 5);
  expect(went.known).toBe(true);
  expect(went.places[0]).toEqual({ kind: "site", place: "site.example", times: 1, refused: 1, last: 5 });
  expect(went.places.map((row) => row.place)).toEqual([
    "site.example",
    "ollama on model.example",
    "cloud (Company)",
    "cloud at other.example",
    "openai",
    "alerts"
  ]);
  io.rows.mockImplementationOnce(() => {
    throw new Error("unchecked");
  });
  expect(wentOut(workspace, 1, 5)).toMatchObject({ known: false, places: [] });
});

test("leaves distinguishes an empty, unreadable and refused history in text and JSON", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const run = async (...args: string[]) => {
    const cmd = new Command();
    registerLeavesCommands(cmd);
    await cmd.parseAsync(["leaves", ...args], { from: "user" });
    return String(log.mock.calls.at(-1)?.[0]);
  };
  io.rows
    .mockReturnValueOnce({ rows: [] })
    .mockImplementationOnce(() => {
      throw new Error("unknown");
    })
    .mockReturnValue({ rows: [{ ts: Date.now(), auditType: "NATIVE_WEB_EGRESS", site: "docs.example", through: false }] });
  expect(await run()).toContain("No record says");
  expect(await run()).toContain("cannot check");
  expect(await run()).toContain("docs.example: never, refused once");
  expect(JSON.parse(await run("--json"))).toMatchObject({ went: { known: true, places: [{ refused: 1, times: 0 }] } });
});

test("the version row distinguishes manual checks, weekly checks and a closed network", () => {
  const version = (weekly: boolean) => waysOut({ workspace, ais: [], env: {}, weekly }, true).find(row => row.id === "version");
  expect(version(false)).toMatchObject({ state: "asked", places: ["github.com"] });
  expect(version(true)).toMatchObject({ state: "open", text: expect.stringContaining("Once a week") });
  io.limit.mockReturnValue(true);
  expect(version(true)?.state).toBe("closed");
});

test("the chat explanation covers a local program with its own cloud when no company is connected", () => {
  expect(ways([]).ais?.text).toBe("No AI of a company is connected. An AI on this computer gets your words here. Chat tells you when a program there runs an AI in its own cloud.");
});
