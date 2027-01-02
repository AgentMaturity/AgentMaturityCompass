import { createHash } from "node:crypto";
import { accessSync, closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync, type BigIntStats } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, resolve } from "node:path";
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

// Wrappers, runners, shells, interpreters, VMs, debuggers and version managers: each can start code AMC never hashed.
const indirectNames = new Set([
  "arch", "asdf", "awk", "bash", "busybox", "bwrap", "caffeinate", "cargo", "chroot", "chrt", "cmd", "command", "conda",
  "csh", "dart", "dash", "doas", "dotnet", "dtruss", "elixir", "emacs", "env", "erl", "escript", "exec", "expect",
  "firejail", "fish", "flatpak", "flock", "fnm", "gawk", "gdb", "go", "groovy", "guile", "hatch", "ionice", "java",
  "jenv", "julia", "ksh", "kubectl", "login", "lldb", "ltrace", "lua", "luajit", "make", "mamba", "mawk", "micromamba",
  "mise", "mksh", "mono", "nawk", "nerdctl", "nice", "nix-shell", "nodenv", "nohup", "nsenter", "numactl", "nvim",
  "nvm", "open", "osascript", "parallel", "php", "pipenv", "pixi", "poetry", "powershell", "prlimit", "pwsh", "pyenv",
  "racket", "rbenv", "rr", "rscript", "runuser", "rustup", "rye", "sandbox-exec", "screen", "script", "setarch", "setsid",
  "sh", "ssh", "stdbuf", "strace", "su", "sudo", "swift", "systemd-run", "taskset", "tclsh", "tcsh", "time", "timeout",
  "tmux", "ts-node", "tsx", "unshare", "valgrind", "vim", "volta", "wasmer", "wasmtime", "watch", "wine", "wish", "xargs",
  "xcrun", "zsh",
]);
const interpreterName = /^(?:(?:node|nodejs|python|perl|ruby|pypy)(?:-?\d+(?:\.\d+)*)?|bun|deno|qemu-.+)$/;
// The xcrun shims in macOS /usr/bin choose and start a developer tool elsewhere (one hard-linked shim behind every name).
const darwinShims = new Set(["ar", "as", "bison", "c++", "c89", "c99", "cc", "clang", "clang++", "clangd", "cpp", "ctags",
  "flex", "g++", "gcc", "gcov", "git", "gm4", "gnumake", "indent", "ld", "lex", "libtool", "lipo", "lldb", "m4", "make",
  "mig", "nm", "objdump", "otool", "pip3", "python3", "ranlib", "size", "sourcekit-lsp", "strings", "strip", "swift",
  "swiftc", "yacc"]);
// tclsh8.6, lua5.4, ksh93, node-v20: a version suffix does not make a launcher or interpreter a plain program.
const unversioned = (name: string): string => {
  let at = name.length;
  while (at && /\d/.test(name[at - 1]!)) {
    at--;
    if (at > 1 && name[at - 1] === "." && /\d/.test(name[at - 2]!)) at--;
  }
  if (at === name.length) return name;
  if (name[at - 1] === "v") at--;
  if (name[at - 1] === "-") at--;
  return name.slice(0, at);
};
const indirectName = (name: string) => indirectNames.has(name) || indirectNames.has(unversioned(name))
  // An interpreter name the entry-file detection does not read (bun1, node-v20) cannot be pinned on its arguments.
  || (!interpreterName.test(name) && interpreterName.test(unversioned(name)));
const launcherName = (name: string) => indirectName(name) || interpreterName.test(name)
  || packageLaunchers.some(candidate => candidate === name) || name === "docker" || name === "podman";

export function indirectLauncher(command: string, args: readonly string[]): Launcher | undefined {
  const name = commandName(command);
  const packageLauncher = packageLaunchers.find(candidate => candidate === name);
  if (packageLauncher) return packageLauncher;
  if (name === "docker" || name === "podman") return name;
  if (name === "bun" && (args[0] === "x" || args[0] === "run")) return name;
  if (/\.(?:cmd|bat)$/i.test(command) || indirectName(name) || /^(?:pypy(?:\d+(?:\.\d+)*)?|qemu-.+)$/.test(name)) return "indirect launcher";
  if (process.platform === "darwin" && dirname(command) === "/usr/bin" && darwinShims.has(basename(command))) return "indirect launcher";
  return undefined;
}

/** True when the file could be started as a program: an execute bit or native/script magic. Unreadable counts as yes. */
function startableFile(path: string): boolean {
  let fd: number | undefined;
  try {
    const status = statSync(path);
    if (!status.isFile()) return false;
    if ((status.mode & 0o111) !== 0) return true;
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const header = Buffer.alloc(12);
    const read = header.subarray(0, readSync(fd, header, 0, 12, 0));
    return read.subarray(0, 2).toString("latin1") === "#!" || nativeFormatOf(read) !== undefined;
  } catch (error) {
    return !["ENOENT", "ENOTDIR", "ENAMETOOLONG"].includes((error as NodeJS.ErrnoException).code ?? "");
  } finally { if (fd !== undefined) closeSync(fd); }
}

/**
 * A native program is pinned on its own arguments only if none names a launcher or a file it could start. A script
 * the program interprets without an execute bit or magic cannot be recognised; the docs say so.
 */
function argumentStartsCode(arg: string, { cwd, env }: McpExecutableLaunch): boolean {
  const values = [arg, ...(arg.startsWith("-") && arg.includes("=") ? [arg.slice(arg.indexOf("=") + 1)] : [])].filter(Boolean);
  const path = (env.PATH ?? "/usr/bin:/bin").split(delimiter).filter(Boolean);
  return values.some(value => launcherName(commandName(value)) || startableFile(resolve(cwd, value))
    || (!value.includes("/") && path.some(dir => startableFile(resolve(cwd, dir, value)))));
}

const codeLoadingVariable = /^(?:NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONSTARTUP|PYTHONHOME|PYTHONUSERBASE|RUBYOPT|RUBYLIB|PERL5OPT|PERL5LIB|PERLLIB|LD_.*|DYLD_.*|BASH_ENV|ENV)$/i;
const isNode = (name: string) => /^(?:node|nodejs)(?:-?\d+(?:\.\d+)*)?$/.test(name);

/** Undefined means a direct binary. Null means an interpreter without an explicit entry file. */
function scriptArgument(name: string, args: readonly string[]): number | undefined | null {
  const python = /^python(?:-?\d+(?:\.\d+)*)?$/.test(name);
  if (!isNode(name) && !python && name !== "bun" && !/^(?:perl|ruby)(?:-?\d+(?:\.\d+)*)?$/.test(name)) return undefined;
  let index = 0;
  while (python && /^-[uBEIsS]+$/.test(args[index] ?? "")) index++;
  if (args[index] === "--") index++;
  const script = args[index];
  // Bun also accepts package names and scripts. An explicit path selects the entry file.
  if (!script || script.startsWith("-") || (name === "bun" && !/[\\/]/.test(script))) return null;
  return index;
}

/** The program that a name or a place starts: `place` as it was found, `file` behind every link. */
function findExecutable({ command, cwd, env }: McpExecutableLaunch): { readonly place: string; readonly file: string } {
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
      if (lstatSync(canonical).isFile()) return { place: candidate, file: canonical };
    } catch (error) {
      if (!["EACCES", "ENOENT", "ENOTDIR", "ELOOP", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }
  throw new McpExecutableRefused("mcp-executable-unavailable", "unavailable");
}
const executablePath = (launch: McpExecutableLaunch): string => findExecutable(launch).file;

/**
 * The same start with the program and its start file at their full place, so it starts the same files in every folder. A
 * link stays a link (`/opt/homebrew/bin/node`), because its target gets another name with each new version. A package
 * runner such as npx keeps its name, and every other argument stays as it was typed. `earlier` is an earlier yes: its
 * files are taken when a relative place leads nowhere from this folder. `found` is false when there is no such program.
 */
export function mcpFullPlaces(launch: McpExecutableLaunch, earlier?: McpExecutablePin): { readonly command: string; readonly args: readonly string[]; readonly found: boolean } {
  const { cwd } = launch, args = [...launch.args], pinned = earlier?.kind === "files" ? earlier : undefined;
  const index = scriptArgument(commandName(launch.command), args);
  if (typeof index === "number") {
    const typed = resolve(cwd, args[index]!);
    args[index] = pinned?.script && !existsSync(typed) ? pinned.script.path : typed;
  }
  if (!/[\\/]/.test(launch.command) && indirectLauncher(launch.command, args)) return { command: launch.command, args, found: true };
  try { return { command: findExecutable(launch).place, args, found: true }; }
  catch { return { command: pinned?.executable.path ?? launch.command, args, found: pinned !== undefined }; }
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

type Capture = { readonly pin: McpExecutablePin; readonly executable?: OpenedFile; readonly entryKept?: () => boolean; readonly args?: readonly string[] };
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
  if (index === undefined && launch.args.some(arg => argumentStartsCode(arg, launch))) return unpinned("indirect launcher");
  const scriptInput = index === undefined ? undefined : resolve(launch.cwd, launch.args[index]!);
  const scriptPath = scriptInput === undefined ? undefined : realpathSync.native(scriptInput);
  const scriptLauncher = scriptPath === undefined ? undefined : indirectLauncher(scriptInput!, launch.args) ?? indirectLauncher(scriptPath, launch.args);
  if (scriptLauncher) return unpinned(scriptLauncher);
  const script = scriptPath === undefined ? undefined : captureFile(scriptPath, descriptors);
  // Revalidate both paths and open-file identities after hashing and before spawn.
  if (executablePath(launch) !== path || !sameFile(executable.status, lstatSync(path, { bigint: true }))) changed("executable-path");
  if (script === undefined) return { pin: { kind: "files", classification: "native-v2", executable: executable.pin }, executable };
  const entryKept = (): boolean => {
    try { return realpathSync.native(scriptInput!) === script.pin.path && sameFile(script.status, lstatSync(script.pin.path, { bigint: true })); }
    catch { return false; }
  };
  if (!entryKept()) changed("script-path");
  // The file that was read, never the name that led to it: a link can lead somewhere else a moment later.
  const args = launch.args.map((arg, at) => at === index ? script.pin.path : arg);
  return { pin: { kind: "files", classification: "native-v2", executable: executable.pin, script: script.pin }, executable, entryKept, args };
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

/**
 * The callback must start the process synchronously, even when it returns a promise for the spawn event. An entry file
 * starts by its own whole path, because an interpreter looks beside it for everything that it loads. Ask `entryKept` at the
 * first word of the program and before anything of it counts: by then it has read that file, so the answer covers the time
 * between the check and the start.
 */
export function withVerifiedMcpExecutable<T>(launch: McpExecutableLaunch, pin: McpExecutablePin | undefined,
  start: (checked: { readonly command: string; readonly args: readonly string[]; readonly fd?: number; readonly entryKept?: () => boolean }) => T,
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
    const byDescriptor = captured.executable?.nativeFormat === "elf" && process.platform === "linux" && existsSync("/proc/self/fd");
    return start({ command, args: captured.args ?? launch.args, ...(byDescriptor ? { fd: captured.executable!.fd } : {}), ...(captured.entryKept ? { entryKept: captured.entryKept } : {}) });
  } finally { for (const fd of descriptors) closeSync(fd); }
}
