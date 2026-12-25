// Only a literal runtime and a program supplied to the local CLI after "--" may
// replace a built-in sample. A preferred profile or an HTTP body cannot opt in.
const nodeAdapters = new Set(["langchain-node", "openai-agents-sdk", "semantic-kernel"]);
const pythonAdapters = new Set(["langchain-python", "langgraph-python", "crewai-cli", "autogen-cli", "llamaindex-python", "python-amc-sdk"]);

export function frameworkProgram(input: { adapterId?: string; command: string[]; cliProgram?: boolean }) {
  const { adapterId, command, cliProgram } = input;
  const runtime = command[0];
  if (!cliProgram || !adapterId || !runtime || !["node", "python", "python3"].includes(runtime)) return;
  if (!nodeAdapters.has(adapterId) && !pythonAdapters.has(adapterId)) return;
  if ((runtime === "node") !== nodeAdapters.has(adapterId))
    throw new Error(`Use ${nodeAdapters.has(adapterId) ? "node" : "python3"} for ${adapterId}, or generic-cli for a different runtime.`);
  if (!command[1]?.trim()) throw new Error("Supply the program to run after the runtime name.");
  return runtime;
}
