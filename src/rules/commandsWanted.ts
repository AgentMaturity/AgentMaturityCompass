/** The moment when an AI needs its first command in a folder without commands: `ask_user` then takes the command too, and a person decides. */
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";

/** Whether the signed list of this folder has no line for commands. In doubt it says no, and `ask_user` stays as it is. */
export function commandsOff(workspace: string): boolean {
  try {
    const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace);
    return signatureValid && config !== null && !config.tools.allowedTools.some(({ name }) => name === "bash");
  } catch { return false; }
}

/** Why nobody can switch commands on here, for the AI, or null. */
export async function commandsStay(workspace: string): Promise<string | null> {
  const [{ commandsRefusal }, { planFixesList }] = await Promise.all([import("./commandsOn.js"), import("./listChange.js")]);
  return commandsRefusal(workspace) ?? (planFixesList(workspace) ? "A signed plan fixes the tools of this folder." : null);
}
