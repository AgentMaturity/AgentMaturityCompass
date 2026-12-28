/** /api/v1/key-program in Studio's API description. src/api/keyProgramRouter.ts answers it and docs/KEY_PROGRAM.md explains it. */
import { PASSWORD_PROGRAMS } from "../credentials/keyProgram.js";
import { AI_COMPANY_IDS } from "../llm/aiCompanies.js";
import { full, object, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

export function keyProgramOperations(): Paths {
  return protectedEndpoints("Keys", [
    { method: "POST", path: "/key-program", sessionOnly: true, nativeIntent: true, summary: "Have AMC ask the owner's password program for the key of an AI company", data: full({ asks: text, words: text }),
      description: "AMC starts the program once and tests the key at its company. Then it keeps the program and the words, and no key. The program runs with the rights of the person, without a shell.",
      body: object({ provider: { ...text, enum: [...AI_COMPANY_IDS] }, from: { ...text, enum: [...PASSWORD_PROGRAMS] }, words: { ...stringList, minItems: 1, maxItems: 33, description: "The name of the entry, or for `own` the program and its words." },
        address: { ...text, description: "The address of this workspace that the person read, for a key that goes there." }, password: { ...text, format: "password", minLength: 1, maxLength: 1_024 } }, ["provider", "from", "words", "password"]),
      responses: { "400": { description: "AMC did not understand the request." }, "403": { description: "Not an owner with an account at this computer, an AI's process, or a wrong password." }, "409": { description: "The program is not there or gave no key, the company refused the key, or the key comes from the environment." }, "429": { description: "Too many wrong passwords. Retry-After says how many seconds to wait." } } }
  ]);
}
