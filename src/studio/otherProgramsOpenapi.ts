/** /api/v1/other-programs in Studio's API description. src/api/otherProgramsRouter.ts answers it and docs/HELPERS.md explains it. */
import { flag, full, list, object, only, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const orNull = (description: string) => ({ type: ["string", "null"], description });
const seen = { ...text, pattern: "^([a-f0-9]{64})?$", description: "The fingerprint of the list that the person saw, empty when there was none." };
const words = {
  name: { ...text, pattern: "^[a-z0-9][a-z0-9._-]{0,63}$" }, place: { ...text, description: "The full place of the program." }, words: { ...stringList, description: "What AMC starts it with." },
  minutes: { type: "number", minimum: 1, maximum: 60, description: "How long one task may take." }, folder: orNull("A folder inside the workspace to work in. Null: an empty one that AMC removes afterwards.")
};
const state = full({ seen, damaged: orNull("Why AMC cannot use the list. Then no program starts."), programs: list(full({ ...words, problem: orNull("Why this one does not start.") })),
  stopped: orNull("What stops every program here."), offered: { ...flag, description: "Whether the signed tool list has acp_delegate." }, inChat: { ...text, description: "What happens when the AI of a chat asks for it, under the rules of this workspace." } });
const write = { method: "POST" as const, sessionOnly: true, nativeIntent: true, responses: {
  "400": { description: "AMC cannot use one of the values, found no program there, or needs the password." }, "403": { description: "Not an owner who signed in here, or records that do not verify." },
  "409": { description: "The name is taken, or the list or the program changed while the person was reading." } } };

export function otherProgramsOperations(): Paths {
  return protectedEndpoints("Helpers", [
    { method: "GET", path: "/other-programs", sessionOnly: true, summary: "Read which other AI programs of this computer may get a task", data: state },
    { ...write, path: "/other-programs", summary: "Look at a new or changed program, or sign it", description: "Without approve AMC writes nothing and starts nothing. It answers with the entry, the fingerprint of the program and the fingerprint of the list.",
      data: { oneOf: [full({ name: text, fingerprint: text, text, place: text, program: orNull("The fingerprint of the program.") }), state] },
      body: { ...object({ seen, program: only({ ...words, replaces: { ...flag, description: "Whether it is one of the list that changes." } }), approve: { ...text, description: "The fingerprint of the list that the person looked at." }, password: text }, ["seen", "program"]), additionalProperties: false } },
    { ...write, path: "/other-programs/remove", summary: "Take a program off the list", description: "The program itself stays on the computer.", data: state, body: only({ seen, name: words.name }) }
  ]);
}
