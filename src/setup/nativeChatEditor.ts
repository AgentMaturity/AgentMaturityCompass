import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripProviderKeys } from "../utils/providerKeys.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";

/** An editor that comes back sooner than this and changed nothing may still stand open in a window of its own. */
const AT_ONCE_MS = 1500;

export interface EditedWords {
  /** What the person saved; null when the words stay as they were. */
  readonly text: string | null;
  /** A sentence for the person, when something went wrong. */
  readonly problem?: string;
}

/**
 * Lets the person write these words in their own editor: VISUAL, EDITOR, or nano. It starts without a shell and without the
 * keys and the password of AMC. The words lie in a file that only this person can read, and it goes when the editor is closed.
 */
export async function editWords(words: string, env: NodeJS.ProcessEnv = process.env, called = "message.md"): Promise<EditedWords> {
  const wanted = (env.VISUAL ?? "").trim() || (env.EDITOR ?? "").trim() || (process.platform === "win32" ? "notepad" : "nano");
  const [program, ...switches] = existsSync(wanted) ? [wanted] : wanted.split(/\s+/), name = escapeTerminalControls(program!), began = Date.now();
  let folder: string | null = null;
  try {
    folder = mkdtempSync(join(tmpdir(), "amc-words-"));
    const file = join(folder, called);
    writeFileSync(file, words === "" ? "" : `${words}\n`, { mode: 0o600, flag: "wx" });
    const ended = await new Promise<"missing" | "fault" | "ok">(end => {
      try {
        const running = spawn(program!, [...switches, file], { stdio: "inherit", shell: false, env: stripProviderKeys(env) });
        running.once("error", () => { end("missing"); });
        running.once("close", code => { end(code === 0 ? "ok" : "fault"); });
      } catch { end("missing"); }
    });
    if (ended === "missing") return { text: null, problem: `AMC could not start the editor ${name}. Your words are still here. The variable EDITOR names another one, as in EDITOR=nano.` };
    const text = readFileSync(file, "utf8").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/\s+$/, "");
    if (ended === "fault") return text === words.trimEnd() || text === "" ? { text: null, problem: "The editor ended with a fault. Your words are still here." }
      : { text, problem: "The editor ended with a fault. These are the words that it saved last." };
    if (text === words.trimEnd() && Date.now() - began < AT_ONCE_MS) {
      return { text: null, problem: `Nothing was changed. If ${name} still stands open in its own window, AMC did not wait for it. Many editors have a switch for that, as in EDITOR="code --wait".` };
    }
    return { text };
  } catch { return { text: null, problem: "AMC could not hand the words to the editor or read them from it. The words from before are still here." }; }
  finally { if (folder !== null) try { rmSync(folder, { recursive: true, force: true }); } catch { /* only this person can read it, and the system clears its temporary folder */ } }
}
