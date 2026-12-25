import { expect, test, vi } from "vitest";
import { WorkspaceRuntimeClosingError, WorkspaceRuntimeRegistry } from "../../src/workspaces/workspaceRuntimeRegistry.js";

test("shutdown waits for the last signer and prevents publication during a drain", async () => {
  const registry = new WorkspaceRuntimeRegistry();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const first = registry.withSessionWrite("one", async () => "signed");
  const last = registry.withSessionWrite("one", () => pending);
  const publish = vi.fn();
  const archive = registry.withStoppedWorkspace("one", publish);
  expect(await first).toBe("signed");
  const stopped = vi.fn();
  const shutdown = registry.close().then(stopped);
  await expect(registry.withSessionWrite("one", async () => "late")).rejects.toBeInstanceOf(WorkspaceRuntimeClosingError);
  expect(stopped).not.toHaveBeenCalled();
  release();
  await last;
  await expect(archive).rejects.toBeInstanceOf(WorkspaceRuntimeClosingError);
  await shutdown;
  expect(publish).not.toHaveBeenCalled();
  expect(stopped).toHaveBeenCalledOnce();
});

test("a failed pending start leaves no runtime to close and does not prevent archiving", async () => {
  const registry = new WorkspaceRuntimeRegistry();
  const start = registry.getOrCreate("one", async () => { throw new Error("start refused"); });
  const archive = registry.withStoppedWorkspace("one", () => "published");
  await expect(start).rejects.toThrow("start refused");
  await expect(archive).resolves.toBe("published");
  expect(registry.blocked("one")).toBe(false);
  const close = vi.fn(async () => {});
  await registry.getOrCreate("one", async () => ({ close }));
  await registry.close();
  expect(close).toHaveBeenCalledOnce();
});
