/**
 * Tool servers that an editor sends along with a chat. AMC starts none of them: it uses only servers that somebody here
 * has reviewed (`amc acp --mcp-config`, docs/MCP.md). The chat starts all the same. The names of the servers go into the
 * signed record, into `_meta` of the answer and into one sentence of the chat. Their commands, addresses and keys go
 * nowhere.
 */
import { oneLineText } from "../utils/terminalEscape.js";

export const EDITOR_SERVERS_LEFT_OUT = "EDITOR_SERVERS_LEFT_OUT";
const MOST_NAMES = 20;

/** The names come from the editor: one line each, escaped and cut. */
export function clientServerNames(servers: readonly unknown[] | undefined): readonly string[] {
  return (servers ?? []).slice(0, MOST_NAMES).map(server => {
    const name = (server as { readonly name?: unknown } | null)?.name;
    return typeof name === "string" && name.trim() !== "" ? oneLineText(name.trim(), 60) : "without a name";
  });
}

export function clientServersSentence(names: readonly string[]): string {
  return `AMC did not start ${names.length === 1 ? "1 server" : `${names.length} servers`} of your editor: ${names.join(", ")}. `
    + "AMC uses only servers that somebody here has reviewed. Add them in AMC under Connections.";
}
