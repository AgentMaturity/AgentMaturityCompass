/**
 * The names of the tools that a new chat with a folder pins, beyond what the signed list and the shell already decide
 * (`offeredTools` in ./nativeTaskService.ts). A strict folder keeps the tools it was reviewed with: the to-do list, the
 * plan and the questions of the AI stay out there, also when somebody added them to its list by hand.
 */
import { RECORD_TOOL_NAMES } from "../setup/startingRules.js";
import { ordinaryWorkspace } from "./regulatedWorkspace.js";

export const namesForNewChat = (workspace: string, offered: readonly string[]): string[] =>
  (ordinaryWorkspace(workspace) ? [...offered] : offered.filter((name) => !RECORD_TOOL_NAMES.includes(name))).sort();
