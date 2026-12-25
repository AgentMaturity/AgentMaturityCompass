import { findClosest } from "../repl/replParser.js";
import { prepareSkillTurn } from "../skills/skillTurn.js";
import { NativeTaskServiceError, type NativeTaskPrompt } from "./nativeTaskTypes.js";

/** The program of a chat looks for the name of a skill in the first words of a message only. */
const firstWords = ({ prompt, input }: NativeTaskPrompt): string => {
  const first = input?.parts[0];
  return prompt ?? (first?.type === "text" ? first.text : "");
};

/**
 * `/name` at the beginning of a message starts a skill. When it cannot, the person hears why before a chat begins or a
 * message goes out. Without this the program of the chat refuses it later, and the chat ends without an answer.
 */
export function assertSkillStarts(workspace: string, message: NativeTaskPrompt): void {
  const words = firstWords(message).trim();
  if (!words.startsWith("/")) return;
  const turn = prepareSkillTurn({ workspace, prompt: words });
  if (turn.ok) return;
  if (turn.unknown === undefined) throw new NativeTaskServiceError("SKILL_NOT_STARTED", 409, `AMC did not start this skill: ${turn.reason}`);
  const { name, known, untrusted } = turn.unknown, near = findClosest(name, [...known], name.length < 4 ? 1 : 2)[0];
  throw new NativeTaskServiceError("SKILL_NOT_STARTED", 404, `AMC has no skill /${name}.${near === undefined ? "" : ` Did you mean /${near}?`}${
    untrusted ? " Skills of this folder count once somebody trusts it on the page Folders." : ""}`);
}
