import { resolve } from "node:path";
import type { ChatCommand } from "./command.js";

export const extensions: ChatCommand = {
  name: "extensions",
  group: "tools",
  pro: true,
  description: "List the add-ons of this chat",
  async run(_, { log, error, own }) {
    try { log(JSON.stringify({ loaded: own.extensions.inspect(), commands: own.extensions.listCommands() }, null, 2)); }
    catch (problem) { error(problem instanceof Error ? problem.message : "An extension no longer verifies."); }
  }
};

export const load: ChatCommand = {
  name: "load",
  group: "tools",
  words: "[file]",
  pro: true,
  description: "Add a signed add-on to this chat",
  changes: true,
  async run(words, { workspace, question, log, error, own }) {
    const path = words || await question("Already signed extension manifest path (blank cancels): ");
    if (!path?.trim()) return;
    try {
      const loaded = own.extensions.load(resolve(workspace, path.trim()));
      log(`Loaded ${loaded.id}; pinned manifest ${loaded.manifestDigest}. Its context and commands apply to the next turn.`);
    } catch (problem) { error(problem instanceof Error ? problem.message : "Extension load refused."); }
  }
};

export const unload: ChatCommand = {
  name: "unload",
  group: "tools",
  words: "[id]",
  pro: true,
  description: "Take an add-on out of this chat",
  changes: true,
  async run(words, { pick, log, own }) {
    const loaded = own.extensions.list();
    if (loaded.length === 0) { log("No add-on is loaded in this chat."); return; }
    const id = words || await pick("Take out which add-on?", loaded.map(one => ({ name: one.id, value: one.id })));
    if (id === null) return;
    log(own.extensions.unload(id) ? "Extension unloaded for future turns. Existing conversation and evidence remain." : "No loaded extension has that ID.");
  }
};
