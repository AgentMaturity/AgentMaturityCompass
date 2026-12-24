import { afterEach, expect, test, vi } from "vitest";
import { helperEnv, macInstallation } from "../../src/acp/client/helperMac.js";
import { installed, codexRequirement } from "../../src/llm/providers/codexApp.js";

const os = vi.hoisted(() => ({
  signer: vi.fn(), home: "/fixture/home", redirected: false, changed: "", writable: "", links: 1n,
  binary: "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"
}));
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(), execFileSync: os.signer }));
vi.mock("node:os", async original => ({ ...await original<typeof import("node:os")>(), userInfo: () => ({ homedir: os.home }) }));
vi.mock("node:fs", async original => {
  const fs = await original<typeof import("node:fs")>();
  // File metadata from the OS boundary, including the admin group on /Applications.
  const realpathSync = Object.assign((path: string) => fs.realpathSync(path), {
    native: (path: string) => path === os.binary ? (os.redirected ? "/redirect" : path) : fs.realpathSync.native(path)
  });
  return { ...fs, realpathSync, lstatSync: (path: string, options?: Parameters<typeof fs.lstatSync>[1]) => {
    if (!os.binary.startsWith(path) || !options?.bigint) return fs.lstatSync(path, options);
    const applications = path === "/Applications", file = path === os.binary;
    return { dev: 1n, ino: 2n, ctimeNs: path === os.changed ? 4n : 3n, mode: path === os.writable ? 0o777n : applications ? 0o775n : 0o755n,
      uid: file ? BigInt(process.getuid!()) : 0n, gid: applications ? 80n : 0n, nlink: os.links,
      isFile: () => file, isDirectory: () => !file };
  } };
});

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  os.signer.mockReset();
  os.redirected = false;
  os.links = 1n;
  os.writable = os.changed = "";
  vi.unstubAllEnvs();
});

test("only a stable, signed program is offered and its check excludes inherited credentials", () => {
  Object.defineProperty(process, "platform", { value: "darwin" });
  vi.stubEnv("HOME", os.home);
  expect(helperEnv(os.home)).toEqual({ HOME: os.home, PATH: "/usr/bin:/bin", LC_ALL: "C" });
  const mac = macInstallation();
  expect(mac?.path).toBe(installed);
  expect(os.signer).toHaveBeenCalledWith("/usr/bin/codesign", ["--verify", "--strict", codexRequirement, installed],
    expect.objectContaining({ env: helperEnv(os.home), shell: false, stdio: "ignore", cwd: "/" }));
  expect(mac?.current()).toBe(true);
  os.changed = "/Applications/ChatGPT.app";
  expect(mac?.current()).toBe(false);
  os.redirected = true;
  expect(mac?.current()).toBe(false);
});

test("unsafe paths, mismatched homes and other platforms stop before the signature check", () => {
  Object.defineProperty(process, "platform", { value: "linux" });
  expect(macInstallation()).toBeNull();
  Object.defineProperty(process, "platform", { value: "darwin" });
  vi.stubEnv("HOME", "/other");
  expect(macInstallation()).toBeNull();
  vi.stubEnv("HOME", os.home);
  os.redirected = true;
  expect(macInstallation()).toBeNull();
  os.redirected = false;
  os.links = 2n;
  expect(macInstallation()).toBeNull();
  os.links = 1n;
  os.writable = "/Applications";
  expect(macInstallation()).toBeNull();
  os.writable = installed;
  expect(macInstallation()).toBeNull();
  expect(os.signer).not.toHaveBeenCalled();
});

test("a replacement during signature verification and a rejected signature both fail closed", () => {
  Object.defineProperty(process, "platform", { value: "darwin" });
  vi.stubEnv("HOME", os.home);
  os.signer.mockImplementationOnce(() => { os.changed = installed; }).mockImplementationOnce(() => { throw new Error("invalid"); });
  expect(macInstallation()).toBeNull();
  expect(macInstallation()).toBeNull();
  expect(os.signer).toHaveBeenCalledTimes(2);
});
