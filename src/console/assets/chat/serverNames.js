// The names of tool programs and of their tools. Home and Approvals need them too, so this file imports nothing.
export const nameOfServer = (id) => id.slice(id.indexOf(":") + 1);

/** The words for one tool of a program, or undefined. Only the exact name that AMC gave counts. */
export function toolOfProgram(task, tool) {
  for (const { id, tools } of task?.mcp ?? []) {
    const found = tools.find(({ as }) => as === tool);
    if (found) return `${found.name} of ${nameOfServer(id)}`;
  }
  return undefined;
}
