/**
 * Folders that this process opened while nobody sat at a terminal. Two things follow in every run there: the signed
 * record says so, and a step that needs a yes is refused at once, because nobody will answer.
 * This can only refuse. It never gives a yes. An editor that a person allowed to show questions gets them (editorYes.ts).
 */
import { realpathSync } from "node:fs";
import { oneLineText } from "../utils/terminalEscape.js";

type Told = (sentence: string) => void;
interface Editor {
  readonly name: string;
  /** Read anew at each question, so taking the permission back works at once. */
  readonly asks: () => boolean;
}
const folders = new Map<string, { readonly told?: Told; readonly hint?: string }>(), editors = new Map<string, Editor>(), single = new Set<string>();
const real = (workspace: string): string => { try { return realpathSync(workspace); } catch { return workspace; } };

/** `hint`: what a person can do so that such a step gets a question. */
export function rememberNobodyHere(workspace: string, told?: Told, hint?: string): void { folders.set(real(workspace), { told, hint }); }
export function nobodyIsHere(workspace: string): boolean { return folders.has(real(workspace)); }

/** `amc ask` and `amc review` ask one question. It is no chat that somebody has open and could go on with. */
export function rememberOneQuestion(workspace: string): void { single.add(real(workspace)); }
export const asksOneQuestion = (workspace: string): boolean => single.has(real(workspace));

export function rememberEditor(workspace: string, editor: Editor): void { editors.set(real(workspace), editor); }
/** The editor that may show the questions of this run now, else null. */
export function editorAsks(workspace: string): string | null {
  const editor = editors.get(real(workspace));
  return editor?.asks() === true ? editor.name : null;
}

/** The signed row of a run in such an editor, the one of a run without anybody and the one of a single question; their sentences stand in src/evidence/recordSentences.ts. */
export const EDITOR_SHOWS_QUESTIONS = "EDITOR_SHOWS_QUESTIONS";
export const ONE_QUESTION = "ONE_QUESTION";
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
  const folder = folders.get(real(workspace));
  if (folder === undefined || editorAsks(workspace) !== null) return null;
  const sentence = `Nobody is here to say yes, so AMC did not do this step: ${stepInWords(step)}.${folder.hint === undefined ? "" : ` ${folder.hint}`}`;
  folder.told?.(sentence);
  return sentence;
}
