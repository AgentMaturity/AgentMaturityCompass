/**
 * The two numbers of one chat for its commands: how long one may run, and how much of its output the AI sees. They come
 * from the settings of the person (src/settings/register/commands.ts) and can only make AMC's own numbers smaller. The
 * checks of the workspace keep their own time, and a command in the background keeps the one of job_start.
 */
import { InvalidArgumentError } from "commander";

export const LONGEST_COMMAND_MINUTES = 10;
/** What the AI sees of each of the two outputs of a command, in KB. */
export const OUTPUT_KB = ["16", "32", "64"] as const;

export interface CommandLimits { readonly minutes: number; readonly outputKb: number }
/** As typed at a terminal. */
export interface CommandLimitOptions { readonly commandMinutes?: string | undefined; readonly commandOutputKb?: string | undefined }

type Flag = [flags: string, description: string, check: (value: string) => string];
const oneOf = (values: readonly string[], words: string) => (value: string): string => {
  if (!values.includes(value)) throw new InvalidArgumentError(words);
  return value;
};
export const COMMAND_MINUTES: Flag = ["--command-minutes <n>", `longest time of one command of the agent, 1 to ${LONGEST_COMMAND_MINUTES} minutes (default ${LONGEST_COMMAND_MINUTES}); a command in the background has its own time`,
  oneOf(Array.from({ length: LONGEST_COMMAND_MINUTES }, (_, at) => String(at + 1)), `Choose 1 to ${LONGEST_COMMAND_MINUTES} minutes.`)];
export const COMMAND_OUTPUT_KB: Flag = ["--command-output-kb <n>", `how much of a command's output the agent sees: ${OUTPUT_KB.join(", ")} (default 64); the middle is left out`, oneOf(OUTPUT_KB, `Choose ${OUTPUT_KB.join(", ")}.`)];

/** Nothing when nobody chose a number, so everything stays as it is. */
export function commandLimitsOf({ commandMinutes, commandOutputKb }: CommandLimitOptions): { readonly commandLimits?: CommandLimits } {
  if (commandMinutes === undefined && commandOutputKb === undefined) return {};
  return { commandLimits: { minutes: Math.min(Number(commandMinutes ?? LONGEST_COMMAND_MINUTES), LONGEST_COMMAND_MINUTES), outputKb: Number(commandOutputKb ?? 64) } };
}
