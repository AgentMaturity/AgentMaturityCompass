import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WorkerOptions } from "node:worker_threads";
import { beforeEach, expect, test, vi } from "vitest";
import { handleKeepingRoute } from "../src/api/keepingRouter.js";
import type { NativeTaskApiContext } from "../src/api/nativeTasksRouter.js";
import { listCopies, makeCopy } from "../src/ops/backup/copyDesk.js";
import * as tar from "../src/security/safeTarArchive.js";
import { unlockVault } from "../src/vault/vault.js";
import { callRoute } from "./helpers/routeCall.js";
import { at } from "./settings/home.js";
import { ownWorkspace } from "./settings/workspace.js";

// Start the built copy worker. Only the chosen tar call reports a timeout.
const stall = vi.hoisted(() => ({ call: 0, deadline: "" }));
vi.mock("node:worker_threads", async original => {
  const threads = await original<typeof import("node:worker_threads")>();
  class CopyWorker extends threads.Worker {
    constructor(url: URL, options: WorkerOptions) {
      const setup = `
        import child from "node:child_process";
        import { writeFileSync } from "node:fs";
        import { syncBuiltinESMExports } from "node:module";
        const run = child.spawnSync;
        let call = 0;
        child.spawnSync = (name, ...args) => {
          if (name !== "tar" || ++call !== ${stall.call}) return run(name, ...args);
          writeFileSync(${JSON.stringify(stall.deadline)}, String(args[1].timeout));
          return { error: { code: "ETIMEDOUT" }, stderr: Buffer.from("private location") };
        };
        syncBuiltinESMExports();
      `;
      super(url, { ...options, execArgv: ["--import", "data:text/javascript," + encodeURIComponent(setup)] });
    }
  }
  return { ...threads, Worker: CopyWorker };
});

ownWorkspace();
beforeEach(() => {
  vi.stubEnv("HOME", at.home);
  unlockVault(at.project);
  stall.call = 0;
  stall.deadline = join(at.home, "deadline");
});
const password = "fixture-copy-password";
const send = (file?: string) => {
  const nativeTasks = { owner: { userId: "owner", username: "Ana", confirm: vi.fn() }, executionAllowed: () => true } as unknown as NativeTaskApiContext;
  return callRoute((path, method, req, res) => handleKeepingRoute(path, method, req, res, { workspace: at.project, nativeTasks }),
    at.project, "POST", "/api/v1/keeping/copies" + (file ? "/try" : ""), { file, password });
};

test.each([1, 2, 5])("Settings reports the time allowed for archive call %i", async call => {
  const records = join(at.project, ".amc", "records");
  mkdirSync(records, { recursive: true });
  writeFileSync(join(records, "large"), Buffer.alloc(2 * 1024 ** 2));
  stall.call = call;
  const result = await send();
  expect(result.status).toBe(409);
  expect(result.json).toMatchObject({ code: "COPY_TIMEOUT" });
  const seconds = Number(readFileSync(stall.deadline, "utf8")) / 1000;
  if (call === 1) expect(seconds).toBeGreaterThan(60);
  else expect(seconds).toBe(60);
  expect(result.json?.error).toContain(`timed out after ${seconds} seconds. Try again when the computer is less busy.`);
  expect(result.body).not.toContain("private location");
  expect(listCopies(at.project)).toEqual([]);
});

test("trying a copy reports a timeout separately from a wrong password or damaged file", async () => {
  const { file } = await makeCopy(at.project, password);
  const read = tar.readTarGzipFiles;
  vi.spyOn(tar, "readTarGzipFiles").mockImplementation((bytes, label, limits) => {
    if (label === "backup payload") throw new tar.ArchiveTimeout(73, label);
    return read(bytes, label, limits);
  });
  const result = await send(file);
  expect(result.status).toBe(409);
  expect(result.json).toMatchObject({ code: "COPY_TIMEOUT" });
  expect(result.json?.error).toContain("timed out after 73 seconds. Try again when the computer is less busy.");
});
