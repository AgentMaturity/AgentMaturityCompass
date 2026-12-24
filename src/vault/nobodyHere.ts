/**
 * Folders that this process opened while nobody sat at a terminal. Two things follow in every run there: the signed
 * record says so, and a step that needs a yes is refused at once, because nobody will answer.
 * This can only refuse. It never gives a yes.
 */
import { realpathSync } from "node:fs";
import { oneLineText } from "../utils/terminalEscape.js";

type Told = (sentence: string) => void;
const folders = new Map<string, Told | undefined>();
const real = (workspace: string): string => { try { return realpathSync(workspace); } catch { return workspace; } };

export function rememberNobodyHere(workspace: string, told?: Told): void { folders.set(real(workspace), told); }
export function nobodyIsHere(workspace: string): boolean { return folders.has(real(workspace)); }

/** The signed row of such a run; its sentence stands in src/evidence/recordSentences.ts. */
export const NOBODY_AT_TERMINAL = "NOBODY_AT_TERMINAL";

interface Step {
  readonly toolName: string;
  readonly display?: { readonly rawArguments?: string; readonly arguments?: Readonly<Record<string, unknown>> };
}

const VERBS: Readonly<Record<string, readonly [verb: string, argument: string]>> = {
  "fs.write": ["write", "path"], "fs.edit": ["change", "path"], "fs.read": ["read", "path"], bash: ["run", "command"], web_fetch: ["open", "url"]
};

/** What the step wanted to do, as short as "write notes.md". The arguments come from an AI: one line, escaped and cut. */
export function stepInWords({ toolName, display }: Step): string {
  const known = Object.hasOwn(VERBS, toolName) ? VERBS[toolName] : undefined;
  let given = display?.arguments;
  if (given === undefined && display?.rawArguments !== undefined) {
    try { given = JSON.parse(display.rawArguments) as Record<string, unknown>; } catch { given = undefined; }
  }
  const what = known === undefined ? undefined : given?.[known[1]];
  return typeof what === "string" && what !== "" ? `${known![0]} ${oneLineText(what, 120)}` : `use ${oneLineText(toolName, 60)}`;
}

/** The refusal when this step asks for a yes that nobody can give, else null: somebody may still answer. */
export function refusedForNobody(workspace: string, step: Step): string | null {
  if (!nobodyIsHere(workspace)) return null;
  const sentence = `Nobody is here to say yes, so AMC did not do this step: ${stepInWords(step)}.`;
  folders.get(real(workspace))?.(sentence);
  return sentence;
}
