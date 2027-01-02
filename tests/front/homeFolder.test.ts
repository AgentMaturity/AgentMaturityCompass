import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import inquirer from "inquirer";
import { afterEach, expect, test, vi } from "vitest";
import { homeFolder, workFolder } from "../../src/setup/homeFolder.js";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";

const io = vi.hoisted(() => ({ operator: vi.fn(), prompt: vi.fn(), ask: vi.fn(), proxy: vi.fn(() => process.env) }));
vi.mock("../../src/cli/throughProxy.js", async original => ({ ...await original<object>(), proxyEnvironment: io.proxy }));
vi.mock("../../src/vault/operatorContext.js", async original => {
  const real = await original<typeof import("../../src/vault/operatorContext.js")>();
  return { ...real, interactiveOperator: (...args: Parameters<typeof real.interactiveOperator>) =>
    io.operator(...args) ?? real.interactiveOperator(...args) };
});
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

test.each(["--yes", "init"])("amc %s asks for a work folder before setting up any records at home", command => {
  const root = home();
  const env = { PATH: process.env.PATH, HOME: root, AMC_HOME: join(root, ".config/amc"), AMC_NO_AUTO_REBUILD: "1", NO_COLOR: "1" };
  const result = spawnSync(process.execPath, [resolve("dist/cli.js"), command], { cwd: root, env, input: "", encoding: "utf8" });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain("your home folder. Go to a folder that you work in, and type the same there.");
  expect(result.stderr).not.toMatch(/residency|checkpoint/i);
  expect(existsSync(join(root, ".amc"))).toBe(false);
}, 120000);

test("the folder of the example is known again, and a real workspace comes first", () => {
  const root = home(), path = join(root, "AMC"), other = join(root, "AMC-workspace");
  mkdirSync(join(path, ".amc/studio-demo-host"), { recursive: true });
  for (const command of ["up", "chat", "menu", "status", "down"]) expect(homeFolder(command, root), command).toBe(path);
  mkdirSync(join(other, ".amc"), { recursive: true });
  writeFileSync(join(other, ".amc/amc.config.yaml"), "");
  expect(homeFolder("up", root)).toBe(other);
});


async function terminalFolder(command: string, folder: string, yes: boolean | "cancel" = false, args: string[] = []) {
  const prompt = vi.spyOn(inquirer, "prompt");
  if (yes === "cancel") prompt.mockRejectedValue(new Error("Ctrl+C"));
  else prompt.mockResolvedValue({ there: yes });
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const streams = [process.stdin, process.stdout].map(stream => ({ stream, tty: Object.getOwnPropertyDescriptor(stream, "isTTY") }));
  const argv = process.argv;
  try {
    process.argv = ["node", "amc", command, ...args];
    for (const name of AGENT_ENV_MARKERS) vi.stubEnv(name, undefined);
    for (const { stream } of streams) Object.defineProperty(stream, "isTTY", { configurable: true, value: true });
    const where = await workFolder(command, folder);
    return { where, asked: prompt.mock.calls.length, lines: log.mock.calls.flat() };
  } finally {
    process.argv = argv;
    for (const { stream, tty } of streams) {
      if (tty) Object.defineProperty(stream, "isTTY", tty);
      else Reflect.deleteProperty(stream, "isTTY");
    }
    prompt.mockRestore();
    log.mockRestore();
  }
}

test("workFolder follows the home choice for a pipe", async () => {
  const root = home();
  const tty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  try {
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: false });
    expect(await workFolder("chat", root)).toBe(homeFolder("chat", root));
  } finally {
    if (tty) Object.defineProperty(process.stdout, "isTTY", tty);
    else Reflect.deleteProperty(process.stdout, "isTTY");
  }
});

test.each(["chat", "up"])("workFolder lets %s name its folder once", async command => {
  const root = home();
  expect(await terminalFolder(command, root)).toEqual({ where: join(root, "AMC"), asked: 0,
    lines: command === "up" ? [] : [expect.stringContaining("AMC works in ~/AMC")] });
});

test.each(["yes", "no", "foreign", "link", "empty", "mcp-config"])("workFolder checks the parent before chat for %s", async kind => {
  const root = join(home(), "project"), child = join(root, "part"), path = join(root, ".amc");
  mkdirSync(child, { recursive: true });
  if (kind === "link") symlinkSync(child, path, "dir");
  else mkdirSync(path);
  if (kind !== "empty") writeFileSync(join(path, "amc.config.yaml"), "");
  const uid = kind === "foreign" && process.getuid ? vi.spyOn(process, "getuid").mockReturnValue(process.getuid() + 1) : null;
  try {
    const result = await terminalFolder("chat", child, kind !== "no", kind === "mcp-config" ? ["--mcp-config", "x"] : []);
    expect(result.asked).toBe(["yes", "no"].includes(kind) ? 1 : 0);
    expect(result.where).toBe(kind === "yes" ? realpathSync(root) : null);
  } finally { uid?.mockRestore(); }
});

function nested() {
  const parent = join(home(), "project"), child = join(parent, "src");
  mkdirSync(join(parent, ".amc"), { recursive: true });
  writeFileSync(join(parent, ".amc/amc.config.yaml"), "");
  mkdirSync(child);
  return { parent, child };
}

test.each([
  ["ask", 3], ["review", 3], ["pass make", 3], ["pass list", 3], ["pass end", 3],
  ["chat", 0], ["menu", 0], ["up", 0]
] as const)("%s returns its stop code on Ctrl+C at the folder choice", async (command, code) => {
  const { child } = nested();
  io.operator.mockReturnValue({ ok: true });
  io.ask.mockReturnValue(io.prompt.mockRejectedValue(new Error("Ctrl+C")));
  const exit = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("stopped"); });
  const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const errors = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  await expect(terminalFolder(command, child, "cancel")).rejects.toThrow("stopped");
  expect(exit).toHaveBeenCalledExactlyOnceWith(code);
  expect(code === 0 ? output : errors).toHaveBeenCalledExactlyOnceWith("Nothing was started.\n");
  expect(code === 0 ? errors : output).not.toHaveBeenCalled();
});

test.each(["ask", "pass make", "pass list", "pass end", "review"])("%s offers the parent through the error stream and respects either answer", async command => {
  const { parent, child } = nested();
  io.operator.mockReturnValue({ ok: true });
  io.ask.mockReturnValue(io.prompt);
  io.prompt.mockResolvedValueOnce({ there: true }).mockResolvedValueOnce({ there: false });
  await expect(workFolder(command, child)).resolves.toBe(parent);
  expect(io.ask).toHaveBeenCalledExactlyOnceWith({ input: process.stdin, output: process.stderr });
  expect(io.prompt).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ type: "confirm", message: "The folder above, project, has AMC already. Work there?" })]);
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
