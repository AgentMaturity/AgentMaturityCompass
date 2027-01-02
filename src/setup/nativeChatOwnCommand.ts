/**
 * `!npm test` in the chat of the terminal: the person's own command, inside the fence. Its output goes along with the next
 * message to the AI. With `!!` it stays out of the chat.
 */
import { outputForChat, runPersonCommand, type PersonCommand } from "../sandbox/personCommand.js";
import { withoutOwnWords } from "../shield/redaction/ownWords.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { terminalPerson } from "../you/aboutYouPerson.js";

const OWN_COMMAND_HELP = "!command: AMC runs a command of your own inside the fence, so it changes files only in this folder. Its output goes along with your next message. With !! the output stays out of the chat.";

interface OwnCommandIo {
  readonly say: (line: string) => void;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

interface ChatOwnCommands {
  /** Whether this line is a command of the person. Only a `!` at its very start counts. */
  readonly is: (line: string) => boolean;
  readonly run: (line: string) => Promise<void>;
  /** The message with the output of the commands before it. After that they are sent. */
  readonly goAlong: (message: string) => string;
}

/** `onStop` gets what stops the running command, and null when it has ended. `limits` is for tests. */
export function chatOwnCommands(at: { readonly workspace: string; readonly agentId: string }, io: OwnCommandIo, onStop: (stop: (() => void) | null) => void, limits: Pick<PersonCommand, "backend" | "timeoutMs"> = {}): ChatOwnCommands {
  let waiting: { readonly command: string; readonly text: string }[] = [];
  return {
    is: line => line.startsWith("!"),
    run: async line => {
      const stays = line.startsWith("!!"), command = line.slice(stays ? 2 : 1).trim();
      if (command === "") { io.say(OWN_COMMAND_HELP); return; }
      io.say("Running inside the fence. Ctrl+C stops it. A program that asks you something gets no answer here.");
      const stop = new AbortController();
      onStop(() => { stop.abort(); });
      try {
        const { text } = await runPersonCommand({ ...at, command, via: "chat", person: terminalPerson(at.workspace), signal: stop.signal, ...limits });
        for (const part of (text === "" ? "(no output)" : text).split("\n")) io.log(escapeTerminalControls(part));
        if (stays) { io.say("This stays out of the chat."); return; }
        waiting = [...waiting, { command, text }];
        io.say("The output goes along with your next message.");
      } catch (error) { io.error(escapeTerminalControls(error instanceof Error ? error.message : "The command did not run.")); }
      finally { onStop(null); }
    },
    goAlong: message => {
      if (waiting.length === 0) return message;
      const output = outputForChat(waiting.map(run => ({ ...run, text: withoutOwnWords(run.text, at.workspace) })));
      waiting = [];
      return `${message}\n\n${output}`;
    }
  };
}
