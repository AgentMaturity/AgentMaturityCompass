import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { homeFolder } from "../../src/setup/homeFolder.js";

afterEach(() => vi.unstubAllEnvs());
function home() {
  const root = mkdtempSync(join(tmpdir(), "first-home-"));
  vi.stubEnv("HOME", root);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, ".amc/checkpoints"));
  return root;
}
test("only the home commands move, only starters make folders, down finds the same workspace", () => {
  const root = home(), path = join(root, "AMC");
  expect(homeFolder("user init", root)).toBeNull();
  expect(homeFolder("", tmpdir())).toBeNull();
  for (const name of ["account","status","down"]) expect(() => homeFolder(name,root)).toThrow(/folder/);
  expect(existsSync(path)).toBe(false);
  expect(homeFolder("",root)).toBeNull();
  expect(homeFolder("menu",root)).toBe(path);
  expect(lstatSync(path).mode & 0o777).toBe(0o700);
  mkdirSync(join(path,".amc"));
  writeFileSync(join(path,".amc/amc.config.yaml"),"");
  expect(homeFolder("down",root)).toBe(path);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(tmpdir(),"outside"));
  expect(homeFolder("up",root)).toBeNull();
});
test.each(["file","link","busy","foreign","amc"])("passes over %s", kind => {
  const root = home(), path = join(root, kind === "amc" ? "amc" : "AMC");
  if (kind === "file") writeFileSync(path,"");
  else if (kind === "link") symlinkSync(tmpdir(),path);
  else { mkdirSync(path); if (kind !== "foreign") writeFileSync(join(path,"work"),""); }
  if (kind === "foreign" && process.getuid) {
    const other = vi.spyOn(process, "getuid").mockReturnValue(process.getuid() + 1);
    try { expect(() => homeFolder("down", root)).toThrow(/folder/); } finally { other.mockRestore(); }
    return;
  }
  const fallback = join(root,"AMC-workspace");
  if (kind === "amc" && !existsSync(join(root,"AMC"))) return;
  expect(homeFolder("chat", root)).toBe(fallback);
  writeFileSync(join(fallback,"work"),"");
  expect(() => homeFolder("up",root)).toThrow(/Make an empty folder/);
});

test("bare amc without a person at a terminal makes no folder in the home", () => {
  const root = mkdtempSync(join(tmpdir(), "first-home-"));
  const env = { PATH: process.env.PATH, HOME: root, AMC_HOME: join(root, ".amc"), AMC_CREDENTIALS_FILE: join(root, "credentials.json"),
    AMC_NO_AUTO_REBUILD: "1", AMC_VAULT_REMEMBER: "0" };
  const result = spawnSync(process.execPath, [resolve("dist/cli.js")], { cwd: root, env, input: "", encoding: "utf8" });
  expect(result.status, result.stdout).toBe(1);
  expect(existsSync(join(root, "AMC"))).toBe(false);
}, 120000);

test("the folder of the example is known again, and a real workspace comes first", () => {
  const root = home(), path = join(root, "AMC"), other = join(root, "AMC-workspace");
  mkdirSync(join(path, ".amc/studio-demo-host"), { recursive: true });
  for (const command of ["up", "chat", "menu", "status", "down"]) expect(homeFolder(command, root), command).toBe(path);
  mkdirSync(join(other, ".amc"), { recursive: true });
  writeFileSync(join(other, ".amc/amc.config.yaml"), "");
  expect(homeFolder("up", root)).toBe(other);
});
