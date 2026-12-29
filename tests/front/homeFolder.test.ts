import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { homeFolder, workFolder } from "../../src/setup/homeFolder.js";

const io = vi.hoisted(() => ({ operator: vi.fn(), prompt: vi.fn(), ask: vi.fn(), proxy: vi.fn(() => process.env) }));
vi.mock("../../src/cli/throughProxy.js", async original => ({ ...await original<object>(), proxyEnvironment: io.proxy }));
vi.mock("../../src/vault/operatorContext.js", async original => ({ ...await original<object>(), interactiveOperator: io.operator }));
vi.mock("inquirer", async original => {
  const real = await original<typeof import("inquirer")>();
  return { ...real, default: { ...real.default, createPromptModule: io.ask } };
});

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.resetAllMocks(); });
function home() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "first-home-")));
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

function nested() {
  const parent = join(home(), "project"), child = join(parent, "src");
  mkdirSync(join(parent, ".amc"), { recursive: true });
  writeFileSync(join(parent, ".amc/amc.config.yaml"), "");
  mkdirSync(child);
  return { parent, child };
}

test.each(["ask", "pass make", "pass list", "pass end", "review"])("%s offers the parent through the error stream and respects either answer", async command => {
  const { parent, child } = nested();
  io.operator.mockReturnValue({ ok: true });
  io.ask.mockReturnValue(io.prompt);
  io.prompt.mockResolvedValueOnce({ there: true }).mockResolvedValueOnce({ there: false });
  await expect(workFolder(command, child)).resolves.toBe(parent);
  expect(io.ask).toHaveBeenCalledExactlyOnceWith({ input: process.stdin, output: process.stderr });
  expect(io.prompt).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ type: "confirm", message: expect.stringContaining("project, has AMC already.") })]);
  await expect(workFolder(command, child)).resolves.toBeNull();
  expect(existsSync(join(child, ".amc"))).toBe(false);
});

test.each(["ask", "pass list", "review"])("%s tells a script once and leaves it in the folder it named", async command => {
  const { child } = nested(), below = join(child, "more");
  mkdirSync(below);
  io.operator.mockReturnValue({ ok: false });
  const say = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  await expect(workFolder(command, below)).resolves.toBeNull();
  expect(say).toHaveBeenCalledExactlyOnceWith("A folder above, project, has AMC already. AMC stays in this folder.\n");
  mkdirSync(join(below, ".amc"));
  await expect(workFolder(command, below)).resolves.toBeNull();
  await expect(workFolder("user list", child)).resolves.toBeNull();
  expect(say).toHaveBeenCalledOnce();
  expect(io.ask).not.toHaveBeenCalled();
});

test("only the process that asks the AI offers the folder choice", async () => {
  const { parent, child } = nested();
  io.operator.mockReturnValue({ ok: true });
  io.proxy.mockReturnValueOnce({ NODE_USE_ENV_PROXY: "1" });
  io.ask.mockReturnValue(io.prompt);
  io.prompt.mockResolvedValue({ there: true });
  await expect(workFolder("ask", child)).resolves.toBeNull();
  await expect(workFolder("ask", child)).resolves.toBe(parent);
  expect(io.prompt).toHaveBeenCalledOnce();
});
