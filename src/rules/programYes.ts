/**
 * "My own yes is enough" for the tools of one tool program (./ownYes.ts signs it). It names the yes that the person gave to the
 * program, so it ends by itself when the program is looked at again and its new tools are allowed. It counts only while it could
 * be signed today: never in regulated work, with a second person who may say yes, or under an organisation's rules.
 */
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";
import type { RulesInForce } from "../governor/yesOutcomes.js";
import { ownYesCounts } from "./callRule.js";
import { rulesNow } from "./commandsOn.js";
import { ListRefusal } from "./listRefusal.js";
import { oneIsEnough, ownYesOn, ownYesRefusal, type ProgramYesKind } from "./ownYes.js";

/** The own yes that could count for this tool, or null: it is no tool of a program, or one that is not treated as a bigger change. */
const kindOf = (tool: ToolDefinition | undefined): ProgramYesKind | null => tool?.context?.kind === "mcp" && tool.actionClass === "WRITE_HIGH" && tool.requireExecTicket !== true && tool.context.server.configSha256 !== undefined
  ? `mcp:${tool.context.server.id}:${tool.context.server.configSha256}` : null;
const refusalNow = (rules: RulesInForce, kind: ProgramYesKind, terminal?: boolean): string | null =>
  oneIsEnough(rules.approvals, kind) ? "One yes is enough here already." : ownYesRefusal(rules, kind, true, terminal);

/** Whether the own yes is enough for this tool now. The page and the terminal know the person in different ways, so one of the two is enough. */
export const programYesOn = (rules: RulesInForce, tool: ToolDefinition | undefined): boolean => {
  const kind = kindOf(tool);
  return kind !== null && ownYesOn(rules.approvals, kind) && (refusalNow(rules, kind) === null || refusalNow(rules, kind, true) === null);
};
const toolHere = (workspace: string, toolName: string): ToolDefinition | undefined => {
  const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace);
  return signatureValid ? config?.tools.allowedTools.find(({ name }) => name === toolName) : undefined;
};
/** The same for a question of a chat of AMC. In doubt it is not. */
export function programYesCounts(workspace: string, toolName: string): boolean {
  try { const tool = toolHere(workspace, toolName); return kindOf(tool) !== null && programYesOn(rulesNow(workspace), tool); } catch { return false; }
}
/** Whether the own yes may count for a question that a chat of AMC asks: for a command, a web page, or a tool of a program. */
export const ownYesHere = (workspace: string, toolName: string): boolean => ownYesCounts(workspace, toolName) || programYesCounts(workspace, toolName);

export interface ProgramYesView { readonly id: string; readonly on: boolean; readonly refusal: string | null }
/** Each program here with a tool that is treated as a bigger change. */
export function programYesViews(rules: RulesInForce, { tools }: ToolsConfig): ProgramYesView[] {
  const kinds = new Set(tools.allowedTools.flatMap((tool) => kindOf(tool) ?? []));
  return [...kinds].map((kind) => ({ id: kind.split(":")[1]!, on: ownYesOn(rules.approvals, kind), refusal: refusalNow(rules, kind) }));
}
/** What an owner signs for the program with this name, as it is allowed here now. */
export function programYesKind(workspace: string, id: string): ProgramYesKind {
  const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace);
  const kind = signatureValid ? config?.tools.allowedTools.map(kindOf).find((one) => one?.split(":")[1] === id) : undefined;
  if (!kind) throw new ListRefusal("NOT_POSSIBLE", `No tool of ${id} asks two people here.`);
  return kind;
}
/** The program of this tool, when the person at the terminal can sign now that the own yes is enough for it. */
export function programToSign(workspace: string, toolName: string): { readonly id: string; readonly kind: ProgramYesKind } | null {
  try {
    const kind = kindOf(toolHere(workspace, toolName)), rules = rulesNow(workspace);
    return kind === null || ownYesOn(rules.approvals, kind) || refusalNow(rules, kind, true) !== null ? null : { id: kind.split(":")[1]!, kind };
  } catch { return null; }
}
