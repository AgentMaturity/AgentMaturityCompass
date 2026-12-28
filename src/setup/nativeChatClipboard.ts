import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { stripProviderKeys } from "../utils/providerKeys.js";

/** Writes the picture of the clipboard into the file that is named behind it. Without a picture it ends with a fault. */
const SCRIPT = `on run argv
set found to (the clipboard as «class PNGf»)
set target to open for access (POSIX file (item 1 of argv)) with write permission
write found to target
close access target
end run
`;

/** The same on Windows. The file comes from the environment, so its name is never read as a command. */
const WINDOWS = "Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $found = [System.Windows.Forms.Clipboard]::GetImage(); "
  + "if ($null -eq $found) { exit 1 }; try { $found.Save($env:AMC_PICTURE, [System.Drawing.Imaging.ImageFormat]::Png) } catch { exit 2 }";

const ENDS = ["SIGHUP", "SIGTERM"] as const;
const SAVE_IT = "save the picture and drop the file into this window, or write @ and its name.";

/** A program of this computer that gives the picture of the clipboard. `out`: it writes the picture to its output, which goes straight into the file. `from`: the package that brings it. */
interface Way { readonly program: string; readonly words: readonly string[]; readonly input?: string; readonly out?: true; readonly from?: string }

/** The same programs as for words (chat-commands/copy.ts), the other way round. */
function ways(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, path: string): readonly Way[] {
  if (platform === "darwin") return [{ program: "osascript", words: ["-", path], input: SCRIPT }];
  // By its whole path, because Windows looks for a bare name in the open folder first.
  if (platform === "win32") return [{ program: win32.join(env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    words: ["-NoProfile", "-NonInteractive", "-Sta", "-Command", WINDOWS] }];
  return [...(env.WAYLAND_DISPLAY ? [{ program: "wl-paste", words: ["--type", "image/png"], out: true, from: "wl-clipboard" } as const] : []),
    ...(env.DISPLAY ? [{ program: "xclip", words: ["-selection", "clipboard", "-t", "image/png", "-o"], out: true, from: "xclip" } as const] : [])];
}

export interface ChatClipboard {
  /** The picture that the person copied, as a file of its own, or a sentence that says why there is none. */
  readonly picture: () => { readonly path: string; readonly name: string } | string;
  /** Takes the files away again. A picture that went out stands in the record of the chat. */
  readonly close: () => void;
}

/** AMC looks into the clipboard only when the person presses the key, and only for a picture. */
export function createChatClipboard(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): ChatClipboard {
  let folder: string | null = null, taken = 0;
  const close = (): void => {
    for (const signal of ENDS) process.removeListener(signal, ended);
    process.removeListener("exit", close);
    if (folder !== null) try { rmSync(folder, { recursive: true, force: true }); } catch { /* only this person can read it, and the system clears its temporary folder */ }
    folder = null;
  };
  // The person closed the window. The files go first, then the signal does what it always does.
  const ended = (signal: NodeJS.Signals): void => { close(); process.kill(process.pid, signal); };
  return {
    picture: () => {
      if (env.SSH_CONNECTION || env.SSH_TTY) return "This chat runs on another computer, and your clipboard is on yours. Save the picture there and write @ and its name.";
      try {
        if (folder === null) {
          folder = mkdtempSync(join(tmpdir(), "amc-picture-"));
          for (const signal of ENDS) process.once(signal, ended);
          process.once("exit", close);
        }
        const name = `clipboard-${taken + 1}.png`, path = join(folder, name);
        const found = ways(env, platform, path), said: (number | null)[] = [];
        if (found.length === 0) return `AMC finds no clipboard here. Please ${SAVE_IT}`;
        for (const { program, words, input, out } of found) {
          const into = openSync(path, "wx", 0o600);
          if (!out) closeSync(into);
          let ran: ReturnType<typeof spawnSync>, keep = false;
          try {
            ran = spawnSync(program, words, { ...(input === undefined ? {} : { input }), env: { ...stripProviderKeys(env), AMC_PICTURE: path }, timeout: 10_000, windowsHide: true,
              stdio: [input === undefined ? "ignore" : "pipe", out ? into : "ignore", "ignore"] });
            const saved = lstatSync(path, { throwIfNoEntry: false });
            if (ran.status === 0 && saved?.isFile() && saved.size > 0) { keep = true; taken += 1; return { path, name }; }
          } finally {
            if (out) closeSync(into);
            if (!keep) rmSync(path, { force: true });
          }
          if ((ran.error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") said.push(ran.status);
        }
        if (said.length === 0) return `AMC needs the program ${found[0]!.program} for that${found[0]!.from === undefined ? "" : `, from the package ${found[0]!.from}`}. Or ${SAVE_IT}`;
        if (said.every(status => status !== 0 && status !== 1)) return `AMC could not read the clipboard. Please ${SAVE_IT}`;
        return `There is no picture in the clipboard.${platform === "darwin" ? " Command+Control+Shift+4 copies a part of the screen." : platform === "win32" ? " Windows+Shift+S copies a part of the screen." : ""}`;
      } catch { return `AMC could not read the clipboard. Please ${SAVE_IT}`; }
    },
    close
  };
}
