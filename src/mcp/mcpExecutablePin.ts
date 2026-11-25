import { createHash } from "node:crypto";
import { accessSync, closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync, realpathSync, type BigIntStats } from "node:fs";
import { basename, delimiter, isAbsolute, resolve } from "node:path";
import { z } from "zod";

const filePinSchema = z.object({ path: z.string().max(4096).refine(path => isAbsolute(path) && !/[\x00-\x1f\x7f]/.test(path)),
  sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const packageLaunchers = ["npx", "uvx", "pnpm", "bunx", "npm", "uv", "yarn", "corepack", "pipx", "nix", "deno"] as const;
const launcherSchema = z.enum([...packageLaunchers, "docker", "podman", "bun", "indirect launcher"]);
export const mcpExecutablePinSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("files"), executable: filePinSchema, script: filePinSchema.optional(),
    classification: z.literal("native-v2").optional() }).strict(),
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
      : code === "mcp-executable-mismatch" ? `The MCP ${detail === "launcher" ? "launcher classification" : detail.startsWith("script") ? "server script" : "executable"} changed since review. ${guidance}`
      : `AMC could not read a bounded regular file for the MCP executable or server script. ${guidance}`);
    this.name = "McpExecutableRefused";
  }
}

function commandName(path: string): string {
  return basename(path).toLowerCase().replace(/\.(?:exe|cmd|bat|[cm]?js)$/, "").replace(/-cli$/, "");
}

const indirectNames = new Set([
  "arch", "awk", "bash", "busybox", "cargo", "cmd", "conda", "dash", "doas", "dotnet", "env", "fish", "go", "hatch",
  "java", "ksh", "kubectl", "make", "nerdctl", "nice", "nohup", "php", "pipenv", "poetry", "powershell", "pwsh",
  "rscript", "rye", "sh", "ssh", "stdbuf", "sudo", "time", "timeout", "ts-node", "tsx", "xargs", "zsh",
]);

function indirectLauncher(command: string, args: readonly string[]): Launcher | undefined {
  const name = commandName(command);
  const packageLauncher = packageLaunchers.find(candidate => candidate === name);
  if (packageLauncher) return packageLauncher;
  if (name === "docker" || name === "podman") return name;
  if (name === "bun" && (args[0] === "x" || args[0] === "run")) return name;
  if (/\.(?:cmd|bat)$/i.test(command) || indirectNames.has(name) || /^pypy(?:\d+(?:\.\d+)*)?$/.test(name)) return "indirect launcher";
  return undefined;
}

const codeLoadingVariable = /^(?:NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONSTARTUP|RUBYOPT|PERL5OPT|LD_PRELOAD|DYLD_.*|BASH_ENV|ENV)$/i;
const isNode = (name: string) => /^(?:node|nodejs)(?:-?\d+(?:\.\d+)*)?$/.test(name);

/** Undefined means a direct binary. Null means an interpreter without an explicit entry file. */
function scriptArgument(name: string, args: readonly string[]): number | undefined | null {
  const python = /^python(?:\d+(?:\.\d+)*)?$/.test(name);
  if (!isNode(name) && !python && name !== "bun" && !/^(?:perl|ruby)(?:\d+(?:\.\d+)*)?$/.test(name)) return undefined;
  let index = 0;
  while (python && /^-[uBEIsS]+$/.test(args[index] ?? "")) index++;
  if (args[index] === "--") index++;
  const script = args[index];
  // Bun also accepts package names and scripts. An explicit path selects the entry file.
  if (!script || script.startsWith("-") || (name === "bun" && !/[\\/]/.test(script))) return null;
  return index;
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
type NativeFormat = "elf" | "mach-o";
interface OpenedFile { readonly fd: number; readonly status: BigIntStats; readonly pin: FilePin; readonly nativeFormat?: NativeFormat }

const thinMachO = new Set([0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe]);
const fatMachO = new Set([0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca]);
const machCpu = new Set([7, 12, 18, 0x1000007, 0x100000c, 0x1000012, 0x200000c]);
function nativeFormatOf(header: Buffer): NativeFormat | undefined {
  if (header.length < 4) return undefined;
  const magic = header.readUInt32BE(0);
  if (magic === 0x7f454c46) return "elf";
  if (thinMachO.has(magic)) return "mach-o";
  if (!fatMachO.has(magic) || header.length < 12) return undefined;
  // Java classes share CAFEBABE. A universal Mach-O header also names an architecture.
  const read = magic === 0xbebafeca || magic === 0xbfbafeca ? header.readUInt32LE.bind(header) : header.readUInt32BE.bind(header);
  if (read(4) > 0 && read(4) <= 64 && machCpu.has(read(8))) return "mach-o";
  return undefined;
}

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mode === b.mode && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function captureFile(path: string, descriptors: number[]): OpenedFile {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  descriptors.push(fd);
  const status = fstatSync(fd, { bigint: true });
  if (!status.isFile() || status.size > MAX_FILE_BYTES) throw new McpExecutableRefused("mcp-executable-unavailable", "unavailable");
  const digest = createHash("sha256"), buf = Buffer.alloc(64 * 1024), size = Number(status.size);
  let nativeFormat: NativeFormat | undefined;
  for (let offset = 0; offset < size;) {
    const count = readSync(fd, buf, 0, Math.min(buf.length, size - offset), offset);
    if (!count) throw new McpExecutableRefused("mcp-executable-unavailable", "unavailable");
    if (offset === 0) nativeFormat = nativeFormatOf(buf.subarray(0, count));
    digest.update(buf.subarray(0, count));
    offset += count;
  }
  if (!sameFile(status, fstatSync(fd, { bigint: true }))) throw new McpExecutableRefused("mcp-executable-unavailable", "unavailable");
  return { fd, status, pin: filePinSchema.parse({ path, sha256: digest.digest("hex") }), ...(nativeFormat ? { nativeFormat } : {}) };
}

interface ScriptEntry { readonly file: OpenedFile; readonly index: number; readonly node: boolean }
type Capture = { readonly pin: McpExecutablePin; readonly executable?: OpenedFile; readonly script?: ScriptEntry };
const unpinned = (launcher: Launcher): Capture => ({ pin: { kind: "acknowledged-unpinned", launcher } });
const changed = (detail: RefusalDetail): never => { throw new McpExecutableRefused("mcp-executable-mismatch", detail); };

function capture(launch: McpExecutableLaunch, descriptors: number[]): Capture {
  const namedLauncher = indirectLauncher(launch.command, launch.args);
  if (namedLauncher) return unpinned(namedLauncher);
  if (Object.keys(launch.env).some(name => codeLoadingVariable.test(name))) return unpinned("indirect launcher");
  const path = executablePath(launch);
  const launcher = indirectLauncher(path, launch.args);
  if (launcher) return unpinned(launcher);
  const executable = captureFile(path, descriptors);
  // Script shims and other executable formats cannot qualify as native entry points or interpreters.
  if (!executable.nativeFormat) return unpinned("indirect launcher");
  const configuredName = commandName(launch.command);
  const resolvedName = commandName(path);
  const namedIndex = scriptArgument(configuredName, launch.args);
  const index = namedIndex === undefined ? scriptArgument(resolvedName, launch.args) : namedIndex;
  if (index === null) return unpinned("indirect launcher");
  const scriptInput = index === undefined ? undefined : resolve(launch.cwd, launch.args[index]!);
  const scriptPath = scriptInput === undefined ? undefined : realpathSync.native(scriptInput);
  const scriptLauncher = scriptPath === undefined ? undefined : indirectLauncher(scriptInput!, launch.args) ?? indirectLauncher(scriptPath, launch.args);
  if (scriptLauncher) return unpinned(scriptLauncher);
  const script = scriptPath === undefined ? undefined : captureFile(scriptPath, descriptors);
  // Revalidate both paths and open-file identities after hashing and before spawn.
  if (executablePath(launch) !== path || !sameFile(executable.status, lstatSync(path, { bigint: true }))) changed("executable-path");
  if (script !== undefined && (realpathSync.native(scriptInput!) !== script.pin.path || !sameFile(script.status, lstatSync(script.pin.path, { bigint: true })))) changed("script-path");
  return { pin: { kind: "files", classification: "native-v2", executable: executable.pin, ...(script ? { script: script.pin } : {}) },
    executable, ...(script ? { script: { file: script, index: index!, node: isNode(resolvedName) || isNode(configuredName) } } : {}) };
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

function descriptorScriptArgs(args: readonly string[], script: ScriptEntry): readonly string[] {
  const scriptArgs = [...args.slice(0, script.index), "/proc/self/fd/4", ...args.slice(script.index + 1)];
  // Node otherwise resolves its main script symlink and opens that pathname again.
  if (!script.node) return scriptArgs;
  const moduleFlag = script.file.pin.path.endsWith(".mjs") ? ["--experimental-default-type=module"] : [];
  return ["--preserve-symlinks-main", ...moduleFlag, ...scriptArgs];
}

/** The callback must start the process synchronously, even when it returns a promise for the spawn event. */
export function withVerifiedMcpExecutable<T>(launch: McpExecutableLaunch, pin: McpExecutablePin | undefined,
  start: (checked: { readonly command: string; readonly args: readonly string[]; readonly fd?: number; readonly scriptFd?: number }) => T,
  onRefusal?: (error: McpExecutableRefused) => void): T {
  if (pin === undefined) return start({ command: launch.command, args: launch.args });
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
    const command = captured.executable?.pin.path ?? launch.command;
    if (captured.executable?.nativeFormat === "elf" && process.platform === "linux" && existsSync("/proc/self/fd")) {
      const fd = captured.executable.fd;
      const script = captured.script;
      return start(script ? { command, fd, scriptFd: script.file.fd, args: descriptorScriptArgs(launch.args, script) }
        : { command, fd, args: launch.args });
    }
    return start({ command, args: launch.args });
  } finally { for (const fd of descriptors) closeSync(fd); }
}
