// The other way round: an assistant that a person already uses can ask AMC. The box shows one line for each. It starts nothing.
import { html } from "../look/html.js";
import { cmd } from "../look/kit.js";

/** The line for each assistant. Two of them write their own settings; for the others AMC prints what to put into which file. */
export const ASSISTANTS = [
  ["Claude Code", "claude mcp add --transport stdio --scope project amc -- amc mcp serve"],
  ["Codex", "codex mcp add amc -- amc mcp serve"],
  ["Cursor", "amc mcp config --ide cursor"],
  ["VS Code", "amc mcp config --ide vscode"],
  ["Windsurf", "amc mcp config --ide windsurf"],
  ["Kiro", "amc mcp config --ide kiro"],
  ["Zed", "amc mcp config --ide zed"]
];

export const give = () => html`<section class="pro l-give" aria-labelledby="l-give"><h2 id="l-give">Give another assistant AMC's tools</h2>
  <p>It can then ask AMC for scores, records and incidents. Use it in the folder where this AMC works.</p>
  <p>Most of these tools only read. One tests an agent and writes a report. One writes a comment in your name.</p>
  ${ASSISTANTS.map(([name, line]) => cmd(line, name))}
  <p>Claude Code and Codex change their own settings when you type their line. The other lines show a text and the file that it belongs in.</p></section>`;
