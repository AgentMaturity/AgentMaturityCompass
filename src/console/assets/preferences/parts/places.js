// What has a page of its own, because it is more than one value.
import { btn } from "../../look/kit.js";

const PLACES = [
  ["house-rules", "House rules", "Which AIs may work here, and what no agent may do.", "allowed models providers forbidden policy permissions"],
  ["fleet", "Agents", "What each agent is for, and what it may do.", "bots rules tools of one agent"],
  ["users", "People and roles", "Who may sign in, and what each person may do.", "accounts team invite password member"],
  ["integrations", "Connections", "AIs, tools and places for messages.", "api keys sign in providers mcp servers webhook slack"],
  ["budgets", "Budgets", "How much an agent may use.", "money cost tokens limit spending"],
  ["leases", "Leases", "Passes for agents, and when they end.", "token session expiry access"],
  ["trust", "Trust", "Whose signatures count.", "public key signer certificate"],
  ["ops", "Maintenance", "If AMC is ready, and clearing its cache.", "retention archive delete old clean"]
];

export const places = {
  id: "places", group: "workspace",
  lines: () => PLACES.map(([path, title, text, find]) => ({ title, text, control: btn("Open", { to: `./${path}` }), find }))
};
