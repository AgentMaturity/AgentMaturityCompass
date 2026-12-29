import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WorkerOptions } from "node:worker_threads";
import { gunzipSync, gzipSync } from "node:zlib";
import { beforeEach, expect, test, vi } from "vitest";
import { handleKeepingRoute } from "../src/api/keepingRouter.js";
import type { NativeTaskApiContext } from "../src/api/nativeTasksRouter.js";
import { copyFolder, listCopies, makeCopy } from "../src/ops/backup/copyDesk.js";
import { unlockVault } from "../src/vault/vault.js";
import { callRoute } from "./helpers/routeCall.js";
import { at } from "./settings/home.js";
import { ownWorkspace } from "./settings/workspace.js";

// Start the built copy worker. Only the chosen tar call reports a timeout, and the first one can take a while.
const stall = vi.hoisted(() => ({ call: 0, hold: 0, deadline: "" }));
vi.mock("node:child_process", async original => {
  const module = await original<typeof import("node:child_process")>();
  return { ...module, spawnSync: vi.fn(module.spawnSync) };
});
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
          if (name !== "tar") return run(name, ...args);
          if (++call === 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${stall.hold});
          if (call !== ${stall.call}) return run(name, ...args);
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
  stall.call = stall.hold = 0;
  stall.deadline = join(at.home, "deadline");
});
const password = "fixture-copy-password";
const send = (file?: string) => {
  const nativeTasks = { owner: { userId: "owner", username: "Ana", confirm: vi.fn() }, executionAllowed: () => true } as unknown as NativeTaskApiContext;
  return callRoute((path, method, req, res) => handleKeepingRoute(path, method, req, res, { workspace: at.project, nativeTasks }),
    at.project, "POST", "/api/v1/keeping/copies" + (file ? "/try" : ""), { file, password });
};

test.each([1, 2, 4])("Settings reports the time allowed for archive call %i", async call => {
  const records = join(at.project, ".amc", "records");
  mkdirSync(records, { recursive: true });
  writeFileSync(join(records, "large"), randomBytes(2 * 1024 ** 2));
  stall.call = call;
  const result = await send();
  expect(result.status).toBe(409);
  expect(result.json).toMatchObject({ code: "COPY_TIMEOUT" });
  const seconds = Number(readFileSync(stall.deadline, "utf8")) / 1000;
  expect(seconds).toBeGreaterThan(60);
  expect(result.json?.error).toContain(`timed out after ${seconds} seconds. Try again when the computer is less busy.`);
  expect(result.body).not.toContain("private location");
  expect(listCopies(at.project)).toEqual([]);
});

test("a copy only wraps its locked files, because they cannot shrink", async () => {
  const copy = readFileSync(join(copyFolder(), (await makeCopy(at.project, password)).file));
  // Packed again, the list of the files beside them would shrink.
  expect(copy.length).toBeGreaterThan(gunzipSync(copy).length);
});

test("trying a copy reports a timeout separately from a wrong password or damaged file", async () => {
  const { file } = await makeCopy(at.project, password);
  stall.call = 1;
  const result = await send(file);
  expect(result.status).toBe(409);
  expect(result.json).toMatchObject({ code: "COPY_TIMEOUT" });
  expect(result.json?.error).toContain("timed out after 60 seconds. Try again when the computer is less busy.");
});

test("Studio answers others while it looks into a copy", async () => {
  const { file } = await makeCopy(at.project, password);
  stall.hold = 1_000;
  let answers = 0;
  const others = setInterval(() => { answers++; }, 20);
  try { expect((await send(file)).status).toBe(200); } finally { clearInterval(others); }
  expect(answers).toBeGreaterThan(10);
});

test("trying a prepared file starts no archive program and blames the file", async () => {
  const { file } = await makeCopy(at.project, password);
  // Its only entry claims to be 8 GB large.
  const entry = Buffer.alloc(1536);
  entry.write("manifest.json", 0);
  entry.write("77777777777", 124);
  entry.write("0", 156);
  writeFileSync(join(copyFolder(), file), gzipSync(entry));
  stall.call = 1;
  vi.mocked(spawnSync).mockClear();
  const result = await send(file);
  expect(result.status).toBe(409);
  expect(result.json).toMatchObject({ code: "COPY_BROKEN", error: expect.not.stringContaining("busy") });
  expect(vi.mocked(spawnSync)).not.toHaveBeenCalled();
  expect(existsSync(stall.deadline)).toBe(false);
});
