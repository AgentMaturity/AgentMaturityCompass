/** The folders outside the workspace that an agent may read, in words: what a change does, and what the owner confirms. */
import type { ToolDefinition } from "../toolhub/toolsSchema.js";

type Folders = NonNullable<ToolDefinition["folders"]>;
const mayRead = (folders: Folders): string => folders.map(({ path, agent }) => `The agent ${agent} may read the files in ${path}.`).join(" ");
const added = (was: ToolDefinition | undefined, is: ToolDefinition | undefined): Folders => (is?.folders ?? []).filter((one) => !(was?.folders ?? []).some(({ path, agent }) => path === one.path && agent === one.agent));

/** `was` is undefined for a tool that comes on. */
export function folderChange(was: ToolDefinition | undefined, is: ToolDefinition | undefined): string[] {
  const more = added(was, is), less = added(is, was);
  return [...(more.length > 0 ? [`${mayRead(more)} It changes nothing there.`] : []), ...less.map(({ path, agent }) => `The agent ${agent} can no longer read the files in ${path}.`)];
}
/** Everything that an AI reads goes to the company of that AI, and that is what an owner has to know here. */
export const folderWeaker = (was: ToolDefinition | undefined, is: ToolDefinition | undefined): string =>
  `${mayRead(added(was, is))} What it reads goes to the AI that it works with. Files that usually hold keys stay closed.`;
