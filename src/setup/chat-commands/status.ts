import type { ChatCommand } from "./command.js";

export const status: ChatCommand = {
  name: "status",
  description: "Show the session, settings, workspace limits, usage and how to resume.",
  async run(_, { say, log, own }) {
    // Commands stay on one line so they can be copied; the prose wraps.
    for (const line of own.status()) if (/^(Continue in this folder|Check the record):/.test(line)) log(line); else say(line);
  }
};
