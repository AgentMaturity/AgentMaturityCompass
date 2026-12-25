// What has a page of its own, because it is more than one value.
import { btn } from "../../look/kit.js";

const PLACES = [
  ["house-rules", "House rules", "Which AIs may work here, and what no agent may do.", "allowed models providers forbidden policy permissions"],
  ["fleet", "Agents", "What each agent is for, and what it may do.", "bots rules tools of one agent"],
  ["users", "People and roles", "Who may sign in, and what each person may do.", "accounts team invite password member"],
  ["integrations", "Connections", "AIs, tools and places for messages.", "api keys sign in providers mcp servers webhook slack"],
  ["budgets", "Budgets", "How much an agent may use.", "money cost tokens limit spending"],
  ["leases", "Passes", "For programs of your own, and when they end.", "lease token session expiry access"],
  ["trust", "Keys for signing", "Whose signatures count.", "trust public signer certificate"],
  ["ops", "Maintenance", "If AMC is ready, and clearing its cache.", "retention archive delete old clean"]
];
const TOOLS = [
  ["integrations?view=servers", "Tool programs", "They give an AI more tools, such as your notes or your calendar. Also called MCP servers.", "mcp server connect add sign in"],
  ["skills", "Skills", "Instructions for a kind of work that an AI reads when it needs them.", "slash command instructions teach"],
  ["plugins", "Add-ons", "Packs of skills that others wrote, and add-ons that change AMC itself.", "plugins extensions install"]
];
const line = ([path, title, text, find]) => ({ title, text, control: btn("Open", { to: `./${path}` }), find });

export const places = { id: "places", group: "workspace", lines: () => PLACES.map(line) };
export const tools = { id: "tools", group: "tools", lines: () => TOOLS.map(line) };
