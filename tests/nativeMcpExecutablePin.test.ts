import { copyFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mcpExecutablePinSchema, reviewMcpExecutable, withVerifiedMcpExecutable } from "../src/mcp/mcpExecutablePin.js";
import { NativeMcpStdioTransport } from "../src/mcp/nativeMcpStdioTransport.js";
import { sha256Hex } from "../src/utils/hash.js";

let cwd: string;
beforeEach(() => { cwd = realpathSync(mkdtempSync(join(tmpdir(), "amc-mcp-executable-"))); });
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

function pinFile(path: string) {
  return { path: realpathSync(path), sha256: sha256Hex(readFileSync(path)) };
}

function fixtureBinary(name: string, source = "/usr/bin/true"): string {
  const path = join(cwd, name);
  copyFileSync(source, path);
  chmodSync(path, 0o755);
  return path;
}

async function expectRefused(command: string, args: string[], executable: ReturnType<typeof pinFile>, script?: ReturnType<typeof pinFile>) {
  const launch = { command, args, cwd, env: {}, maxBufferSize: 64 * 1024, onStderr: () => undefined,
    executablePin: { kind: "files" as const, executable, ...(script === undefined ? {} : { script }) } };
  const transport = new NativeMcpStdioTransport(launch);
  try { await expect(transport.start()).rejects.toThrow("changed since review"); }
  finally { await transport.close(); }
}

describe.skipIf(process.platform === "win32")("native MCP stdio executable admission", () => {
  it("refuses an executable replaced at the same resolved path", async () => {
    const command = fixtureBinary("server");
    const executable = pinFile(command);
    renameSync(fixtureBinary("replacement", "/usr/bin/false"), command);
    await expectRefused(command, [], executable);
  });

  it("refuses a changed interpreter script before spawning", async () => {
    const path = join(cwd, "server.mjs");
    writeFileSync(path, "process.stdout.write('original');");
    const script = pinFile(path);
    writeFileSync(path, "process.stdout.write('replacement');");
    await expectRefused(process.execPath, ["server.mjs"], pinFile(process.execPath), script);
  });

  it("refuses a retargeted symlink even when both binaries have the same bytes", async () => {
    const command = join(cwd, "server");
    symlinkSync(fixtureBinary("reviewed"), command);
    const executable = pinFile(command);
    unlinkSync(command);
    symlinkSync(fixtureBinary("other"), command);
    await expectRefused(command, [], executable);
  });

  it("pins the PATH-resolved interpreter and relative script that launch uses", () => {
    const runtime = join(cwd, "runtime");
    mkdirSync(runtime);
    const command = join(cwd, "node");
    symlinkSync(fixtureBinary("runtime/node", process.execPath), command);
    const script = join(cwd, "server.mjs");
    writeFileSync(script, "process.stdout.write('reviewed');");
    const launch = { command: "node", args: ["--", "server.mjs"], cwd, env: { PATH: "." } };
    const pin = reviewMcpExecutable(launch, false);
    expect(pin).toEqual({ kind: "files", classification: "native-v2", executable: pinFile(command), script: pinFile(script) });
    expect(mcpExecutablePinSchema.parse(pin)).toEqual(pin);
    expect(withVerifiedMcpExecutable(launch, pin, checked => checked.command)).toBe(realpathSync(command));
  });

  it("flags inline Node source even when its arguments are signed", () => {
    const launch = { command: process.execPath, args: ["-e", "process.exit(0)"], cwd, env: {} };
    expect(() => reviewMcpExecutable(launch, false)).toThrow("explicit acknowledgement");
    expect(reviewMcpExecutable(launch, true)).toEqual({ kind: "acknowledged-unpinned", launcher: "indirect launcher" });
  });

  it("starts the reviewed executable and serves an unchanged script", async () => {
    const script = join(cwd, "server.mjs");
    writeFileSync(script, `console.log(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { state: "reviewed" } }));`);
    const launch = { command: process.execPath, args: ["server.mjs"], cwd, env: {}, maxBufferSize: 64 * 1024, onStderr: () => undefined };
    const pin = reviewMcpExecutable(launch, false);
    const transport = new NativeMcpStdioTransport({ ...launch, executablePin: pin });
    try {
      const message = new Promise(resolve => { transport.onmessage = resolve; });
      await transport.start();
      expect(await message).toEqual({ jsonrpc: "2.0", id: 1, result: { state: "reviewed" } });
    } finally { await transport.close(); }
  });

  it("does not classify unidentifiable interpreter entry points as pinned", () => {
    const launch = { command: process.execPath, args: ["--require", "preload.js", "server.js"], cwd, env: {} };
    expect(() => reviewMcpExecutable(launch, false)).toThrow("explicit acknowledgement");
    expect(reviewMcpExecutable(launch, true)).toEqual({ kind: "acknowledged-unpinned", launcher: "indirect launcher" });
  });

  it("requires acknowledgement when an interpreter runs a package-runner shim", () => {
    writeFileSync(join(cwd, "npm-cli.js"), "process.exit(0)");
    symlinkSync(join(cwd, "npm-cli.js"), join(cwd, "runner.js"));
    const launch = { command: process.execPath, args: ["runner.js", "exec", "package"], cwd, env: {} };
    expect(() => reviewMcpExecutable(launch, false)).toThrow("explicit acknowledgement");
    expect(reviewMcpExecutable(launch, true)).toEqual({ kind: "acknowledged-unpinned", launcher: "npm" });
  });

  it("refuses nonregular and oversized inputs before hashing them", () => {
    expect(() => reviewMcpExecutable({ command: cwd, args: [], cwd, env: {} }, false)).toThrow("could not read");
    const command = join(cwd, "oversized");
    writeFileSync(command, "", { mode: 0o755 });
    truncateSync(command, 257 * 1024 * 1024);
    expect(() => reviewMcpExecutable({ command, args: [], cwd, env: {} }, false)).toThrow("could not read");
  });

  it("refuses and reports when an acknowledged runner can no longer be identified", () => {
    const command = fixtureBinary("server");
    const start = vi.fn(), onRefusal = vi.fn();
    const acknowledged = reviewMcpExecutable({ command: "npx", args: [], cwd, env: {} }, true);
    expect(() => withVerifiedMcpExecutable({ command, args: [], cwd, env: {} }, acknowledged, start, onRefusal)).toThrow("changed since review");
    expect(onRefusal).toHaveBeenCalledWith(expect.objectContaining({ code: "mcp-executable-mismatch", detail: "launcher" }));
    expect(start).not.toHaveBeenCalled();
  });
});

it.each([
  ["npx", ["example"]], ["uvx", ["example"]], ["pnpm", ["dlx", "example"]], ["bunx", ["example"]],
  ["docker", ["run", "example"]], ["npm", ["exec", "example"]], ["yarn", ["dlx", "example"]],
] as const)("requires explicit acknowledgement for %s", (command, args) => {
  const launch = { command, args, cwd, env: {} };
  expect(() => reviewMcpExecutable(launch, false)).toThrow("explicit acknowledgement");
  const pin = reviewMcpExecutable(launch, true);
  expect(mcpExecutablePinSchema.parse(pin)).toEqual({ kind: "acknowledged-unpinned", launcher: command });
  expect(withVerifiedMcpExecutable(launch, pin, checked => checked.command)).toBe(command);
});

describe.skipIf(process.platform === "win32")("stdio executable pin classifications", () => {
  it.each([
    ["npx", ["pkg"]], ["npm", ["exec", "pkg"]], ["pnpm", ["dlx", "pkg"]], ["yarn", ["dlx", "pkg"]],
    ["bunx", ["pkg"]], ["uvx", ["pkg"]], ["uv", ["run", "app"]], ["pipx", ["run", "pkg"]],
    ["docker", ["run", "image"]], ["docker", ["compose", "up"]], ["podman", ["run", "image"]],
    ["deno", ["run", "app.ts"]], ["go", ["run", "app.go"]], ["cargo", ["run"]],
    ["java", ["-jar", "app.jar"]], ["php", ["app.php"]], ["dotnet", ["app.dll"]],
    ["make", ["serve"]], ["conda", ["run", "app"]], ["poetry", ["run", "app"]], ["pipenv", ["run", "app"]],
    ["rye", ["run", "app"]], ["hatch", ["run", "app"]], ["tsx", ["app.ts"]], ["ts-node", ["app.ts"]],
    ["env", ["npx", "pkg"]], ["nice", ["npx", "pkg"]], ["timeout", ["1", "npx", "pkg"]],
    ["nohup", ["npx", "pkg"]], ["stdbuf", ["-o0", "npx"]], ["xargs", ["npx"]], ["time", ["npx"]],
    ["doas", ["npx"]], ["sudo", ["npx"]], ["arch", ["-arm64", "npx"]], ["ssh", ["host", "app"]],
    ["kubectl", ["run", "app"]], ["nerdctl", ["run", "image"]], ["Rscript", ["app.R"]],
    ["pypy3", ["app.py"]], ["awk", ["-f", "app.awk"]], ["bun", ["x", "pkg"]],
    ["sh", ["app.sh"]], ["sh", ["-c", "exit 0"]],
    ["node", ["-r", "preload.js", "app.js"]], ["node", ["--import", "preload.js", "app.js"]],
    ["node", ["-e", "process.exit(0)"]], ["python3", ["-m", "app"]], ["python3", ["-c", "pass"]],
  ] as const)("requires acknowledgement for %s %j even with native magic", (command, args) => {
    fixtureBinary(command);
    writeFileSync(join(cwd, "app.sh"), "exit 0\n");
    const launch = { command, args, cwd, env: { PATH: cwd } };
    expect(() => reviewMcpExecutable(launch, false)).toThrow("explicit acknowledgement");
    expect(reviewMcpExecutable(launch, true)).toMatchObject({ kind: "acknowledged-unpinned" });
  });

  it.each(["wrapper.sh", "myrunner", "python3", "node", "not-native"])("requires acknowledgement for the non-native file %s", name => {
    writeFileSync(join(cwd, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(cwd, "app.py"), "pass\n");
    const launch = { command: name, args: ["app.py"], cwd, env: { PATH: cwd } };
    expect(() => reviewMcpExecutable(launch, false)).toThrow("explicit acknowledgement");
    expect(reviewMcpExecutable(launch, true)).toEqual({ kind: "acknowledged-unpinned", launcher: "indirect launcher" });
  });

  it("classifies the resolved name of a native runner alias", () => {
    symlinkSync(fixtureBinary("go"), join(cwd, "launcher"));
    const launch = { command: "launcher", args: ["run", "app.go"], cwd, env: { PATH: cwd } };
    expect(() => reviewMcpExecutable(launch, false)).toThrow("explicit acknowledgement");
  });

  it.each(["NODE_OPTIONS", "NODE_PATH", "PYTHONPATH", "PYTHONSTARTUP", "RUBYOPT", "PERL5OPT",
    "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "BASH_ENV", "ENV"] as const)("uses the presence of %s without inspecting its value", name => {
    const launch = { command: fixtureBinary("server"), args: [], cwd, env: { [name]: "" } };
    expect(() => reviewMcpExecutable(launch, false)).toThrow("explicit acknowledgement");
    expect(reviewMcpExecutable(launch, true)).toEqual({ kind: "acknowledged-unpinned", launcher: "indirect launcher" });
    const start = vi.fn();
    expect(() => withVerifiedMcpExecutable(launch, { kind: "files", executable: pinFile(launch.command) }, start)).toThrow("changed since review");
    expect(start).not.toHaveBeenCalled();
  });

  it.each([["node", "app.js"], ["python3", "app.py"], ["bun", "./app.ts"]] as const)
    ("admits %s only with a native executable and an explicit script", (command, file) => {
      const executable = fixtureBinary(command), script = join(cwd, file);
      writeFileSync(script, "entry");
      const launch = { command, args: [file, "--server-option"], cwd, env: { PATH: cwd } };
      expect(reviewMcpExecutable(launch, false)).toMatchObject({ kind: "files", executable: pinFile(executable), script: pinFile(script) });
    });

  it("does not mistake a Java class file for universal Mach-O", () => {
    const command = join(cwd, "binary");
    writeFileSync(command, Buffer.from("cafebabe0000003400140a00", "hex"), { mode: 0o755 });
    expect(reviewMcpExecutable({ command, args: [], cwd, env: {} }, true))
      .toEqual({ kind: "acknowledged-unpinned", launcher: "indirect launcher" });
  });

  it("keeps the workspace as cwd for an entry file in a subdirectory", async () => {
    const directory = join(cwd, "server");
    mkdirSync(directory);
    writeFileSync(join(directory, "app.cjs"),
      'console.log(JSON.stringify({jsonrpc:"2.0",id:1,result:{workspace:process.cwd()}}));');
    const launch = { command: process.execPath, args: ["server/app.cjs"], cwd, env: {}, maxBufferSize: 65536, onStderr: () => undefined };
    const transport = new NativeMcpStdioTransport({ ...launch, executablePin: reviewMcpExecutable(launch, false) });
    try {
      const message = new Promise(resolve => { transport.onmessage = resolve; });
      await transport.start();
      expect(await message).toEqual({ jsonrpc: "2.0", id: 1, result: { workspace: cwd } });
    } finally { await transport.close(); }
  });

  it("admits native entry bytes and preserves server arguments", () => {
    const command = fixtureBinary("server");
    const launch = { command, args: ["--mode", "stdio"], cwd, env: {} };
    const pin = reviewMcpExecutable(launch, false);
    expect(pin).toMatchObject({ kind: "files", executable: pinFile(command) });
    expect(withVerifiedMcpExecutable(launch, pin, checked => checked)).toMatchObject({ command: realpathSync(command), args: launch.args });
  });
});

it.skipIf(process.platform === "win32")("passes the exact open executable to a Linux launch, starts the script by its own name and sees when it is swapped", async () => {
  const command = join(cwd, "node"), file = join(cwd, "entry.mjs");
  const binary = Buffer.from("7f454c4600000000", "hex"), script = "export {};\n";
  writeFileSync(command, binary, { mode: 0o755 });
  writeFileSync(file, script);
  const launch = { command, args: ["entry.mjs", "--server-argument"], cwd, env: {} };
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
  vi.resetModules();
  vi.doMock("node:fs", async importOriginal => {
    const real = await importOriginal<typeof import("node:fs")>();
    return { ...real, existsSync: (path: Parameters<typeof real.existsSync>[0]) => path === "/proc/self/fd" || real.existsSync(path) };
  });
  Object.defineProperty(process, "platform", { ...originalPlatform, value: "linux" });
  try {
    const helper = await import("../src/mcp/mcpExecutablePin.js");
    const pin = helper.reviewMcpExecutable(launch, false);
    helper.withVerifiedMcpExecutable(launch, pin, checked => {
      expect(checked.args).toEqual([realpathSync.native(file), "--server-argument"]);
      expect(checked.fd).toBeTypeOf("number");
      expect(readFileSync(checked.fd!)).toEqual(binary);
      expect(checked.entryKept!()).toBe(true);
      writeFileSync(file, "export const other = 1;\n");
      expect(checked.entryKept!()).toBe(false);
    });
  } finally {
    Object.defineProperty(process, "platform", originalPlatform);
    vi.doUnmock("node:fs");
    vi.resetModules();
  }
});

it.skipIf(process.platform === "win32")("checks the executable before the Windows SDK adapter starts a process", async () => {
  const command = join(cwd, "launch");
  symlinkSync(fixtureBinary("reviewed"), command);
  const start = vi.fn(async (_options: { command: string }) => undefined);
  const stderr = { on: vi.fn() };
  vi.resetModules();
  vi.doMock("../src/exec/processTree.js", async importOriginal => ({
    ...await importOriginal<typeof import("../src/exec/processTree.js")>(), usesProcessGroups: false,
  }));
  vi.doMock("@modelcontextprotocol/sdk/client/stdio.js", () => ({
    StdioClientTransport: class {
      readonly stderr = stderr;
      constructor(private readonly options: { command: string }) {}
      start() { return start(this.options); }
    },
    getDefaultEnvironment: () => ({}),
  }));
  try {
    const { createNativeMcpStdioTransport, nativeMcpLaunchInput } = await import("../src/mcp/nativeMcpStdioLaunch.js");
    const { bindMcpReview } = await import("../src/mcp/nativeMcpReviewPin.js");
    const server = { id: "fixture", command }, onStderr = vi.fn();
    const launch = nativeMcpLaunchInput(server, cwd);
    expect(() => nativeMcpLaunchInput({ ...server, command: "\0" }, cwd)).toThrow("explicit executable");
    await createNativeMcpStdioTransport(server, cwd, onStderr).start();
    expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ command }));
    const transport = createNativeMcpStdioTransport(bindMcpReview(server, { launch: reviewMcpExecutable(launch, false) }), cwd, onStderr);
    await transport.start();
    expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ command: realpathSync(command) }));
    expect(stderr.on).toHaveBeenCalledWith("data", onStderr);
    renameSync(fixtureBinary("replacement", "/usr/bin/false"), realpathSync(command));
    expect(() => transport.start()).toThrow("changed since review");
    expect(start).toHaveBeenCalledTimes(2);
  } finally {
    vi.doUnmock("../src/exec/processTree.js");
    vi.doUnmock("@modelcontextprotocol/sdk/client/stdio.js");
    vi.resetModules();
  }
});

// Round 3: a native binary whose name or arguments launch other code is never "binary pinned".
describe.skipIf(process.platform === "win32")("native launchers and launching arguments", () => {
  it.each([
    ["lua5.4", ["s.lua"]], ["tclsh-v8.6", ["s.tcl"]],
    ["gawk", ["-f", "prog.awk"]], ["mawk", ["-f", "prog.awk"]], ["lua", ["s.lua"]], ["luajit", ["s.lua"]],
    ["julia", ["s.jl"]], ["wasmtime", ["s.wasm"]], ["qemu-x86_64", ["srv"]], ["dart", ["run", "s.dart"]],
    ["swift", ["s.swift"]], ["mono", ["s.exe"]], ["tclsh", ["s.tcl"]], ["expect", ["s.exp"]],
    ["mise", ["exec", "--", "npx", "pkg"]], ["volta", ["run", "npx", "pkg"]], ["fnm", ["exec", "npx"]], ["pixi", ["run", "s"]],
    ["micromamba", ["run", "python", "s.py"]], ["flock", ["lockfile", "npx", "pkg"]], ["chroot", ["/", "npx"]],
    ["setsid", ["npx"]], ["taskset", ["1", "npx"]], ["su", ["-c", "npx"]], ["bwrap", ["npx"]], ["firejail", ["npx"]],
    ["systemd-run", ["npx"]], ["strace", ["npx"]], ["valgrind", ["npx"]], ["gdb", ["-x", "g.py"]],
    ["caffeinate", ["-i", "npx", "pkg"]], ["script", ["-q", "/dev/null", "npx", "pkg"]], ["sandbox-exec", ["-n", "no-network", "npx"]],
    ["xcrun", ["python3", "s.py"]], ["osascript", ["s.scpt"]], ["lldb", ["-s", "cmds"]], ["open", ["-a", "X"]], ["login", ["-f", "u"]],
  ] as const)("a native copy named %s %j is not pinned", (command, args) => {
    fixtureBinary(command);
    const launch = { command, args, cwd, env: { PATH: cwd } };
    expect(() => reviewMcpExecutable(launch, false)).toThrow("explicit acknowledgement");
    expect(reviewMcpExecutable(launch, true)).toEqual({ kind: "acknowledged-unpinned", launcher: "indirect launcher" });
  });

  it.skipIf(process.platform !== "darwin").each([
    ["/usr/bin/caffeinate", ["-i", "npx", "pkg"]], ["/usr/bin/script", ["-q", "/dev/null", "npx", "pkg"]],
    ["/usr/bin/sandbox-exec", ["-n", "no-network", "npx"]], ["/usr/bin/xcrun", ["python3", "s.py"]],
    ["/usr/bin/osascript", ["s.scpt"]], ["/usr/bin/lldb", ["-s", "cmds"]], ["/usr/bin/open", ["-a", "X"]],
    ["/usr/bin/login", ["-f", "u"]], ["/usr/bin/tclsh", ["s.tcl"]], ["/usr/bin/python3", ["s.py"]], ["python3", ["s.py"]],
    ["/usr/bin/git", ["daemon"]], ["/usr/bin/make", ["serve"]],
  ] as const)("the macOS system program %s %j is not pinned", (command, args) => {
    writeFileSync(join(cwd, "s.py"), "pass\n");
    const launch = { command, args, cwd, env: { PATH: "/usr/bin:/bin" } };
    expect(() => reviewMcpExecutable(launch, false)).toThrow("explicit acknowledgement");
  });

  function launchingFixture() {
    fixtureBinary("server");
    mkdirSync(join(cwd, "bin2"));
    writeFileSync(join(cwd, "bin2", "child"), "data", { mode: 0o755 });
    writeFileSync(join(cwd, "child"), "data", { mode: 0o755 });
    writeFileSync(join(cwd, "s.sh"), "#!/bin/sh\nexit 0\n", { mode: 0o644 });
    copyFileSync("/usr/bin/true", join(cwd, "copy"));
    chmodSync(join(cwd, "copy"), 0o644);
    writeFileSync(join(cwd, "x.json"), "{}\n", { mode: 0o644 });
    mkdirSync(join(cwd, "d"));
    return { PATH: `${cwd}:${join(cwd, "bin2")}` };
  }

  it.each([
    ["names a package runner", ["npx", "pkg"]], ["names a runner by path", ["/x/y/npx"]], ["names a runner in an option", ["--runner=npx"]],
    ["names an interpreter", ["python3", "s.py"]], ["names a wrapper", ["--", "nice", "app"]],
    ["is an executable file", ["./child"]], ["is a command on the launch PATH", ["--exec", "child-on-path"]],
    ["is a script without an execute bit", ["./s.sh"]], ["is a native file without an execute bit", ["--load", "./copy"]],
  ] as const)("an unlisted native server is not pinned when an argument %s", (_case, args) => {
    const env = launchingFixture();
    renameSync(join(cwd, "bin2", "child"), join(cwd, "bin2", "child-on-path"));
    const launch = { command: "server", args, cwd, env };
    expect(() => reviewMcpExecutable(launch, false)).toThrow("explicit acknowledgement");
    expect(reviewMcpExecutable(launch, true)).toEqual({ kind: "acknowledged-unpinned", launcher: "indirect launcher" });
  });

  it.each([
    [["--port", "0", "--config", "./x.json"]], [["--data-dir", "./d"]], [["/dev/null"]], [["./missing", "--name=demo"]], [[]],
  ] as const)("an unlisted native server with ordinary arguments %j stays binary pinned", args => {
    const env = launchingFixture();
    const launch = { command: "server", args, cwd, env };
    expect(reviewMcpExecutable(launch, false)).toEqual({ kind: "files", classification: "native-v2", executable: pinFile(join(cwd, "server")) });
  });

  it("refuses at launch a round-two binary pin whose arguments now start other code", () => {
    const env = launchingFixture(), start = vi.fn();
    const launch = { command: "server", args: ["npx", "pkg"], cwd, env };
    const roundTwo = { kind: "files" as const, classification: "native-v2" as const, executable: pinFile(join(cwd, "server")) };
    expect(() => withVerifiedMcpExecutable(launch, roundTwo, start)).toThrow("changed since review");
    expect(start).not.toHaveBeenCalled();
  });
});

// Owed-tests lane (2026-11-25): versioned program names and code-loading variables fail closed.
describe.skipIf(process.platform === "win32")("versioned launcher names and code-loading variables", () => {
  it.each([
    ["tclsh8.6", ["s.tcl"]], ["wish8.6", ["s.tcl"]], ["lua5.4", ["s.lua"]], ["luajit-2.1", ["s.lua"]], ["ksh93", ["s.ksh"]],
    ["php8.2", ["s.php"]], ["bash5", ["-c", "npx pkg"]], ["zsh5.9", ["s.zsh"]], ["java17", ["-jar", "s.jar"]],
    ["guile3.0", ["s.scm"]], ["emacs29", ["--script", "s.el"]], ["node-v20", ["app.js"]], ["bun1", ["app.ts"]],
  ] as const)("a native copy named %s %j is not pinned", (command, args) => {
    fixtureBinary(command);
    writeFileSync(join(cwd, "app.js"), "process.exit(0)\n");
    const launch = { command, args, cwd, env: { PATH: cwd } };
    expect(() => reviewMcpExecutable(launch, false)).toThrow("explicit acknowledgement");
    expect(reviewMcpExecutable(launch, true)).toEqual({ kind: "acknowledged-unpinned", launcher: "indirect launcher" });
  });

  it.skipIf(process.platform !== "darwin" || !existsSync("/usr/bin/tclsh8.5"))("the macOS /usr/bin/tclsh8.5 is not pinned", () => {
    const launch = { command: "/usr/bin/tclsh8.5", args: ["s.tcl"], cwd, env: { PATH: "/usr/bin:/bin" } };
    expect(() => reviewMcpExecutable(launch, false)).toThrow("explicit acknowledgement");
  });

  it.each([["tclsh8.6", ["s.tcl"]], ["node-v20", ["app.js"]]] as const)("an argument naming %s is a launching argument", (name, rest) => {
    fixtureBinary("server");
    const launch = { command: "server", args: [name, ...rest], cwd, env: { PATH: cwd } };
    expect(() => reviewMcpExecutable(launch, false)).toThrow("explicit acknowledgement");
  });

  it.each(["LD_LIBRARY_PATH", "LD_AUDIT", "PERL5LIB", "PERLLIB", "RUBYLIB", "PYTHONHOME", "PYTHONUSERBASE", "ld_library_path"] as const)
    ("the presence of %s means the binary is not pinned", name => {
      const launch = { command: fixtureBinary("server"), args: [], cwd, env: { [name]: join(cwd, "lib") } };
      expect(() => reviewMcpExecutable(launch, false)).toThrow("explicit acknowledgement");
      expect(reviewMcpExecutable(launch, true)).toEqual({ kind: "acknowledged-unpinned", launcher: "indirect launcher" });
    });

  it.each([["python-3.12", "app.py"], ["perl-5.34", "app.pl"], ["ruby-3.2", "app.rb"]] as const)
    ("a hyphen-versioned interpreter %s pins its entry file, never only the binary", (command, file) => {
      const executable = fixtureBinary(command), script = join(cwd, file);
      writeFileSync(script, "entry");
      const launch = { command, args: [file], cwd, env: { PATH: cwd } };
      expect(reviewMcpExecutable(launch, false)).toEqual({ kind: "files", classification: "native-v2", executable: pinFile(executable), script: pinFile(script) });
    });

  it("versions that the script detection reads stay entry-file pinned", () => {
    const executable = fixtureBinary("node22"), script = join(cwd, "app.js");
    writeFileSync(script, "entry");
    const launch = { command: "node22", args: ["app.js"], cwd, env: { PATH: cwd } };
    expect(reviewMcpExecutable(launch, false)).toEqual({ kind: "files", classification: "native-v2", executable: pinFile(executable), script: pinFile(script) });
  });

  it("an acknowledged launcher that becomes another launcher is refused at launch", () => {
    const start = vi.fn(), onRefusal = vi.fn();
    const pin = reviewMcpExecutable({ command: "npx", args: ["pkg"], cwd, env: {} }, true);
    expect(() => withVerifiedMcpExecutable({ command: "uvx", args: ["pkg"], cwd, env: {} }, pin, start, onRefusal)).toThrow("launcher classification changed since review");
    expect(onRefusal).toHaveBeenCalledWith(expect.objectContaining({ code: "mcp-executable-mismatch", detail: "launcher" }));
    expect(start).not.toHaveBeenCalled();
  });

  it("an unreadable argument file counts as startable, so the binary is not pinned", () => {
    fixtureBinary("server");
    const locked = join(cwd, "locked");
    writeFileSync(locked, "data", { mode: 0o000 });
    const launch = { command: "server", args: ["./locked"], cwd, env: { PATH: cwd } };
    if (process.getuid?.() === 0) return; // root reads anything
    expect(() => reviewMcpExecutable(launch, false)).toThrow("explicit acknowledgement");
  });

  it("an entry file replaced after review is refused before start, and a removed one is unavailable", () => {
    fixtureBinary("node");
    const script = join(cwd, "app.js");
    writeFileSync(script, "entry");
    const launch = { command: "node", args: ["app.js"], cwd, env: { PATH: cwd } };
    const pin = reviewMcpExecutable(launch, false), start = vi.fn();
    writeFileSync(script, "changed");
    expect(() => withVerifiedMcpExecutable(launch, pin, start)).toThrow("server script changed since review");
    unlinkSync(script);
    expect(() => withVerifiedMcpExecutable(launch, pin, start)).toThrow("could not read a bounded regular file");
    expect(start).not.toHaveBeenCalled();
  });
});
