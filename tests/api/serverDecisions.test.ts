import { beforeEach, expect, test, vi } from "vitest";
import { handleMcpServerStepsRoute } from "../../src/api/mcpServerStepsRouter.js";
import { handleFirewallRoute } from "../../src/api/firewallRouter.js";
import type { NativeTaskApiContext } from "../../src/api/nativeTasksRouter.js";
import { callRoute } from "../helpers/routeCall.js";

const io = vi.hoisted(() => ({
  here: vi.fn(), status: vi.fn(), confirm: vi.fn(), audit: vi.fn(), check: vi.fn(), switch: vi.fn(), timing: vi.fn(), end: vi.fn(), agent: vi.fn(),
  examples: vi.fn(), enable: vi.fn(), migrate: vi.fn(), evaluate: vi.fn(), list: vi.fn(), export: vi.fn()
}));
vi.mock("../../src/api/mcpServersRouter.js", () => ({ isOwnerHere: io.here }));
vi.mock("../../src/credentials/credentialsVault.js", () => ({ CredentialVaultLockedError: class extends Error {} }));
vi.mock("../../src/mcp/mcpAddReview.js", () => ({ shownServerText: (s: string) => s.trim() }));
vi.mock("../../src/mcp/mcpCheck.js", () => ({ checkMcpServer: io.check }));
vi.mock("../../src/mcp/mcpRemove.js", () => ({ removeMcp: () => ({ tools: 2 }) }));
vi.mock("../../src/mcp/mcpSignOut.js", () => ({ planMcpSignOut: () => ({ others: ["other"], end: io.end }) }));
vi.mock("../../src/integrations/placeGrant.js", () => ({ planPlace: () => ({ state: "preview", before: "private" }),
  signPlace: async (_w: string, _step: unknown, digest: string, record: (data: unknown) => Promise<void>, check: () => void) => {
    check(); await record({ digest, after: Buffer.from("signed") }); return { state: "saved" };
  }
}));
vi.mock("../../src/mcp/mcpTiming.js", () => ({ mcpTimingOf: () => ({ callMs: 5000, allMs: 10000, loading: "always" }), saveMcpTiming: io.timing }));
vi.mock("../../src/mcp/mcpReviewSteps.js", () => ({ McpReviewStopped: class extends Error {} }));
vi.mock("../../src/mcp/mcpScopes.js", () => ({ findScopedMcp: () => ({ sha256: "1".repeat(64), config: { pin: {} }, here: "allowed" }), scopedMcpDirs: vi.fn(), McpScopeError: class extends Error {} }));
vi.mock("../../src/mcp/serverExtras.js", () => ({ ServerExtraRefused: class extends Error {}, takeServerRequest: () => "Result", takeServerPage: () => "Page",
  serverExtras: () => ({ pagesClosed: false, pages: [{ uri: "file", name: " " }], requests: [{ name: "review", description: " Read ", arguments: [{ name: "note", required: true }] }] }) }));
vi.mock("../../src/mcp/mcpUse.js", async () => ({ mcpUseName: (await import("zod")).z.string().min(1), McpUseError: class extends Error {}, mcpKeptOff: () => null, switchMcp: io.switch }));
vi.mock("../../src/mcp/mcpUses.js", () => ({ mcpUses: () => ({ days: 7 }), mcpUseWords: () => ({ total: 2 }) }));
vi.mock("../../src/studio/studioAudit.js", () => ({ writeStudioAuditEventAsync: io.audit }));
vi.mock("../../src/toolhub/toolhubValidators.js", () => ({ loadVerifiedToolsConfigSnapshot: () => ({ signatureValid: true, config: {} }) }));
vi.mock("../../src/mode/mode.js", async original => ({ ...await original<typeof import("../../src/mode/mode.js")>(), getMode: () => "owner" }));
vi.mock("../../src/vault/operatorContext.js", () => ({ agentMarker: io.agent }));
vi.mock("../../src/vault/vault.js", () => ({ vaultStatus: io.status }));
vi.mock("../../src/runtime/firewall.js", () => ({ evaluateRuntimeFirewall: io.evaluate, listRuntimeFirewallDecisions: io.list, exportRuntimeFirewallDecisions: io.export,
  runtimeFirewallStatus: () => ({ enabled: true }), writeRuntimeFirewallPolicy: io.enable, migrateRuntimeFirewallPolicySignature: io.migrate }));
vi.mock("../../src/runtime/firewallPolicyAsync.js", () => ({ writeRuntimeFirewallPolicyForHandler: io.enable, migrateRuntimeFirewallPolicyForHandler: io.migrate }));
vi.mock("../../src/runtime/firewallExamples.js", () => ({ tryFirewallExamples: io.examples }));

const sha256 = "1".repeat(64), nativeTasks = { owner: { userId: "me", username: "Ana", confirm: io.confirm }, executionAllowed: () => true } as unknown as NativeTaskApiContext;
const send = (path: string, body: object | null = { sha256 }) => callRoute((p, m, req, res, workspace) =>
  handleMcpServerStepsRoute(p, m, req, res, { workspace, nativeTasks, revalidateAuthority: () => true }), "w", body ? "POST" : "GET",
  "/api/v1/mcp/servers/" + (path.startsWith("place") ? "" : "user%3Adesk/") + path, body ?? undefined);
beforeEach(() => {
  vi.clearAllMocks();
  io.here.mockReturnValue(true); io.agent.mockReturnValue(null); io.status.mockReturnValue({ unlocked: true });
});
test("a server requires the same reviewed settings, a person here and a signed record before it runs", async () => {
  io.here.mockReturnValueOnce(false);
  expect((await send("try")).status).toBe(403);
  io.agent.mockReturnValueOnce("agent");
  expect((await send("try")).status).toBe(403);
  expect((await send("try", { sha256: "2".repeat(64) })).json).toMatchObject({ code: "MCP_CHANGED" });
  io.status.mockReturnValueOnce({ unlocked: false });
  expect((await send("try")).json).toMatchObject({ code: "VAULT_LOCKED" });
  expect(io.check).not.toHaveBeenCalled();
  io.check.mockResolvedValue({ state: "failed", says: "did not answer: timed out", ms: 50 });
  expect((await send("try")).json?.data).toEqual({ state: "failed", why: "Timed out", ms: 50 });
  expect(io.audit.mock.invocationCallOrder[0]).toBeLessThan(io.check.mock.invocationCallOrder[0]!);
});

test("offers show request fields and fall back to the page address for an empty title", async () => {
  expect((await send("offers")).json?.data).toMatchObject({ pages: [{ name: "file" }], requests: [{ words: "Read", places: [{ name: "note", required: true }] }] });
  expect((await send("take", { sha256, page: "file" })).json?.data.text).toBe("Page");
  expect((await send("take", { sha256, request: "review", given: { note: "abc" } })).json?.data.text).toBe("Result");
  expect((await send("uses", null)).json?.data).toEqual({ days: 7, total: 2 });
});

test("timing changes check the total first, confirm once and record seconds while saving milliseconds", async () => {
  const timing = { sha256, callSeconds: 5, allSeconds: 10, loading: "always", password: "typed" };
  expect((await send("timing", { ...timing, callSeconds: 0 })).status).toBe(400);
  expect((await send("timing", { ...timing, allSeconds: 4 })).status).toBe(400);
  expect((await send("timing", timing)).json?.data.state).toBe("same");
  expect(io.confirm).not.toHaveBeenCalled();
  await send("timing", { ...timing, callSeconds: 6 });
  expect(io.confirm).toHaveBeenCalledOnce();
  expect(io.timing.mock.calls[0]?.[3]).toMatchObject({ callMs: 6000 });
  expect(io.audit.mock.calls[0]?.[0].payload.after.callSeconds).toBe(6);
});

test("shared sign-out warns first and an owner can switch off even with the vault locked", async () => {
  expect((await send("sign-out")).json?.data).toEqual({ state: "asks", others: ["other"] });
  expect(io.end).not.toHaveBeenCalled();
  io.end.mockResolvedValue({ recorded: true });
  expect((await send("sign-out", { sha256, sure: true })).json?.data.state).toBe("signed-out");
  io.status.mockReturnValueOnce({ unlocked: false });
  expect((await send("switch", { sha256, to: "off" })).json?.data.use).toBe("off");
  expect((await send("remove", { sha256, password: "typed" })).json?.data.removed).toBe(true);
  const step = { give: "web", place: "example.org" };
  expect((await send("place", { step })).json?.data).toEqual({ state: "preview" });
  expect((await send("place/sign", { step, digest: sha256, password: "typed" })).json?.data.state).toBe("saved");
  expect(io.audit.mock.calls.at(-1)?.[0].auditType).toBe("TOOL_PLACE_CHANGED");
});

const filter = (path: string, body?: object, owner = false, current?: () => boolean) => callRoute((p, m, req, res, workspace) =>
  handleFirewallRoute(p, m, req, res, workspace, current, new Set(owner ? ["OWNER"] : [])), "w", body ? "POST" : "GET", "/api/v1/firewall/" + path, body);
test("trying filter examples with custom thresholds requires an owner and ordered levels", async () => {
  const trial = { examples: true, thresholds: { warnAt: 10, blockAt: 70 } };
  expect((await filter("check", trial)).status).toBe(403);
  expect((await filter("check", { ...trial, thresholds: { warnAt: 90, blockAt: 10 } }, true)).status).toBe(400);
  expect(io.examples).not.toHaveBeenCalled();
  expect((await filter("check", trial, true)).status).toBe(200);
  expect(io.examples).toHaveBeenCalledWith("w", { thresholds: trial.thresholds });
  expect((await filter("check", { content: "" })).status).toBe(400);
  expect((await filter("check", { text: "Example", direction: "response" })).status).toBe(201);
  expect((await filter("check", { text: "Example", direction: "unknown" })).status).toBe(400);
});
test("filter publication rechecks authority and distinguishes busy, invalid and unsigned changes", async () => {
  expect((await filter("status")).json?.data.enabled).toBe(true);
  expect((await filter("enable", {}, true, () => false)).status).toBe(403);
  expect((await filter("enable", { mode: "no" })).status).toBe(400);
  expect(io.enable).not.toHaveBeenCalled();
  expect((await filter("enable", { mode: "block" }, true, () => true)).status).toBe(201);
  io.enable.mockImplementationOnce(() => { throw new Error("busy"); });
  expect((await filter("enable", {})).status).toBe(423);
  const body = { approveLegacyArtifactKind: true };
  expect((await filter("migrate-signature", body, true, () => true)).status).toBe(201);
  io.migrate.mockImplementationOnce(() => { throw Object.assign(new Error("refused"), { code: "PUBLICATION" }); });
  expect((await filter("migrate-signature", body)).status).toBe(409);
});
test("events and exports default to redacted output and stay in the workspace", async () => {
  io.list.mockReturnValue([{}]);
  expect((await filter("events?limit=0")).json?.data.total).toBe(1);
  expect(io.list).toHaveBeenCalledWith({ workspace: "w", limit: 25, redacted: true });
  expect((await filter("export", { format: "xml" })).status).toBe(400);
  expect((await filter("export", { outputPath: "../outside" })).status).toBe(400);
  expect(io.export).not.toHaveBeenCalled();
  expect((await filter("export", {})).status).toBe(201);
  expect(io.export).toHaveBeenCalledWith(expect.objectContaining({ redacted: true, limit: 100, format: "jsonl" }));
});
