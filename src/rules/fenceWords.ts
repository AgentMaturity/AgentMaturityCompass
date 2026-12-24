/** The limits around commands, and keys in written files, in words: what a change does, and each point that gets less strict. */
import { USUAL_TIMES } from "../sandbox/fenceFields.js";
import { DEFAULT_MAX_PROCESSES } from "../sandbox/processCap.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";

type Fence = ToolDefinition["nativeSandbox"];
const HOME_OPEN = "On a Mac, commands can read your home folder again, except the places where programs keep keys.";
const WEB = "After a chat read something from the web, from another program or from another folder,", ASKS_NOT = `${WEB} commands that a rule lets run without a question go on without one.`, SITES_STAY = `${WEB} its commands can still reach the open web sites.`;
const minutes = (count: number): string => count === 1 ? "1 minute" : `${count} minutes`;
const times = (fence: Fence): { readonly usual: number; readonly longest: number } => ({ ...USUAL_TIMES, ...fence?.times });
const programs = (fence: Fence): number => fence?.maxProcesses ?? DEFAULT_MAX_PROCESSES;

/** Both had a fence before. A new one has its own words. */
export function fenceChange({ nativeSandbox: was }: ToolDefinition, { nativeSandbox: is }: ToolDefinition): string[] {
  if (was === undefined || is === undefined) return [];
  const [old, now] = [times(was), times(is)];
  return [...(was.homeReading === is.homeReading ? [] : [is.homeReading === undefined ? HOME_OPEN : "On a Mac, commands read this folder and your tools, and nothing else of your home folder."]),
    ...(old.longest === now.longest ? [] : [`A command runs for ${minutes(now.longest)} at most. It was ${minutes(old.longest)}.`]), ...(old.usual === now.usual ? [] : [`AMC stops a command after ${minutes(now.usual)} when the AI names no other time. It was ${minutes(old.usual)}.`]),
    ...(was.afterWeb === is.afterWeb ? [] : [is.afterWeb === undefined ? `${WEB} commands that a rule lets run without a question ask again in that chat.` : ASKS_NOT]),
    ...(was.sitesAfterWeb === is.sitesAfterWeb ? [] : [is.sitesAfterWeb === undefined ? SITES_STAY : `${WEB} its commands reach no web site any more.`]),
    ...(programs(was) === programs(is) ? [] : [`A command starts up to ${programs(is)} programs at once. It was ${programs(was)}.`])];
}
/** A less strict point of the same fields, or null. */
export const fenceWeaker = (key: string, before: ToolDefinition, after: ToolDefinition): string | null => key === "homeReading" ? HOME_OPEN : key === "afterWeb" ? ASKS_NOT : key === "sitesAfterWeb" ? SITES_STAY
  : key === "times" || key === "maxProcesses" ? fenceChange({ ...before, nativeSandbox: { ...before.nativeSandbox!, homeReading: undefined } }, { ...after, nativeSandbox: { ...after.nativeSandbox!, homeReading: undefined } })
    .filter((line) => line.includes("programs") === (key === "maxProcesses")).join(" ") : null;

/** What stands in a new fence and is not as usual. */
export const fenceExtras = (fence: NonNullable<Fence>): string => `${fence.times ? ` One runs for ${minutes(times(fence).longest)} at most.` : ""}${fence.maxProcesses === undefined ? "" : ` They can start up to ${fence.maxProcesses} programs at once.`}${fence.afterWeb === undefined ? "" : ` ${ASKS_NOT}`}${fence.sitesAfterWeb === undefined ? "" : ` ${WEB} its commands reach no web site any more.`}`;

const keys = ({ tools: { contentGuard } }: ToolsConfig): boolean => contentGuard?.secrets === "refuse";
export const KEYS_OPEN = "An AI may write what looks like a key or a password into a file.";
export const keysChange = (before: ToolsConfig, after: ToolsConfig): string[] => keys(before) === keys(after) ? [] : [keys(after) ? "AMC refuses to write what looks like a key into a file. It looks at what an AI writes with its file tools, not at what a command writes." : KEYS_OPEN];
