import { copyFileSync, chmodSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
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
    const command = join(cwd, "node");
    symlinkSync(process.execPath, command);
    const script = join(cwd, "server.mjs");
    writeFileSync(script, "process.stdout.write('reviewed');");
    const launch = { command: "node", args: ["--", "server.mjs"], cwd, env: { PATH: "." } };
    const pin = reviewMcpExecutable(launch, false);
    expect(pin).toEqual({ kind: "files", executable: pinFile(command), script: pinFile(script) });
    expect(mcpExecutablePinSchema.parse(pin)).toEqual(pin);
    expect(withVerifiedMcpExecutable(launch, pin, checked => checked.command)).toBe(realpathSync(command));
  });

  it("pins the interpreter for signed inline Node source", () => {
    const launch = { command: process.execPath, args: ["-e", "process.exit(0)"], cwd, env: {} };
    expect(reviewMcpExecutable(launch, false)).toEqual({ kind: "files", executable: pinFile(process.execPath) });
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
