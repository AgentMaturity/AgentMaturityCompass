/**
 * P1-67 follow-up: Studio hands a native task's lease to its `amc acp` child over an inherited pipe (fd 3), never in the
 * child's environment, where the same user could read it while the runtime runs. The child (`takeNativeTaskLease`, the
 * reader `amc acp` calls before anything runs) still receives the exact token; with no pipe it has none and refuses
 * under a plan as before. The fixture child runs the built reader (dist/), so build first.
 */
import { closeSync, mkdtempSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { NATIVE_TASK_STEERING_FD_ENV } from "../src/acp/acpRuntimeContracts.js";
import { takeNativeTaskSteeringId } from "../src/acp/acpSteering.js";
import { AMCNativeClient, type AMCNativeClientOptions } from "../src/sdk/nativeAgentClient.js";
import { bindStudioSteeringLaunch } from "../src/sdk/nativeSdkLaunch.js";

vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, readSync: vi.fn(fs.readSync), closeSync: vi.fn(fs.closeSync) };
});

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const TOKEN = `eyJ${"a".repeat(24)}.${"b".repeat(48)}`;

/** Starts a child that takes the lease as `amc acp` does and records what it got and its environment, then exits. */
async function child(options: Partial<AMCNativeClientOptions> & Record<string, unknown>, studioTaskId?: string): Promise<{ token: string | null; taskId: string | null; env: Record<string, string> }> {
  const dir = mkdtempSync(join(tmpdir(), "amc-lease-fd-"));
  dirs.push(dir);
  const out = join(dir, "seen.json");
  const fixture = join(dir, "child.mjs");
  writeFileSync(fixture, `import { writeFileSync } from "node:fs";
const { takeNativeTaskLease } = await import(${JSON.stringify(pathToFileURL(resolve("dist/acp/nativeTaskLease.js")).href)});
const { takeNativeTaskSteeringId } = await import(${JSON.stringify(pathToFileURL(resolve("dist/acp/acpSteering.js")).href)});
const token = takeNativeTaskLease();
const taskId = takeNativeTaskSteeringId();
writeFileSync(process.env.LEASE_FIXTURE_OUT, JSON.stringify({ token: token ?? null, taskId: taskId ?? null, env: process.env }));
process.exit(0);
`);
  const launch: AMCNativeClientOptions = { workspace: dir, provider: "stub", command: [process.execPath, fixture], timeoutMs: 20_000,
    ...options, env: { LEASE_FIXTURE_OUT: out, ...options.env } };
  await expect(AMCNativeClient.start(studioTaskId === undefined ? launch : bindStudioSteeringLaunch(launch, studioTaskId))).rejects.toThrow();
  return JSON.parse(readFileSync(out, "utf8")) as { token: string | null; taskId: string | null; env: Record<string, string> };
}

describe("native task lease handoff", () => {
  test("the child receives the token over the pipe and its environment never holds it", async () => {
    const seen = await child({ leaseToken: TOKEN });
    expect(seen.token).toBe(TOKEN);
    expect(Object.entries(seen.env).filter(([, value]) => value.includes(TOKEN))).toEqual([]);
    expect(Object.keys(seen.env).filter((key) => key.startsWith("AMC_NATIVE_TASK_LEASE"))).toEqual([]);
  }, 30_000);

  test("with no lease the child has none (and refuses under a plan as before)", async () => {
    expect((await child({})).token).toBeNull();
  }, 30_000);

  test.each([undefined, TOKEN])("passes the task identity only over its separate private pipe", async leaseToken => {
    const taskId = "d".repeat(64);
    const seen = await child(leaseToken === undefined ? {} : { leaseToken }, taskId);
    expect(seen.taskId).toBe(taskId);
    expect(seen.token).toBe(leaseToken ?? null);
    expect(Object.values(seen.env).some(value => value.includes(taskId))).toBe(false);
    expect(seen.env).not.toHaveProperty("AMC_NATIVE_TASK_STEERING_FD");
  }, 30_000);

  test("a token with a line break is refused before any child starts", async () => {
    await expect(AMCNativeClient.start({ workspace: tmpdir(), provider: "stub", leaseToken: `${TOKEN}\nX` })).rejects.toThrow(/lease/i);
  });

  test("a Studio task id supplied through public SDK options does not reach the child", async () => {
    const taskId = "e".repeat(64);
    expect((await child({ studioSteeringTaskId: taskId, env: { [NATIVE_TASK_STEERING_FD_ENV]: "4" } })).taskId).toBeNull();
  }, 30_000);
});

test("source reader accepts a fixed-width task identity and clears the launch hint", () => {
  const id = "ec".repeat(32);
  vi.stubEnv(NATIVE_TASK_STEERING_FD_ENV, "4");
  vi.mocked(readSync).mockImplementationOnce((_fd, buffer) => Buffer.from(id).copy(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)))
    .mockReturnValueOnce(0);
  vi.mocked(closeSync).mockImplementationOnce(() => undefined);
  try {
    expect(takeNativeTaskSteeringId()).toBe(id);
    expect(process.env[NATIVE_TASK_STEERING_FD_ENV]).toBeUndefined();
    expect(closeSync).toHaveBeenCalledWith(4);
  } finally { vi.unstubAllEnvs(); vi.clearAllMocks(); }
});

test("source reader rejects malformed identities and unexpected file descriptors", () => {
  vi.stubEnv(NATIVE_TASK_STEERING_FD_ENV, "4");
  vi.mocked(readSync).mockReturnValueOnce(0);
  vi.mocked(closeSync).mockImplementationOnce(() => undefined);
  try {
    expect(() => takeNativeTaskSteeringId()).toThrow("one task identity");
    expect(closeSync).toHaveBeenCalledWith(4);
    vi.stubEnv(NATIVE_TASK_STEERING_FD_ENV, "7");
    expect(() => takeNativeTaskSteeringId()).toThrow("invalid");
    expect(takeNativeTaskSteeringId()).toBeUndefined();
  } finally { vi.unstubAllEnvs(); vi.clearAllMocks(); }
});
