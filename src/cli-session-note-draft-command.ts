import type { Command } from "commander";
import { writeHandoffDraft } from "./session/handoffDraft.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

/** HL-22: `amc session note-draft <id>`; the drafting happens in a fork, never in the session named. */
export function registerSessionNoteDraftCommand(session: Command): void {
  session.command("note-draft <id>")
    .description("Draft a handoff note for a session: one turn in a new fork of it writes the six summary sections to a file; the session itself gets no row")
    .option("--out <file>", "where to write the draft (default .amc/handoff/<id>.md); written 0600")
    .option("--force", "replace an existing file at --out")
    .option("--provider <id>", "provider route of the fork's turn (default the stub)")
    .option("--model <model>", "model for the fork's turn")
    .option("--base-url <url>", "provider origin, when it differs from the default")
    .option("--credential <ref>", "credential reference name, never a key value")
    .option("--credentials-home <dir>", "credentials home, as agent-loop run takes it")
    .action((id: string, opts: { out?: string; force?: boolean; provider?: string; model?: string; baseUrl?: string; credential?: string; credentialsHome?: string }) => {
      try {
        const { out, force, ...route } = opts;
        const written = writeHandoffDraft(process.cwd(), id, { ...(out === undefined ? {} : { out }), force: force === true, route });
        console.log(escapeTerminalControls(`Draft written to ${written.path} by a turn in session ${written.forkSessionId}, a fork of ${id}; ${id} was not changed.`));
        console.log(escapeTerminalControls(`Read and edit it, then: amc agent-loop chat --continue-from ${id} --note ${written.path}`));
      } catch (error) {
        console.error(escapeTerminalControls(error instanceof Error ? error.message : String(error)));
        process.exitCode = 1;
      }
    });
}
