import { hasBuiltInAdapter } from "../adapters/registry.js";

const recipes = new Map<string, ReadonlyArray<readonly [string, string]>>([
  ["langchain", [["langchain-python", "python3 agent.py"], ["langchain-node", "node agent.mjs"]]],
  ["crewai", [["crewai-cli", "python3 agent.py"]]],
  ["autogen", [["autogen-cli", "python3 agent.py"]]]
]);

/** No SDK gets installed or configured here. The caller provides the program. */
export function integrateAdapterHint(framework: string): string[] | null {
  const commands = recipes.get(framework);
  if (!commands || !commands.every(([id]) => hasBuiltInAdapter(id))) return null;
  return [
    ...(framework === "autogen" ? ["Historical launcher only. The AutoGen library has no current qualification."] : []),
    "Start AMC in your workspace. Replace the sample filename with your own program.",
    "amc up",
    ...commands.map(([id, command]) => `amc adapters run --agent default --adapter ${id} -- ${command}`),
    "Point your model client at the gateway. AMC records the process, its output and model requests that pass through the gateway.",
    "Check Records for those requests. Steps inside the framework can run outside AMC's view."
  ];
}
