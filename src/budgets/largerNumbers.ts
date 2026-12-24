/** The larger numbers for a folder that has AMC's first, small ones: offered in House rules, written by `amc budgets init`. */
import YAML from "yaml";
import { loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { tailTransparencyEntries } from "../transparency/logChain.js";
import { budgetsSchema, captureBudgetsPublication, verifyBudgetsConfigSignature, type BudgetsConfig } from "./budgets.js";
import { holdsNumbersOf, startingBudgets, stillFirstNumbers, type AgentNumbers } from "./startingBudgets.js";

/**
 * Whether a rule pack or a signed plan set the rules of this workspace. Their numbers can equal AMC's first ones, and an
 * owner still chose them. What cannot be read counts as chosen, because then nobody knows.
 */
function rulesCameFromElsewhere(workspace: string): boolean {
  try {
    return loadActiveCompiledPolicy(workspace) !== null
      || tailTransparencyEntries(workspace, Number.MAX_SAFE_INTEGER).some((entry) => entry.type === "POLICY_PACK_APPLIED");
  } catch { return true; }
}

/** The larger numbers an owner of an existing folder may take over with one press, or null when somebody chose the present ones. */
export function largerNumbers(workspace: string, config: BudgetsConfig): Pick<AgentNumbers, "daily" | "perMinute"> | null {
  if (!stillFirstNumbers(config) || rulesCameFromElsewhere(workspace)) return null;
  const { daily, perMinute } = startingBudgets().budgets.perAgent.default!;
  return { daily, perMinute };
}

export class NumbersKeptError extends Error {}

/**
 * `amc budgets init`: writes the starting numbers where no file is, and over numbers that AMC wrote itself. Everything else
 * stays: numbers somebody chose, and a file whose signature is not right.
 */
export async function writeStartingBudgets(workspace: string, agentId = "default"): Promise<{ configPath: string; sigPath: string }> {
  const publication = captureBudgetsPublication(workspace);
  let perAgent: Record<string, AgentNumbers> = {};
  if (publication.bytes !== null) {
    if (!verifyBudgetsConfigSignature(workspace, publication.bytes).valid)
      throw new NumbersKeptError("AMC cannot check the signature of .amc/budgets.yaml, so it left the file alone. Run amc budgets verify. When the numbers are right, run amc budgets sign.");
    const now = budgetsSchema.parse(YAML.parse(publication.bytes.toString("utf8")) as unknown);
    if (!(holdsNumbersOf(now, startingBudgets) || (stillFirstNumbers(now) && !rulesCameFromElsewhere(workspace))))
      throw new NumbersKeptError("Somebody chose these numbers. Change them in House rules, or change .amc/budgets.yaml and run amc budgets sign.");
    ({ perAgent } = now.budgets);
  }
  const larger = (id: string): AgentNumbers => ({ ...perAgent[id], ...startingBudgets(id).budgets.perAgent[id]! });
  const agents = [...new Set([...Object.keys(perAgent), agentId])];
  const next: BudgetsConfig = { budgets: { version: 1, perAgent: Object.fromEntries(agents.map((id) => [id, larger(id)])) } };
  return (await publication.prepareAsync(Buffer.from(YAML.stringify(next)))).publish();
}
