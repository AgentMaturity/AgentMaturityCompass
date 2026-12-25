import { resolve } from "node:path";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import type { ChatCommand } from "./command.js";

export const extensions: ChatCommand = {
  name: "extensions",
  also: ["plugins", "plugin"],
  group: "tools",
  pro: true,
  description: "List the add-ons of this chat and your plugins",
  async run(_, { say, error, own, amc }) {
    const plugins = await amc(["skills", "plugins"]);
    if (plugins.code === 0) for (const line of plugins.stdout.trimEnd().split("\n")) say(line);
    try {
      const loaded = own.extensions.inspect(), commands = own.extensions.listCommands();
      if (loaded.length === 0) { say("This chat has no add-on. /load takes a signed one from a file."); return; }
      for (const { id } of loaded) {
        const names = commands.filter(one => one.extensionId === id).map(one => `/${one.name}`);
        say(`- ${escapeTerminalControls(id)}${names.length > 0 ? `: ${names.join(", ")}` : ""}`);
      }
      say("/unload takes one out.");
    } catch (problem) { error(problem instanceof Error ? problem.message : "An add-on no longer fits its signature."); }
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
    const path = words || await question("File of the signed add-on (Enter alone stops): ");
    if (!path?.trim()) return;
    try {
      const loaded = own.extensions.load(resolve(workspace, path.trim()));
      log(`${loaded.id} is in this chat from your next question on. Fingerprint of its file: ${loaded.manifestDigest}`);
    } catch (problem) { error(problem instanceof Error ? problem.message : "AMC did not take this add-on."); }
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
    log(own.extensions.unload(id) ? "The add-on is out from your next question on. What was said and recorded stays." : "This chat has no add-on with this name.");
  }
};
