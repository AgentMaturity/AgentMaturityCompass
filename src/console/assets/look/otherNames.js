// What people type who come from Claude Code, Codex, pi or another program, and where AMC does the same. Find puts such a line
// first when somebody types one of its names (`also`), and the list behind the sign / in a chat ends with these lines. `slash`: names
// that count only in that list, because Find has a better line for them.
export const OTHER_NAMES = [
  { to: "./changes", icon: "file", name: "What a chat changed", text: "In your files, and the way back", also: "diff undo rewind restore checkpoint" },
  { to: "./ai-rules", icon: "lock", name: "What an AI may do", text: "Commands, files and sites in every chat here", also: "permissions approvals sandbox rules allowed-tools add-dir" },
  { to: "./integrations?view=servers", icon: "connections", name: "Tool programs", text: "More tools for your AIs (MCP)", also: "mcp apps" },
  { to: "./integrations?view=ais", icon: "cloud", name: "Your AIs, keys and plans", text: "Add a key or sign in with a plan", also: "login logout provider providers account" },
  { to: "./folder-instructions", icon: "book", name: "What this folder tells the AI", text: "AGENTS.md, CLAUDE.md and rule files", also: "instructions memory init" },
  { to: "./about-you", icon: "person", name: "About you", text: "What every AI may know about you, and how it answers", also: "remember personality output-style style" },
  { to: "./skills", icon: "memory", name: "Skills", text: "Look at them, write one, or take some from elsewhere", also: "skills commands prompts" },
  { to: "./hooks", icon: "eye", name: "Hooks", text: "Your own program checks each step", also: "hooks" },
  { to: "./plugins", icon: "plus", name: "Add-ons", text: "Parts that others wrote", also: "plugin plugins extension extensions marketplace" },
  { to: "./fleet", icon: "agents", name: "Agents", text: "Your agents, and what works now", also: "agent agents subagents ps bashes background" },
  { to: "./schedules", icon: "retry", name: "Schedules", text: "Let AMC ask an AI at set times", also: "schedule loop cron routine tasks" },
  { to: "./settings#ai", icon: "list", name: "What your chats cost this month", text: "And your own limit for a month", also: "cost usage stats" },
  { to: "./settings#computer", icon: "computer", name: "This computer", text: "Check AMC, or look for a newer version", also: "doctor status version update upgrade" },
  { to: "./settings", icon: "sliders", name: "Settings", text: "How AMC looks and works for you", also: "config settings", slash: "theme color vim voice keybindings hotkeys terminal-setup statusline ide editor" },
  { to: "./evidence", icon: "evidence", name: "Evidence", text: "What AMC recorded, and whether it fits together", also: "verify receipt log audit" },
  { to: "./leaves", icon: "globe", name: "What leaves this computer", text: "What AMC sends out, and to whom", also: "privacy privacy-settings telemetry" },
  { act: "find", icon: "search", name: "Find a chat, a page or a setting", text: "In all of AMC", also: "resume sessions continue history find" },
  { act: "help", icon: "unknown", name: "Help", text: "How AMC works, its words, and what is new", also: "help bug feedback changelog release-notes" }
];

const asTyped = (words) => String(words ?? "").trim().toLowerCase().replace(/^\//, "").replace(/[\s_]+/g, "-");

/** Whether somebody calls a line exactly what the person typed. */
export const isCalled = (also, typed) => typed !== "" && String(also ?? "").split(" ").includes(asTyped(typed));

/** The pages of AMC with these names on them, and the parts of a page that have a name of their own elsewhere. */
export const withOtherNames = (pages) => {
  const lines = OTHER_NAMES.filter(({ to }) => to);
  return [...lines.map((line) => ({ ...line, ...pages.find(({ to }) => to === line.to), also: line.also })), ...pages.filter(({ to }) => !lines.some((line) => line.to === to))];
};
