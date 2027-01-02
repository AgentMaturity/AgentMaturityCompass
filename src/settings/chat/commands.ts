import { settingAt } from "../register.js";
import type { ChatOptions } from "./option.js";

/** Both work the same way with every AI. The default needs no option. */
export const COMMANDS: ChatOptions = {
  "chat.command-time": { program: (_, minutes) => minutes === settingAt("chat.command-time").control.default ? {} : { commandMinutes: minutes } },
  "chat.command-output": { program: (_, kb) => kb === settingAt("chat.command-output").control.default ? {} : { commandOutputKb: Number(kb) } }
};
