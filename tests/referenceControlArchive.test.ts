import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { checkpointProgram } from "../qualification/reference-deployment/checks/controlArchive.mjs";

const digest = createHash("sha256").update("/data/amc").digest("hex");
const roots: string[] = [];
function temporary() {
  const path = mkdtempSync(join(tmpdir(), "amc-control-archive-"));
  roots.push(path);
  return path;
}
afterEach(() => { for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true }); });
function transfer(root: string, input?: Buffer) {
  return spawnSync(process.execPath, ["-e", checkpointProgram, input ? "restore" : "capture"],
    { input, env: { AMC_CONTROL_CHECKPOINT_DIR: join(root, "control-checkpoints") } });
}

test.each([
  ["flat", ["control-checkpoints", digest]],
  ["shards", ["control-checkpoints", "shards", ...digest.match(/.{1,3}/g)!]],
  ["sibling", ["control-checkpoints.shards", ...digest.match(/.{1,3}/g)!]],
  ["legacy sibling", ["control-checkpoints.shards", ...digest]]
] as const)("moves only this workspace's %s checkpoint and keeps original bytes", (_name, parts) => {
  const source = temporary(), target = temporary();
  const own = join(...parts, "kill-switch");
  const other = join("control-checkpoints", "f".repeat(64), "other");
  for (const dir of [own, other]) mkdirSync(join(source, dir), { recursive: true });
  writeFileSync(join(source, own, "receipt.json"), Buffer.from([0, 1, 2, 255]));
  writeFileSync(join(source, other, "receipt.json"), "do not export");
  const captured = transfer(source);
  expect(captured.status, captured.stderr.toString()).toBe(0);
  const restored = transfer(target, captured.stdout);
  expect(restored.status, restored.stderr.toString()).toBe(0);
  expect(readFileSync(join(target, own, "receipt.json"))).toEqual(Buffer.from([0, 1, 2, 255]));
  expect(existsSync(join(target, other))).toBe(false);
  expect(transfer(target, captured.stdout).status).not.toBe(0);
});

test("fails closed on linked checkpoint directories or paths outside the chosen workspace", () => {
  const source = temporary(), other = temporary();
  mkdirSync(join(source, "control-checkpoints"));
  symlinkSync(other, join(source, "control-checkpoints", digest), "dir");
  expect(transfer(source).status).not.toBe(0);
  const target = temporary();
  const otherWorkspace = ["control-checkpoints", "b".repeat(64), "policy"];
  for (const parts of [["..", "outside"], otherWorkspace, ["control-checkpoints", digest, "..", "file"]]) {
    expect(transfer(target, Buffer.from(JSON.stringify([[parts, "AA=="]]))).status).not.toBe(0);
  }
  expect(existsSync(join(target, ...otherWorkspace))).toBe(false);
});
