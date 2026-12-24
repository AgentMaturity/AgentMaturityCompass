import { resolve } from "node:path";
import type { ChatCommand } from "./command.js";

export const extensions: ChatCommand = {
  name: "extensions",
  description: "List loaded signed extensions and their commands.",
  async run(_, { log, error, own }) {
    try { log(JSON.stringify({ loaded: own.extensions.inspect(), commands: own.extensions.listCommands() }, null, 2)); }
    catch (problem) { error(problem instanceof Error ? problem.message : "An extension no longer verifies."); }
  }
};

export const load: ChatCommand = {
  name: "load",
  description: "Load an already signed extension manifest.",
  changes: true,
  async run(_, { workspace, question, log, error, own }) {
    const path = await question("Already signed extension manifest path (blank cancels): ");
    if (!path?.trim()) return;
    try {
      const loaded = own.extensions.load(resolve(workspace, path.trim()));
      log(`Loaded ${loaded.id}; pinned manifest ${loaded.manifestDigest}. Its context and commands apply to the next turn.`);
    } catch (problem) { error(problem instanceof Error ? problem.message : "Extension load refused."); }
  }
};

export const unload: ChatCommand = {
  name: "unload",
  description: "Unload an extension for future turns.",
  changes: true,
  async run(_, { question, log, own }) {
    const id = await question("Loaded extension ID to unload (blank cancels): ");
    if (!id?.trim()) return;
    log(own.extensions.unload(id.trim()) ? "Extension unloaded for future turns. Existing conversation and evidence remain." : "No loaded extension has that ID.");
  }
};
