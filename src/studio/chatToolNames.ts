/**
 * The names of the tools that a chat with a folder pins, beyond what the signed list and the shell already decide
 * (`offeredTools` in ./nativeTaskService.ts). A strict folder keeps the tools it was reviewed with: the to-do list, the
 * plan and the questions of the AI stay out there, also when somebody added them to its list by hand.
 */
import { ADVICE_ONLY, OWN_LIST, planTools } from "../a4/planTools.js";
import { settingsOf } from "../settings/settingsStore.js";
import { RECORD_TOOL_NAMES } from "../setup/startingRules.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { NativeTaskServiceError, type NativeTaskActor } from "./nativeTaskTypes.js";
import { ordinaryWorkspace } from "./regulatedWorkspace.js";

/** Tools whose answer comes as the next message. Only the page draws what they hand over, so only its chats have them. */
const QUESTION = "ask_user", HAND_OVER = ["plan_exit", QUESTION];
/** What another program asks a person for. Its question carries no step that the page could show, so a chat of the page has no such tool, and AMC tells the program no. */
export const shownInChat = ({ name }: { readonly name: string }): boolean => name !== "acp_delegate_permission";
/** What a plan by the clock may use of the signed list. Nobody sits beside it, so it looks at files of this folder and does nothing else:
 *  no commands, no web, no helpers, no tool program, and no folder outside. */
const PLAN_READS: readonly string[] = ["fs.read", "glob", "grep", "ls"];
export const namesForPlan = (offered: readonly string[]): string[] => PLAN_READS.filter((name) => offered.includes(name));
type Named = readonly { readonly name: string }[];
const handOver = (signed: Named): string[] => signed.map(({ name }) => name).filter((name) => HAND_OVER.includes(name));

/** The person's own choice, for new chats: "The AI may ask me questions". */
const mayAsk = (actor: NativeTaskActor): boolean => settingsOf(browserPerson(actor.principalId)).get("chat.questions");

/** Of these tools the ones that the finished Setup of the agent names, or all of them where it has none (src/a4/planTools.ts). */
export function namesInPlan(workspace: string, agentId: string, names: readonly string[]): string[] {
  const plan = planTools(workspace, agentId);
  return names.filter((name) => plan?.includes(name) !== false);
}

/** Why a chat with this agent has no folder. */
export const noTools = (workspace: string, agentId: string): string => planTools(workspace, agentId)?.length === 0 ? ADVICE_ONLY : "No tools are available. Start this chat without tools.";
/** Tool programs bring tools that no plan names. */
export function assertNoPlan(workspace: string, agentId: string): void {
  if (planTools(workspace, agentId)) throw new NativeTaskServiceError("PLAN_TOOLS", 409, `${OWN_LIST} Switch them off for this chat.`);
}
/** What the page needs to know: a finished Setup names the tools of every chat with its agent. A new plan may still name others, so the list of the folder stays whole beside it. */
export function plannedHere(workspace: string, agentId: string): { readonly planned?: { readonly tools: readonly string[]; readonly message: string } } {
  try {
    const tools = planTools(workspace, agentId);
    return tools === null ? {} : { planned: { tools, message: tools.length === 0 ? ADVICE_ONLY : "The Setup of this agent names the tools of this chat. Settings, What an AI may do, says what needs a yes." } };
  } catch (error) { return { planned: { tools: [], message: error instanceof Error ? error.message : String(error) } }; }
}

export function namesForNewChat(workspace: string, actor: NativeTaskActor, all: readonly string[], signed: Named, inBackground: boolean, planned = false): string[] {
  return namesInPlan(workspace, actor.agentId, forNewChat(workspace, actor, all, signed, inBackground, planned));
}
function forNewChat(workspace: string, actor: NativeTaskActor, all: readonly string[], signed: Named, inBackground: boolean, planned: boolean): string[] {
  if (planned) return namesForPlan(all);
  const offered = all.filter((name) => shownInChat({ name }));
  if (!ordinaryWorkspace(workspace)) return offered.filter((name) => !RECORD_TOOL_NAMES.includes(name)).sort();
  return [...offered, ...(actor.pageChat && !actor.demo && !inBackground ? handOver(signed).filter((name) => name !== QUESTION || mayAsk(actor)) : [])].sort();
}

/** Whether the AI of a new chat of the page with this folder may ask this person questions. */
export const asksHere = (workspace: string, actor: NativeTaskActor, signed: Named): boolean =>
  !actor.demo && namesInPlan(workspace, actor.agentId, handOver(signed)).includes(QUESTION) && mayAsk(actor) && ordinaryWorkspace(workspace);

/** Every name that a chat may have pinned under this signed list. */
export const pinnable = (offered: Named, signed: Named): Set<string> => new Set([...offered.map(({ name }) => name), ...handOver(signed)]);
