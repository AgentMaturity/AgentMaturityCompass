// The names of tool programs and of their tools. Home and Approvals need them too, so this file imports nothing.
export const nameOfServer = (id) => id.slice(id.indexOf(":") + 1);

/** The name of the program that this tool belongs to, or undefined. */
export const programOfTool = (task, tool) => (task?.mcp ?? []).filter(({ tools }) => tools.some(({ as }) => as === tool)).map(({ id }) => nameOfServer(id))[0];

/** The words for one tool of a program, or undefined. Only the exact name that AMC gave counts. */
export function toolOfProgram(task, tool) {
  for (const { id, tools } of task?.mcp ?? []) {
    const found = tools.find(({ as }) => as === tool);
    if (found) return `${found.name} of ${nameOfServer(id)}`;
  }
  return undefined;
}
