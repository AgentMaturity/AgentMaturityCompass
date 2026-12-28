import { afterEach, expect, test, vi } from "vitest";
import type { Entry } from "../src/studio/nativeTaskEntry.js";
import type { NativeTaskDescriptors } from "../src/studio/nativeTaskDescriptors.js";
import { nativeTaskRest } from "../src/studio/nativeTaskRest.js";
import { nativeTaskPlaces } from "../src/studio/nativeTaskWake.js";
import { tmpdir } from "node:os";

const { background, wait } = vi.hoisted(() => ({ background: vi.fn(), wait: vi.fn() }));
vi.mock("../src/sdk/nativeSdkLaunch.js", async original => ({ ...await original<object>(), chatBackground: background }));
vi.mock("node:timers/promises", async original => ({ ...await original<object>(), setTimeout: wait }));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); });

function idle(touchedAt = 1, extra: object = {}): Entry {
  return { client: {}, session: { sessionId: "one" }, touchedAt, descriptor: {}, startupAbort: new AbortController(), state: "idle", ...extra } as Entry;
}

test.each(["runs", "asks", "ended"])("the idle sweep sees a command that %s", async state => {
  const entry = idle(), stop = vi.fn();
  wait.mockReturnValue(new Promise(() => {}));
  background.mockResolvedValue({ commands: [{ state }] });
  await nativeTaskRest(stop)(entry);
  expect(stop).toHaveBeenCalledTimes(state === "runs" ? 0 : 1);
  expect(entry.touchedAt > 1).toBe(state === "runs");
});

test("the sweep gives a quiet program five seconds to answer", async () => {
  const entry = idle(), stop = vi.fn();
  background.mockReturnValue(new Promise(() => {}));
  wait.mockResolvedValue([]);
  await nativeTaskRest(stop)(entry);
  expect(wait).toHaveBeenCalledWith(5000, [], { ref: false });
  expect(stop).toHaveBeenCalledWith(entry);
});

test.each([{ state: "running" }, { client: {} }, { turn: {} }, { finishing: Promise.resolve() }])("a reply belongs to the same idle program (%s)", async patch => {
  const entry = idle(), stop = vi.fn();
  background.mockResolvedValue({ commands: [] });
  const pending = nativeTaskRest(stop)(entry);
  Object.assign(entry, patch);
  await pending;
  expect(stop).not.toHaveBeenCalled();
});

test.each([{ detached: true }, { trial: {} }])("work with its own place rests without a command query (%s)", async descriptor => {
  const entry = idle(1, { descriptor }), stop = vi.fn();
  await nativeTaskRest(stop)(entry);
  expect(background).not.toHaveBeenCalled();
  expect(stop).toHaveBeenCalledWith(entry);
});

test("a chat with a running command gives way after a newer quiet chat", async () => {
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  background.mockResolvedValue({ commands: [] });
  wait.mockReturnValue(new Promise(() => {}));
  const busy = idle(1, { projection: { lastCheck: { reason: "background-work-running" } } });
  const quiet = idle(2), next = idle(3, { checkingStart: true });
  const used = new Set([busy, quiet, next]);
  const descriptors = { read: () => next.descriptor, lock: (read: () => unknown) => read() } as unknown as NativeTaskDescriptors;
  const places = nativeTaskPlaces(tmpdir(), 2, descriptors, () => [...used], () => false, async entry => { used.delete(entry); });
  await places.takePlace(next);
  expect([...used]).toEqual([busy, next]);
});

const job = { id: "build", command: "make docs", state: "runs", startedAt: 1, output: "pages" };
const finished = { ...job, state: "ended", ended: "done", endedAt: 4 };

test("rest keeps the completed command until the next start", async () => {
  const { startProgram } = await import("../src/studio/nativeTaskWake.js");
  const entry = idle();
  wait.mockReturnValue(new Promise(() => {}));
  background.mockResolvedValue({ commands: [finished] });
  await nativeTaskRest(vi.fn())(entry);
  expect(entry.background).toEqual({ commands: [finished] });
  await startProgram(entry, async () => { expect(entry.background).toBeUndefined(); });
});

test.each(["runs", "ended", "timeout", "message", "failed"])("giving another chat a place while checking a command (%s)", async scenario => {
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  const previous = idle(1, scenario === "failed" ? { state: "failed" } : {});
  const next = idle(2, { checkingStart: true, state: "starting" });
  const used = new Set([previous, next]);
  const descriptors = { read: () => next.descriptor, lock: (read: () => unknown) => read() } as unknown as NativeTaskDescriptors;
  const places = nativeTaskPlaces(tmpdir(), 1, descriptors, () => [...used], () => false, async entry => { used.delete(entry); });
  wait.mockImplementation((_ms, fallback) => scenario === "timeout" ? Promise.resolve(fallback) : new Promise(() => {}));
  background.mockImplementation(async () => {
    if (scenario === "timeout") return new Promise(() => {});
    if (scenario === "message") previous.state = "running";
    return { commands: [scenario === "ended" ? finished : job] };
  });
  if (scenario === "message") {
    await expect(places.takePlace(next)).rejects.toMatchObject({ code: "NATIVE_CAPACITY" });
    expect(used.has(previous)).toBe(true);
    expect(previous.background).toBeUndefined();
    return;
  }
  await places.takePlace(next);
  expect([...used]).toEqual([next]);
  if (scenario === "timeout") expect(previous.background).toBeUndefined();
  else if (scenario === "ended") expect(previous.background).toEqual({ commands: [finished] });
  else expect(previous.background).toMatchObject({ gaveWay: [job.command], commands: [{ state: "ended", ended: "stopped", output: "pages" }] });
});
