import { afterEach, expect, test, vi } from "vitest";
const hooks = vi.hoisted(() => ({ packed: vi.fn(), run: vi.fn(), observe: vi.fn(), copy: vi.fn() }));
vi.mock("../src/packedProgram.js", () => ({ packedProgram: hooks.packed }));
vi.mock("../src/adapters/hookForward.js", () => ({ runHookForwarder: hooks.run }));
vi.mock("../src/adapters/codex/codexForward.js", () => ({ runCodexObserveForwarder: hooks.observe }));
vi.mock("../src/ops/backup/copyWorker.js", () => { hooks.copy(); return {}; });
const { argv, exitCode } = process;
afterEach(() => { process.argv = argv; process.exitCode = exitCode; vi.restoreAllMocks(); vi.resetModules(); });

test.each(["control", "observe"])("startup failure gives the %s hook the correct status", async mode => {
  process.argv = ["node", "hook", "--mode", mode];
  hooks.run.mockRejectedValueOnce(new Error("missing"));
  const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  await import("../src/adapters/hookForwarder.js");
  expect(process.exitCode).toBe(mode === "control" ? 2 : 1);
  expect(write).toHaveBeenCalledWith(expect.stringContaining(mode === "control" ? "refuses" : "did not record"));
});

test.each([true, false])("the Codex hook forwards workspace and status with packed program %s", async packed => {
  const run = vi.fn().mockResolvedValue(3);
  if (packed) hooks.packed.mockReturnValueOnce({ codexForward: () => ({ runCodexObserveForwarder: run }) });
  hooks.observe.mockResolvedValue(3);
  process.argv = packed ? ["node", "hook", "work"] : ["node", "hook"];
  await import("../src/adapters/codex/codexObserveForwarder.js");
  expect(packed ? run : hooks.observe).toHaveBeenCalledWith(packed ? "work" : "");
  expect(process.exitCode).toBe(3);
});

test.each([true, false])("the work on a copy starts with packed program %s", async packed => {
  const load = vi.fn();
  if (packed) hooks.packed.mockReturnValueOnce({ copyWorker: load });
  await import("../src/ops/backup/copyWorkerStart.js");
  expect(load).toHaveBeenCalledTimes(packed ? 1 : 0);
  expect(hooks.copy).toHaveBeenCalledTimes(packed ? 0 : 1);
});
