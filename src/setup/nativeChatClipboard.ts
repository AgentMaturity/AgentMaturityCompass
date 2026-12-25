import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripProviderKeys } from "../utils/providerKeys.js";

/** Writes the picture of the clipboard into the file that is named behind it. Without a picture it ends with a fault. */
const SCRIPT = `on run argv
set found to (the clipboard as «class PNGf»)
set target to open for access (POSIX file (item 1 of argv)) with write permission
write found to target
close access target
end run
`;

const ENDS = ["SIGHUP", "SIGTERM"] as const;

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
      if (platform !== "darwin") return "AMC reads pictures from the clipboard only on a Mac. Save the picture and drop the file into this window, or write @ and its name.";
      if (env.SSH_CONNECTION || env.SSH_TTY) return "This chat runs on another computer, and your clipboard is on yours. Save the picture there and write @ and its name.";
      try {
        if (folder === null) {
          folder = mkdtempSync(join(tmpdir(), "amc-picture-"));
          for (const signal of ENDS) process.once(signal, ended);
          process.once("exit", close);
        }
        const name = `clipboard-${taken + 1}.png`, path = join(folder, name);
        const ran = spawnSync("osascript", ["-", path], { input: SCRIPT, env: stripProviderKeys(env), stdio: ["pipe", "ignore", "ignore"], timeout: 10_000 });
        if (ran.status === 0 && existsSync(path)) { taken += 1; return { path, name }; }
        return "There is no picture in the clipboard. Command+Control+Shift+4 copies a part of the screen.";
      } catch { return "AMC could not read a picture from the clipboard. Save it as a file and drop it into this window."; }
    },
    close
  };
}
