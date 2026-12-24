/// <reference types="node" />
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { Command } from "commander";
import { afterEach, expect, test, vi } from "vitest";
import { beforeCommandUpdate, beforeServiceUpdate, studioUpdateEnv, withHistoryUpdate, withUpdateNotice } from "../../src/setup/updateNotice.js";
import { probeUpdate, updateMark, updateMessage } from "../../src/setup/updateProbe.js";

// A developer may run this suite in a container. Both marker files answer from here.
const box = vi.hoisted(() => ({ container: false }));
vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, existsSync: (path: string) =>
    ["/.dockerenv", "/run/.containerenv"].includes(path) ? box.container : fs.existsSync(path) };
});
const roots: string[] = [];
const folder = (prefix: string) => { const path = mkdtempSync(join(tmpdir(), prefix)); roots.push(path); return path; };
afterEach(() => {
  box.container = false;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function oldHistory() {
  const workspace = join(folder("review-update-"), "workspace");
  const history = join(workspace, ".amc/keys/monitor_history.json");
  mkdirSync(join(workspace, ".amc/keys"), { recursive: true });
  writeFileSync(history, "[]");
  const command = new Command().option("--workspace <path>").option("--yes").parse(["--workspace", workspace, "--yes"], { from: "user" });
  const tell = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  vi.stubEnv("AMC_UPDATE_REVIEW", undefined);
  return { workspace, history, command, tell, mark: join(workspace, updateMark) };
}

test("preview commands skip updates and service startup carries the reviewed digest exactly once", async () => {
  const { workspace, command, tell, mark } = oldHistory();
  const notice = probeUpdate(workspace, true).notice!;
  await beforeCommandUpdate("backup preview", command, false);
  expect(tell).not.toHaveBeenCalled();
  await beforeCommandUpdate("studio start", command, false);
  expect(tell).toHaveBeenCalledWith(updateMessage + "\n" + notice.command + "\n");
  expect(studioUpdateEnv(workspace).AMC_UPDATE_REVIEW).toBe(notice.digest);
  beforeServiceUpdate(workspace);
  expect(tell).toHaveBeenCalledTimes(1);
  expect(existsSync(mark)).toBe(false);
  expect(withHistoryUpdate(workspace, () => "reviewed")).toBe("reviewed");
  expect(readFileSync(mark, "utf8")).toBe("reviewed\n");
  expect(withUpdateNotice(workspace, false, () => readFileSync(mark, "utf8"))).toBe("pending\n");
  expect(readFileSync(mark, "utf8")).toBe("done\n");
  expect(studioUpdateEnv(workspace).AMC_UPDATE_REVIEW).toBeUndefined();
});

test("a changed history blocks the operation and a stale inherited approval cannot replace the new review", async () => {
  const { workspace, command, history, mark } = oldHistory();
  beforeServiceUpdate(workspace, false);
  vi.stubEnv("AMC_UPDATE_REVIEW", studioUpdateEnv(workspace).AMC_UPDATE_REVIEW);
  writeFileSync(history, '[{"changed":true}]');
  const operation = vi.fn();
  expect(() => withHistoryUpdate(workspace, operation)).toThrow("records changed");
  expect(operation).not.toHaveBeenCalled();
  await expect(beforeCommandUpdate("backup create", command, false)).rejects.toThrow("records changed");
  expect(existsSync(mark)).toBe(false);
});

test("a failed update drops the review and a retry issues a fresh warning", () => {
  const { workspace, tell, mark } = oldHistory();
  beforeServiceUpdate(workspace);
  expect(() => withUpdateNotice(workspace, true, () => { throw new Error("interrupted"); })).toThrow("interrupted");
  expect(existsSync(mark)).toBe(false);
  expect(studioUpdateEnv(workspace).AMC_UPDATE_REVIEW).toBeUndefined();
  expect(withUpdateNotice(workspace, true, () => 7)).toBe(7);
  expect(tell).toHaveBeenCalledTimes(2);
  expect(readFileSync(mark, "utf8")).toBe("done\n");
});

/** A person at a terminal. The exit is recorded and stops the command, as the real one would. */
function terminal(answer: string) {
  for (const name of ["CI", "AMC_CONTAINER", "KUBERNETES_SERVICE_HOST"]) vi.stubEnv(name, undefined);
  const input = Object.assign(Readable.from([answer]), { isTTY: true });
  vi.spyOn(process, "stdin", "get").mockReturnValue(input as unknown as typeof process.stdin);
  const exit = vi.spyOn(process, "exit").mockImplementation(code => { throw new Error("exit " + code); });
  return { input, exit };
}
const plain = (workspace: string, ...flags: string[]) => new Command().option("--workspace <path>").option("--yes").option("--dry-run")
  .option("--example").option("--apply").parse(["--workspace", workspace, ...flags], { from: "user" });

test.each(["\n", "no\n", ""])("a person who does not agree (%j) leaves the records as they are", async answer => {
  const { workspace, mark, tell } = oldHistory();
  terminal(answer);
  await expect(beforeCommandUpdate("backup create", plain(workspace), false)).rejects.toThrow("exit 0");
  expect(tell).toHaveBeenLastCalledWith("Back [Enter] / Go on [y] ");
  expect(studioUpdateEnv(workspace).AMC_UPDATE_REVIEW).toBeUndefined();
  expect(existsSync(mark)).toBe(false);
});

test.each(["y\n", " Go on \n"])("a person who agrees (%j) is asked once and the review counts", async answer => {
  const { workspace } = oldHistory();
  const { exit } = terminal(answer);
  const { digest } = probeUpdate(workspace, false).notice!;
  await beforeCommandUpdate("backup create", plain(workspace), false);
  expect(exit).not.toHaveBeenCalled();
  expect(studioUpdateEnv(workspace).AMC_UPDATE_REVIEW).toBe(digest);
});

test.each(["--yes", "CI", "container"])("nobody is asked with %s, but the notice still appears", async kind => {
  const { workspace, tell } = oldHistory();
  const { input } = terminal("");
  if (kind === "CI") vi.stubEnv("CI", "true");
  box.container = kind === "container";
  const read = vi.spyOn(input, "read");
  await beforeCommandUpdate("backup create", plain(workspace, ...(kind === "--yes" ? [kind] : [])), false);
  expect(read).not.toHaveBeenCalled();
  expect(tell).toHaveBeenCalledTimes(1);
  expect(tell).toHaveBeenCalledWith(expect.stringContaining(updateMessage));
});

test("commands that only look, only try or print an example say nothing; applying a preview does", async () => {
  const { workspace, tell } = oldHistory();
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
  await beforeCommandUpdate("backup create", plain(workspace, "--dry-run"), false);
  await beforeCommandUpdate("backup create", plain(workspace, "--example"), false);
  await beforeCommandUpdate("policy status", plain(workspace), false);
  await beforeCommandUpdate("", plain(workspace), false);
  expect(tell).not.toHaveBeenCalled();
  terminal("y\n");
  await beforeCommandUpdate("policy preview", plain(workspace, "--apply"), false);
  expect(tell).toHaveBeenCalledWith(expect.stringContaining(updateMessage));
});
