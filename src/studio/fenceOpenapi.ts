/** /api/v1/fence/try in Studio's API description. src/api/fenceRouter.ts answers it, and docs/SANDBOX.md explains it. */
import { flag, object, protectedEndpoints, text, type Paths } from "./protectedOpenapi.js";

const row = { id: { ...text, enum: ["look", "outside", "network"] }, title: text,
  result: { ...text, enum: ["worked", "stopped", "not-stopped", "unknown"], description: "worked and stopped are good. unknown: AMC could not try it." }, sentence: text };

export function fenceOperations(): Paths {
  return protectedEndpoints("Workspace policy", [
    { method: "POST", path: "/fence/try", summary: "Try the fence around commands", sessionOnly: true, nativeIntent: true,
      description: "Runs three fixed commands inside the fence: a list of the files here, a write outside of the folder, and a call to a small server that AMC opens on 127.0.0.1 for this. It takes no command. A signed row holds the results.",
      body: { ...object({}, []), additionalProperties: false },
      data: object({ good: flag, sentence: text, tries: { type: "array", items: object(row, Object.keys(row)) } }, ["good", "sentence", "tries"]),
      responses: {
        "403": { description: "Only an owner or an operator with an account of their own may try it." },
        "409": { description: "BUSY: a try runs already. NOT_NOW: AMC cannot check the rules of this folder or sign a record now. The error says which." }
      } }
  ]);
}
