/** The limits around commands, and keys in written files, in words: what a change does, and each point that gets less strict. */
import { soundsLikeKey } from "../sandbox/commandNames.js";
import { USUAL_TIMES } from "../sandbox/fenceFields.js";
import { DEFAULT_MAX_PROCESSES } from "../sandbox/processCap.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";

type Fence = ToolDefinition["nativeSandbox"];
const HOME_OPEN = "On a Mac, commands can read your home folder again, except the places where programs keep keys.";
const WEB = "After a chat read something from the web, from another program or from another folder,", RUNS = "what a rule or a yes for the chat lets run without a question", ASKS_NOT = `${WEB} ${RUNS} goes on without one.`, SITES_STAY = `${WEB} its commands can still reach the open web sites.`;
const minutes = (count: number): string => count === 1 ? "1 minute" : `${count} minutes`;
const times = (fence: Fence): { readonly usual: number; readonly longest: number } => ({ ...USUAL_TIMES, ...fence?.times });
const programs = (fence: Fence): number => fence?.maxProcesses ?? DEFAULT_MAX_PROCESSES;

const FROM_HERE = "with the value from the environment that AMC runs in";
/** The names of the environment that one fence has and the other does not. */
const given = (was: Fence, is: Fence): readonly string[] => (is?.environmentNames ?? []).filter((name) => !was?.environmentNames?.includes(name));
/** What an owner reads before commands get a value. The value stands nowhere. */
const givenWeaker = (names: readonly string[]): string => `Commands get ${names.join(", ")}. AMC takes a value of 8 letters or more out of what they print, and a shorter one when its name sounds like a key or a password. A command can still write a value into a file, or send it to a site that is open.${names.some(soundsLikeKey) ? ` ${names.filter(soundsLikeKey).join(", ")} may hold a key or a password. Use one that is only for tests.` : ""}`;

/** Both had a fence before. A new one has its own words. */
export function fenceChange({ nativeSandbox: was }: ToolDefinition, { nativeSandbox: is }: ToolDefinition): string[] {
  if (was === undefined || is === undefined) return [];
  const [old, now] = [times(was), times(is)], [more, less] = [given(was, is), given(is, was)];
  return [...(more.length === 0 ? [] : [`Commands get ${more.join(", ")} from now on, ${FROM_HERE}.`]), ...(less.length === 0 ? [] : [`Commands no longer get ${less.join(", ")}.`]),
    ...(was.homeReading === is.homeReading ? [] : [is.homeReading === undefined ? HOME_OPEN : "On a Mac, commands read this folder and your tools, and nothing else of your home folder."]),
    ...(old.longest === now.longest ? [] : [`A command runs for ${minutes(now.longest)} at most. It was ${minutes(old.longest)}.`]), ...(old.usual === now.usual ? [] : [`AMC stops a command after ${minutes(now.usual)} when the AI names no other time. It was ${minutes(old.usual)}.`]),
    ...(was.afterWeb === is.afterWeb ? [] : [is.afterWeb === undefined ? `${WEB} AMC asks again before ${RUNS}.` : ASKS_NOT]),
    ...(was.sitesAfterWeb === is.sitesAfterWeb ? [] : [is.sitesAfterWeb === undefined ? SITES_STAY : `${WEB} its commands reach no web site any more.`]),
    ...(programs(was) === programs(is) ? [] : [`A command starts up to ${programs(is)} programs at once. It was ${programs(was)}.`])];
}
/** A less strict point of the same fields, or null. */
export const fenceWeaker = (key: string, before: ToolDefinition, after: ToolDefinition): string | null => key === "homeReading" ? HOME_OPEN : key === "afterWeb" ? ASKS_NOT : key === "sitesAfterWeb" ? SITES_STAY : key === "environmentNames" ? givenWeaker(given(before.nativeSandbox, after.nativeSandbox))
  : key === "times" || key === "maxProcesses" ? fenceChange({ ...before, nativeSandbox: { ...before.nativeSandbox!, homeReading: undefined } }, { ...after, nativeSandbox: { ...after.nativeSandbox!, homeReading: undefined } })
    .filter((line) => line.includes("programs") === (key === "maxProcesses")).join(" ") : null;

/** What stands in a new fence and is not as usual. */
export const fenceExtras = (fence: NonNullable<Fence>): string => `${fence.times ? ` One runs for ${minutes(times(fence).longest)} at most.` : ""}${fence.maxProcesses === undefined ? "" : ` They can start up to ${fence.maxProcesses} programs at once.`}${fence.environmentNames === undefined ? "" : ` ${givenWeaker(fence.environmentNames)}`}${fence.afterWeb === undefined ? "" : ` ${ASKS_NOT}`}${fence.sitesAfterWeb === undefined ? "" : ` ${WEB} its commands reach no web site any more.`}`;

const keys = ({ tools: { contentGuard } }: ToolsConfig): boolean => contentGuard?.secrets === "refuse";
export const KEYS_OPEN = "An AI may write what looks like a key or a password into a file.";
export const keysChange = (before: ToolsConfig, after: ToolsConfig): string[] => keys(before) === keys(after) ? [] : [keys(after) ? "AMC refuses to write what looks like a key into a file. It looks at what an AI writes with its file tools, not at what a command writes." : KEYS_OPEN];
