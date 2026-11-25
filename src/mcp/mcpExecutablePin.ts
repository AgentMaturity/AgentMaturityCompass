import { createHash } from "node:crypto";
import { accessSync, closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync, realpathSync, type BigIntStats } from "node:fs";
import { basename, delimiter, isAbsolute, resolve } from "node:path";
import { z } from "zod";

const filePinSchema = z.object({ path: z.string().max(4096).refine(path => isAbsolute(path) && !/[\x00-\x1f\x7f]/.test(path)),
  sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const packageLaunchers = ["npx", "uvx", "pnpm", "bunx", "npm", "uv", "yarn", "corepack", "pipx", "nix", "deno"] as const;
const launcherSchema = z.enum([...packageLaunchers, "docker", "podman", "bun", "indirect launcher"]);
export const mcpExecutablePinSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("files"), executable: filePinSchema, script: filePinSchema.optional() }).strict(),
  z.object({ kind: z.literal("acknowledged-unpinned"), launcher: launcherSchema }).strict()
]);
export type McpExecutablePin = z.infer<typeof mcpExecutablePinSchema>;
type FilePin = z.infer<typeof filePinSchema>;
type Launcher = z.infer<typeof launcherSchema>;

export interface McpExecutableLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

type RefusalDetail = "launcher" | "executable-path" | "executable-digest" | "script-path" | "script-digest" | "unavailable";
export class McpExecutableRefused extends Error {
  constructor(readonly code: "mcp-executable-unpinned" | "mcp-executable-mismatch" | "mcp-executable-unavailable", readonly detail: RefusalDetail) {
    const guidance = "Run amc mcp add again with --force to review the server.";
    super(code === "mcp-executable-unpinned" ? "This MCP launcher can load code at launch that AMC cannot pin. Review requires explicit acknowledgement with --allow-unpinned."
      : code === "mcp-executable-mismatch" ? `The MCP ${detail.startsWith("script") ? "server script" : "executable"} changed since review. ${guidance}`
      : `AMC could not read a bounded regular file for the MCP executable or server script. ${guidance}`);
    this.name = "McpExecutableRefused";
  }
}

function commandName(path: string): string {
  return basename(path).toLowerCase().replace(/\.(?:exe|cmd|bat|[cm]?js)$/, "").replace(/-cli$/, "");
}

function indirectLauncher(command: string, args: readonly string[]): Launcher | undefined {
  const name = commandName(command);
  const packageLauncher = packageLaunchers.find(candidate => candidate === name);
  if (packageLauncher) return packageLauncher;
  if ((name === "docker" || name === "podman") && args.some(arg => arg === "run" || arg === "exec" || arg === "start")) return name;
  if (name === "bun" && (args[0] === "x" || args[0] === "run")) return name;
  if (/\.(?:cmd|bat)$/i.test(command) || ["env", "cmd", "powershell", "pwsh", "tsx", "ts-node", "sudo"].includes(name)) return "indirect launcher";
  return undefined;
}

/** Undefined means an unrecognized interpreter name. Null means an indirect entry point, false means signed inline source. */
function scriptArgument(name: string, args: readonly string[]): string | undefined | null | false {
  const node = /^(?:node|nodejs)(?:-?\d+(?:\.\d+)*)?$/.test(name);
  const python = /^python(?:\d+(?:\.\d+)*)?$/.test(name);
  const shell = ["sh", "bash", "dash", "zsh", "ksh"].includes(name);
  if (!node && !python && !shell && !["bun", "perl", "ruby"].includes(name)) return undefined;
  let index = 0;
  while ((python && /^-[uBEIsS]+$/.test(args[index] ?? "")) || (shell && /^-[eu]+$/.test(args[index] ?? ""))) index++;
  const first = args[index];
  if (node && (first === "-e" || first === "--eval") && args[index + 1] !== undefined) return false;
  const script = first === "--" ? args[index + 1] : first;
  // Bun accepts package scripts and inferred extensions. Pin only explicit path-based script invocations.
  if (!script || script.startsWith("-") || (name === "bun" && !/[\\/]/.test(script))) return null;
  return script;
}

function executablePath({ command, cwd, env }: McpExecutableLaunch): string {
  const windows = process.platform === "win32";
  const path = windows ? Object.entries(env).sort().find(([key]) => key.toLowerCase() === "path")?.[1] : env.PATH;
  const hasPath = isAbsolute(command) || command.includes("/") || (windows && command.includes("\\"));
  const directories = hasPath ? [cwd] : [...(windows ? [cwd] : []), ...(path ?? (windows ? "" : "/usr/bin:/bin")).split(delimiter)];
  const extensions = windows && !/\.(?:com|exe|bat|cmd)$/i.test(command) ? [".com", ".exe", ".bat", ".cmd"] : [""];
  for (const dir of directories) for (const ext of extensions) {
    const candidate = resolve(cwd, dir, command + ext);
    try {
      const canonical = realpathSync.native(candidate);
      accessSync(canonical, constants.X_OK);
      if (lstatSync(canonical).isFile()) return canonical;
    } catch (error) {
      if (!["EACCES", "ENOENT", "ENOTDIR", "ELOOP", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }
  throw new McpExecutableRefused("mcp-executable-unavailable", "unavailable");
}

// Large native executables are streamed in fixed-size chunks. Refuse devices, FIFOs and unbounded growth.
const MAX_FILE_BYTES = 256 * 1024 * 1024;
interface OpenedFile { readonly fd: number; readonly status: BigIntStats; readonly pin: FilePin; readonly elf: boolean }

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mode === b.mode && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function captureFile(path: string, descriptors: number[]): OpenedFile {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  descriptors.push(fd);
  const status = fstatSync(fd, { bigint: true });
  if (!status.isFile() || status.size > MAX_FILE_BYTES) throw new McpExecutableRefused("mcp-executable-unavailable", "unavailable");
  const digest = createHash("sha256"), buf = Buffer.alloc(64 * 1024), size = Number(status.size);
  let elf = false;
  for (let offset = 0; offset < size;) {
    const count = readSync(fd, buf, 0, Math.min(buf.length, size - offset), offset);
    if (!count) throw new McpExecutableRefused("mcp-executable-unavailable", "unavailable");
    if (offset === 0) elf = count >= 4 && buf.readUInt32BE(0) === 0x7f454c46;
    digest.update(buf.subarray(0, count));
    offset += count;
  }
  if (!sameFile(status, fstatSync(fd, { bigint: true }))) throw new McpExecutableRefused("mcp-executable-unavailable", "unavailable");
  return { fd, status, pin: filePinSchema.parse({ path, sha256: digest.digest("hex") }), elf };
}

type Capture = { readonly pin: McpExecutablePin; readonly executable?: OpenedFile };
const unpinned = (launcher: Launcher): Capture => ({ pin: { kind: "acknowledged-unpinned", launcher } });
const changed = (detail: RefusalDetail): never => { throw new McpExecutableRefused("mcp-executable-mismatch", detail); };

function capture(launch: McpExecutableLaunch, descriptors: number[]): Capture {
  const namedLauncher = indirectLauncher(launch.command, launch.args);
  if (namedLauncher) return unpinned(namedLauncher);
  const path = executablePath(launch);
  const launcher = indirectLauncher(path, launch.args);
  if (launcher) return unpinned(launcher);
  const namedScript = scriptArgument(commandName(launch.command), launch.args);
  const scriptArg = namedScript === undefined ? scriptArgument(commandName(path), launch.args) : namedScript;
  if (scriptArg === null) return unpinned("indirect launcher");
  const scriptInput = typeof scriptArg === "string" ? resolve(launch.cwd, scriptArg) : undefined;
  const scriptPath = scriptInput === undefined ? undefined : realpathSync.native(scriptInput);
  if (scriptPath !== undefined) {
    const scriptLauncher = indirectLauncher(scriptInput!, launch.args) ?? indirectLauncher(scriptPath, launch.args);
    if (scriptLauncher) return unpinned(scriptLauncher);
  }
  const executable = captureFile(path, descriptors);
  const script = scriptPath === undefined ? undefined : captureFile(scriptPath, descriptors);
  // Revalidate the looked-up names and open-file identities after both hashes and immediately before spawn.
  if (executablePath(launch) !== path || !sameFile(executable.status, lstatSync(path, { bigint: true }))) changed("executable-path");
  if (script !== undefined && (realpathSync.native(scriptInput!) !== script.pin.path || !sameFile(script.status, lstatSync(script.pin.path, { bigint: true })))) changed("script-path");
  return { pin: { kind: "files", executable: executable.pin, ...(script ? { script: script.pin } : {}) }, executable };
}

function fixedRefusal(error: unknown): McpExecutableRefused {
  return error instanceof McpExecutableRefused ? error : new McpExecutableRefused("mcp-executable-unavailable", "unavailable");
}

export function reviewMcpExecutable(launch: McpExecutableLaunch, acknowledgeUnpinned: boolean): McpExecutablePin {
  const descriptors: number[] = [];
  try {
    const { pin } = capture(launch, descriptors);
    if (pin.kind === "acknowledged-unpinned" && !acknowledgeUnpinned) throw new McpExecutableRefused("mcp-executable-unpinned", "launcher");
    return pin;
  } catch (error) { throw fixedRefusal(error); }
  finally { for (const fd of descriptors) closeSync(fd); }
}

function assertMatch(expected: McpExecutablePin, actual: McpExecutablePin): void {
  if (expected.kind !== actual.kind) return changed("launcher");
  if (expected.kind === "acknowledged-unpinned" && actual.kind === "acknowledged-unpinned") {
    if (expected.launcher !== actual.launcher) changed("launcher");
  } else if (expected.kind === "files" && actual.kind === "files") {
    if (expected.executable.path !== actual.executable.path) changed("executable-path");
    if (expected.executable.sha256 !== actual.executable.sha256) changed("executable-digest");
    if (expected.script?.path !== actual.script?.path) changed("script-path");
    if (expected.script?.sha256 !== actual.script?.sha256) changed("script-digest");
  }
}

/** The callback must start the process synchronously, even when it returns a promise for the spawn event. */
export function withVerifiedMcpExecutable<T>(launch: McpExecutableLaunch, pin: McpExecutablePin | undefined,
  start: (checked: { readonly command: string; readonly fd?: number }) => T, onRefusal?: (error: McpExecutableRefused) => void): T {
  if (pin === undefined) return start({ command: launch.command });
  const descriptors: number[] = [];
  try {
    let captured: Capture;
    try {
      captured = capture(launch, descriptors);
      assertMatch(pin, captured.pin);
    } catch (error) {
      const refusal = fixedRefusal(error);
      onRefusal?.(refusal);
      throw refusal;
    }
    const executable = captured.executable;
    // Linux can execute the opened ELF descriptor. Executing scripts by descriptor changes path-sensitive semantics.
    const fd = executable?.elf && process.platform === "linux" && existsSync("/proc/self/fd") ? executable.fd : undefined;
    return start({ command: executable?.pin.path ?? launch.command, ...(fd === undefined ? {} : { fd }) });
  } finally { for (const fd of descriptors) closeSync(fd); }
}
