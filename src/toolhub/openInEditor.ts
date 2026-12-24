/**
 * "Open in VS Code" and "Show in folder" for a file of the workspace, on this computer. Only programs of a fixed list
 * start, with a list of arguments, without a shell and with a small environment. AMC never asks the system to open the
 * file itself: that could start a program or a script. Nothing is signed and no path is written down.
 */
import { spawn } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative } from "node:path";
import { insideWorkspaceNoLinks } from "../tools/builtin/workspacePath.js";

type Editor = "code" | "cursor" | "zed" | "sublime" | "xcode" | "jetbrains";
export type OpensIn = "folder" | Editor;
interface Program {
  /** Names in PATH. */
  readonly names: readonly string[];
  /** Full places on a Mac; `~` is the home folder. */
  readonly mac: readonly string[];
  /** Places below LOCALAPPDATA and Program Files. A `.cmd` in PATH would need a shell. */
  readonly windows: readonly string[];
  readonly args: (file: string, line: number) => readonly string[];
}
const atLine = (file: string, line: number): readonly string[] => [`${file}:${line}`];
const goTo = (file: string, line: number): readonly string[] => ["-g", `${file}:${line}`];
const lineFirst = (file: string, line: number): readonly string[] => ["--line", String(line), file];
const mac = (app: string, inside: string): readonly string[] => [`/Applications/${app}.app/Contents/${inside}`, `~/Applications/${app}.app/Contents/${inside}`];
const PROGRAMS: Readonly<Record<Editor, Program>> = {
  code: { names: ["code"], mac: mac("Visual Studio Code", "Resources/app/bin/code"), windows: ["Programs/Microsoft VS Code/Code.exe", "Microsoft VS Code/Code.exe"], args: goTo },
  cursor: { names: ["cursor"], mac: mac("Cursor", "Resources/app/bin/cursor"), windows: ["Programs/cursor/Cursor.exe"], args: goTo },
  zed: { names: ["zed", "zeditor"], mac: mac("Zed", "MacOS/cli"), windows: ["Programs/Zed/Zed.exe"], args: atLine },
  sublime: { names: ["subl"], mac: mac("Sublime Text", "SharedSupport/bin/subl"), windows: ["Sublime Text/subl.exe"], args: atLine },
  xcode: { names: ["xed"], mac: ["/usr/bin/xed"], windows: [], args: lineFirst },
  jetbrains: { names: ["idea", "webstorm", "pycharm", "phpstorm", "goland", "clion", "rider", "rubymine", "rustrover"], windows: [], args: lineFirst,
    mac: [...mac("IntelliJ IDEA", "MacOS/idea"), ...mac("IntelliJ IDEA CE", "MacOS/idea"), ...mac("WebStorm", "MacOS/webstorm"), ...mac("PyCharm", "MacOS/pycharm"), ...mac("PyCharm CE", "MacOS/pycharm"),
      ...mac("PhpStorm", "MacOS/phpstorm"), ...mac("GoLand", "MacOS/goland"), ...mac("CLion", "MacOS/clion"), ...mac("Rider", "MacOS/rider"), ...mac("RubyMine", "MacOS/rubymine"), ...mac("RustRover", "MacOS/rustrover")] }
};
/** An editor that is still there after this time has opened the file. */
const SETTLED_MS = 3_000;
const KEPT = /^(PATH|HOME|USER|LOGNAME|LANG|DISPLAY|XAUTHORITY|WAYLAND_DISPLAY|XDG_[A-Z_]+|DBUS_SESSION_BUS_ADDRESS|SystemRoot|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMPDIR)$/;

/** Its words are for the person. */
export class OpenRefused extends Error {
  constructor(readonly code: "OUTSIDE" | "ELSEWHERE" | "NO_PROGRAM" | "FAILED", message: string) { super(message); this.name = "OpenRefused"; }
}
const outside = (): OpenRefused => new OpenRefused("OUTSIDE", "This file is not in the folder of this chat.");

/** For tests. */
export interface OpenOptions { readonly env?: NodeJS.ProcessEnv; readonly platform?: NodeJS.Platform; readonly run?: typeof start }

/** The first of these programs that is there. One that lies in the workspace does not count: an AI may have written it. */
function found(workspace: string, places: readonly string[]): string | undefined {
  return places.find((place) => {
    if (!isAbsolute(place)) return false;
    try {
      const real = realpathSync(place), way = relative(workspace, real);
      accessSync(real, constants.X_OK);
      return statSync(real).isFile() && (way.startsWith("..") || isAbsolute(way));
    } catch { return false; }
  });
}
const inPath = (names: readonly string[], env: NodeJS.ProcessEnv): string[] => names.flatMap((name) => (env.PATH ?? "").split(delimiter).map((place) => join(place, name)));

function command(workspace: string, file: string, line: number, opensIn: OpensIn, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): { readonly program: string | undefined; readonly args: readonly string[] } {
  if (opensIn === "folder") {
    if (platform === "darwin") return { program: "/usr/bin/open", args: ["-R", file] };
    if (platform === "win32") return { program: join(env.SystemRoot ?? "C:\\Windows", "explorer.exe"), args: [`/select,${file}`] };
    return { program: found(workspace, inPath(["xdg-open"], env)), args: [dirname(file)] };
  }
  const { names, mac: macs, windows, args } = PROGRAMS[opensIn], home = env.HOME ?? homedir();
  const places = platform === "darwin" ? [...macs.map((place) => place.replace(/^~/, home)), ...inPath(names, env)]
    : platform === "win32" ? windows.flatMap((place) => [env.LOCALAPPDATA, env.ProgramFiles].filter((root) => root !== undefined).map((root) => join(root, place)))
      : [...inPath(names, env), ...names.flatMap((name) => ["/usr/bin", "/usr/local/bin", "/snap/bin", join(home, ".local/bin")].map((place) => join(place, name)))];
  return { program: found(workspace, places), args: args(file, line) };
}

/** Starts the program and lets go of it. True when it ended well, or still runs after a moment. */
export function start(program: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<boolean> {
  return new Promise((done) => {
    const child = spawn(program, args, { cwd: homedir(), detached: true, stdio: "ignore", shell: false, windowsHide: true, env });
    const settled = setTimeout(() => { done(true); }, SETTLED_MS);
    child.on("error", () => { clearTimeout(settled); done(false); });
    child.on("exit", (code) => { clearTimeout(settled); done(code === 0); });
    child.unref();
  });
}

export async function openInEditor(workspace: string, { path, line = 1, opensIn }: { readonly path: string; readonly line?: number | undefined; readonly opensIn: OpensIn },
  { env = process.env, platform = process.platform, run = start }: OpenOptions = {}): Promise<void> {
  let file: string;
  try { file = insideWorkspaceNoLinks(workspace, path).full; } catch { throw outside(); }
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) throw new OpenRefused("OUTSIDE", "This file is not there any more.");
  if (env.SSH_CONNECTION || env.SSH_TTY || env.SSH_CLIENT) throw new OpenRefused("ELSEWHERE", "Your editor runs on the other computer. Copy the path.");
  const { program, args } = command(realpathSync(workspace), file, line, opensIn, env, platform);
  if (program === undefined) throw new OpenRefused("NO_PROGRAM", opensIn === "folder" ? "AMC did not find a program that shows folders on this computer. Copy the path." : "AMC did not find this program. Choose another one in Settings.");
  const opened = await run(program, args, Object.fromEntries(Object.entries(env).filter(([name]) => KEPT.test(name))));
  // The file manager of Windows says 1 also when it worked.
  if (!opened && !(platform === "win32" && opensIn === "folder")) throw new OpenRefused("FAILED", "The program did not open the file. Open it there yourself, or choose another one in Settings.");
}
