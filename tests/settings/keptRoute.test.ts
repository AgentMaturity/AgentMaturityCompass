/** /api/v1/policy/settings through Studio's entrance, and `amc settings` for the same settings in the folder of the workspace. */
import { readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { registerSettingsCommands } from "../../src/cli-settings-commands.js";
import { loadOpsPolicy, opsPolicyPath, opsPolicySigPath } from "../../src/ops/policy.js";
import { KEEPERS, keptView, type KeptView } from "../../src/settings/keptSettings.js";
import { SETTING_IDS } from "../../src/settings/register.js";
import { nativeCsrfTokenForSession, NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE } from "../../src/studio/nativeAdmission.js";
import { handleStudioApiDelegation, type StudioApiAuthContext } from "../../src/studio/apiDelegation.js";
import type { NativeTaskService } from "../../src/studio/nativeTaskTypes.js";
import { keptSettingsOperations } from "../../src/studio/settingsOpenapi.js";
import { lockVault } from "../../src/vault/vault.js";
import { at, PERSON } from "./home.js";
import { ownWorkspace } from "./workspace.js";

/** A private chat is a choice for one chat, so no list of settings has it. */
const OWN_IDS = SETTING_IDS.filter(id => id !== "chat.private");

ownWorkspace();
const bytes = (): string => readFileSync(opsPolicyPath(at.project), "utf8") + readFileSync(opsPolicySigPath(at.project), "utf8");
const days = (): number => loadOpsPolicy(at.project).opsPolicy.backups.maxBackupAgeDaysWarning;

describe("the route of the settings page", () => {
  const proof = nativeCsrfTokenForSession({ nonce: "kept-settings" });
  const someone = (role: string, more: Partial<StudioApiAuthContext> = {}): StudioApiAuthContext =>
    ({ isAdmin: false, agentId: null, username: "asha", userId: PERSON, roles: new Set([role]), nativeCsrfToken: proof, sessionAuthSource: "LOCAL_USER", ...more });
  let who: StudioApiAuthContext | null = null, writable = true, origin = "";
  const unlimited = () => ({ allowed: true, limit: 240, remaining: 239, resetTs: 1, retryAfterSeconds: 0 });
  const json = (res: ServerResponse, status: number, value: unknown): void => { res.statusCode = status; res.end(JSON.stringify(value)); };
  const server = createServer((req, res) => void handleStudioApiDelegation({
    pathname: new URL(req.url ?? "/", "http://studio.invalid").pathname, method: req.method ?? "GET", req, res, workspace: at.project, token: "settings-admin",
    clientIp: "127.0.0.1", authenticate: () => who, json, apiLimiter: unlimited, privilegedApiLimiter: unlimited, setRateLimitHeaders: () => {},
    requireRoles: ({ auth, roles }) => { if (auth.isAdmin || roles.some(role => auth.roles.has(role))) return true; json(res, 403, { error: "role" }); return false; },
    nativeTaskService: {} as NativeTaskService, nativeAllowedOrigins: [origin], nativeExecutionAllowed: () => writable
  }).then(handled => { if (!handled) json(res, 404, { error: "no route" }); }));
  beforeEach(async () => {
    who = someone("OWNER"); writable = true;
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });

  const page = { [NATIVE_CSRF_HEADER]: proof, [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE };
  const send = async (method: string, body?: unknown, headers: Record<string, string> = { ...page, origin }) => {
    const response = await fetch(`${origin}/api/v1/policy/settings`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const answer = await response.json() as { data?: KeptView; code?: string; error?: string };
    return { status: response.status, cache: response.headers.get("cache-control"), ...answer };
  };
  const wish = (value: unknown = 3, more: object = {}): object => ({ values: { "records.copy-warning": value }, seen: keptView(at.project).files[0]!.seen, ...more });

  test("everybody who signed in reads them, and only an owner changes them", async () => {
    for (const role of ["VIEWER", "OPERATOR", "AUDITOR", "APPROVER"]) {
      who = someone(role);
      expect(await send("GET"), role).toMatchObject({ status: 200, cache: "no-store", data: keptView(at.project) });
      const before = bytes();
      expect((await send("POST", wish())).status, role).toBe(403);
      expect(bytes(), role).toBe(before);
    }
    who = someone("OWNER");
    const answer = await send("POST", wish());
    expect([answer.status, answer.data, days()]).toEqual([200, keptView(at.project), 3]);
    expect(answer.data!.settings.find(({ id }) => id === "records.copy-warning")).toMatchObject({ value: 3, from: "workspace", file: ".amc/ops-policy.yaml", takesEffect: "At once" });
  });

  test("a request that is not from the open page, from a person who signed in, changes nothing", async () => {
    const before = bytes();
    for (const headers of [{}, { origin }, { origin, [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE }, { ...page, origin: "http://evil.example" }] as Record<string, string>[]) {
      expect((await send("POST", wish(), headers)).status, JSON.stringify(headers)).toBe(403);
    }
    for (const nobody of [someone("OWNER", { isAdmin: true, userId: undefined }), someone("OWNER", { userId: "local-demo" }), someone("OWNER", { agentId: "default" }), null]) {
      who = nobody;
      expect([401, 403], JSON.stringify(nobody)).toContain((await send("POST", wish())).status);
    }
    who = someone("OWNER"); writable = false;
    expect(await send("POST", wish())).toMatchObject({ status: 403 });
    expect(bytes()).toBe(before);
  });

  test("says in words why nothing changed", async () => {
    const before = bytes();
    expect(await send("POST", wish(30))).toMatchObject({ status: 409, code: "WEAKER_NEEDS_YES", error: "This makes AMC less strict. When a copy is too old: from 7 days to 30 days." });
    expect(await send("POST", wish(400))).toMatchObject({ status: 400, code: "VALUE_REFUSED" });
    expect(await send("POST", { ...wish(), seen: "0".repeat(64) })).toMatchObject({ status: 409, code: "SETTINGS_CHANGED" });
    for (const body of [{}, { values: {}, seen: "0".repeat(64) }, wish(3, { confirmed: false }), wish(3, { force: true }), wish(3, { seen: "now" })]) expect((await send("POST", body)).status, JSON.stringify(body)).toBe(400);
    lockVault(at.project); vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    expect(await send("POST", wish())).toMatchObject({ status: 423, code: "VAULT_LOCKED" });
    expect(bytes()).toBe(before);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "settings-fixture");
    expect((await send("POST", wish(30, { confirmed: true }))).status).toBe(200);
    expect(days()).toBe(30);
  });

  test("the API description names it", () => {
    const paths = keptSettingsOperations();
    expect(Object.entries(paths).map(([path, operations]) => [path, Object.keys(operations as object).sort()])).toEqual([["/api/v1/policy/settings", ["get", "post"]]]);
  });
});

describe("amc settings in the folder of the workspace", () => {
  beforeEach(() => { vi.spyOn(process, "cwd").mockImplementation(() => at.project); });
  afterEach(() => { process.exitCode = undefined; });
  async function amcSettings(...words: string[]): Promise<string> {
    const said: string[] = [];
    process.exitCode = undefined;
    for (const way of ["log", "error"] as const) vi.spyOn(console, way).mockImplementation((line: unknown) => { said.push(String(line)); });
    const program = new Command().exitOverride();
    registerSettingsCommands(program);
    await program.parseAsync(["settings", ...words], { from: "user" });
    return `${process.exitCode === 1 ? "refused: " : ""}${said.join("\n")}`;
  }
  const kept = KEEPERS.flatMap(({ settings }) => Object.keys(settings));

  test("shows them beside the person's own, and only there", async () => {
    const all = JSON.parse(await amcSettings("list", "--json")) as { id: string }[];
    expect(all.map(({ id }) => id)).toEqual([...OWN_IDS, ...kept]);
    expect(await amcSettings("get", "records.copy-locked")).toBe(["records.copy-locked  on", "   Copies need a password. AMC makes no copy that anybody could open.", "   Without your choice: on", "   Counts: at once",
      "   For everybody in this workspace. It stands in .amc/ops-policy.yaml under opsPolicy.backups.requireEncryptedBackups, and only an owner changes it.",
      "   Before you change it: Without the password nobody can open a copy, also not you."].join("\n"));
    vi.spyOn(process, "cwd").mockImplementation(() => at.home);
    expect((JSON.parse(await amcSettings("list", "--json")) as { id: string }[]).map(({ id }) => id)).toEqual(OWN_IDS);
    for (const words of [["get", "records.copy-locked"], ["set", "records.copy-locked", "off", "--yes"], ["reset", "records.copy-locked"]]) {
      expect(await amcSettings(...words)).toBe("refused: records.copy-locked belongs to a workspace. Go to the folder of the workspace first.");
    }
  });

  test("changes and signs one, and asks for --yes when it makes AMC less strict", async () => {
    expect(await amcSettings("set", "records.copy-warning", "3")).toBe("records.copy-warning  3 days · set for this workspace\n   When a copy is too old. AMC says so when the last copy of this workspace is older than this.");
    expect(await amcSettings("set", "records.copy-warning", "9")).toBe("refused: This makes AMC less strict. When a copy is too old: from 3 days to 9 days. To do it anyway, add --yes.");
    expect(days()).toBe(3);
    await amcSettings("set", "records.copy-warning", "9", "--yes");
    expect(days()).toBe(9);
    expect(await amcSettings("reset", "records.copy-warning")).toMatch(/^records\.copy-warning {2}7 days\n/);
    expect(await amcSettings("set", "records.copy-warning", "often")).toBe('refused: AMC cannot use this value for "When a copy is too old". It can be a number from 1 to 365.');
    expect(await amcSettings("reset", "--all")).toBe("All your settings are back to what AMC came with.");
  });

  test("a locked key store: nothing changes, and it says how to unlock", async () => {
    lockVault(at.project); vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    expect(await amcSettings("set", "records.copy-warning", "3")).toMatch(/^refused: 🔐 Vault locked\./);
    expect(days()).toBe(7);
  });
});
