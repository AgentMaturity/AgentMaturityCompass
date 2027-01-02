import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import { workspaceScope } from "../src/keys/highWater.js";
import { startFolder } from "../src/studio/folderStart.js";

const stub = vi.hoisted(() => ({ spawn: vi.fn(), audit: vi.fn(), ports: vi.fn(), list: vi.fn(), state: vi.fn() }));
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(),
  execFile: (_bin: string, _args: string[], options: object, done: (error: null) => void) => {
    stub.spawn(options); done(null); return {};
  } }));
vi.mock("../src/studio/studioLifecycle.js", () => ({ portsIfDefaultBusy: stub.ports }));
vi.mock("../src/studio/studioAudit.js", () => ({ writeStudioAuditEventAsync: stub.audit }));
vi.mock("../src/studio/folderTrust.js", () => ({ mayDecide: vi.fn(), knownFolders: stub.list, folderList: vi.fn() }));
vi.mock("../src/workspaces/knownFolders.js", () => ({ folderState: stub.state, folderIsThere: () => true }));
vi.mock("../src/vault/vault.js", () => ({ vaultExists: () => true }));
vi.mock("../src/adapters/hookConfig.js", () => ({ amcCliScriptPath: () => "amc" }));

const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-start-")));
const folder = join(root, "there"), id = workspaceScope(folder);
mkdirSync(folder);
const owner = { userId: "one", username: "one", confirm: vi.fn(async () => {}) };
const start = (current = () => true) => startFolder(root, { id, password: "fixture" }, owner, current);
beforeEach(() => {
  vi.clearAllMocks();
  stub.state.mockReset();
  stub.list.mockReturnValue({ folders: [{ id, path: folder, here: false }] });
  stub.state.mockResolvedValue({ state: "running" }).mockResolvedValueOnce({ state: "stopped" });
});

test("the child receives its own ports and no workspace secrets", async () => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "fixture");
  vi.stubEnv("AMC_GATEWAY_PORT", "old");
  vi.stubEnv("OPENAI_API_KEY", "fixture");
  stub.ports.mockResolvedValueOnce({ AMC_GATEWAY_PORT: "new" });
  try {
    await start();
    expect(owner.confirm).toHaveBeenCalledOnce();
    expect(stub.spawn).toHaveBeenCalledOnce();
    const { env, cwd } = stub.spawn.mock.calls[0]![0];
    expect(cwd).toBe(folder);
    expect(env.AMC_GATEWAY_PORT).toBe("new");
    expect(env.AMC_VAULT_PASSPHRASE).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
  } finally { vi.unstubAllEnvs(); }
});

test("the listed folder must still resolve to the trusted place", async () => {
  const moved = join(root, "moved");
  const other = workspaceScope(moved);
  symlinkSync(folder, moved, "dir");
  stub.list.mockReturnValue({ folders: [{ id: other, path: moved, here: false }] });
  await expect(startFolder(root, { id: other, password: "fixture" }, owner, () => true)).rejects.toMatchObject({ code: "FOLDER_MOVED" });
  expect(stub.spawn).not.toHaveBeenCalled();
});

test("the sign-in must still hold when the ports are ready", async () => {
  let current = true;
  stub.ports.mockImplementationOnce(async () => { current = false; });
  await start(() => current);
  expect(stub.spawn).not.toHaveBeenCalled();
});

test("two presses together launch one program", async () => {
  stub.state.mockImplementation(async () => ({ state: stub.spawn.mock.calls.length ? "running" : "stopped" }));
  const results = await Promise.allSettled([start(), start()]);
  expect(results).toMatchObject([{ status: "fulfilled" }, { status: "rejected", reason: { code: "FOLDER_STARTING" } }]);
  expect(stub.spawn).toHaveBeenCalledOnce();
});
