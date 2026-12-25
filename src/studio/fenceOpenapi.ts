/** /api/v1/fence in Studio's API description. src/api/fenceRouter.ts answers it, and docs/SANDBOX.md explains it. */
import { flag, integer, object, protectedEndpoints, text, type Paths } from "./protectedOpenapi.js";

const row = { id: { ...text, enum: ["look", "outside", "network"] }, title: text,
  result: { ...text, enum: ["worked", "stopped", "not-stopped", "unknown"], description: "worked and stopped are good. unknown: AMC could not try it." }, sentence: text };

const downloads = object({ bytes: integer, sentence: text }, ["bytes", "sentence"]);

const reached = { site: text, port: integer, by: { ...text, enum: ["command", "web-tool", "person"] }, letThrough: integer, stopped: integer, firstAt: integer, lastAt: integer, what: text };
const reachedList = { checked: { ...flag, description: "False: a row was changed or is missing. The list is only what stands there now." }, sentence: text,
  gaps: { type: "array", items: text, description: "What the list cannot say." }, wanted: { type: "array", items: text, description: "The sites that commands wanted to reach and that the signed rules still close. AMC leaves out addresses inside the own network." }, sites: { type: "array", items: object(reached, Object.keys(reached)) },
  more: { ...integer, description: "How many more there are than the 200 in the list." }, allowed: { type: "array", items: object({ since: integer, sites: { type: "array", items: text } }, ["since", "sites"]) } };

export function fenceOperations(): Paths {
  return protectedEndpoints("Workspace policy", [
    { method: "POST", path: "/fence/try", summary: "Try the fence around commands", sessionOnly: true, nativeIntent: true,
      description: "Runs three fixed commands inside the fence: a list of the files here, a write outside of the folder, and a call to a small server that AMC opens on 127.0.0.1 for this. It takes no command. A signed row holds the results.",
      body: { ...object({}, []), additionalProperties: false },
      data: object({ good: flag, sentence: text, tries: { type: "array", items: object(row, Object.keys(row)) } }, ["good", "sentence", "tries"]),
      responses: {
        "403": { description: "Only an owner or an operator with an account of their own may try it." },
        "409": { description: "BUSY: a try runs already. NOT_NOW: AMC cannot check the rules of this folder or sign a record now. The error says which." }
      } },
    { method: "GET", path: "/fence/downloads", summary: "How much space the downloads of commands take", data: downloads,
      description: "Commands keep a home folder of their own for this workspace, so that a build downloads its packages only once. It lies among the caches of the person and not in the workspace." },
    { method: "GET", path: "/fence/reached", query: { session: text }, summary: "Which web sites commands reached or wanted to reach", data: object(reachedList, Object.keys(reachedList)),
      description: "Read from the signed rows of the last 7 days, or of one chat. The rows hold the name of a site and never a page of it.",
      responses: { "404": { description: "There is no record of a chat with this number." }, "409": { description: "AMC cannot read its records now." } } },
    { method: "POST", path: "/fence/downloads/empty", summary: "Delete the downloads of commands", sessionOnly: true, nativeIntent: true,
      description: "Empties that one folder and nothing else. A signed row holds the person and the size.",
      body: { ...object({}, []), additionalProperties: false }, data: downloads,
      responses: {
        "403": { description: "Only an owner or an operator with an account of their own may empty it." },
        "409": { description: "BUSY: AMC is still busy with the last one. NOT_NOW: a command still runs, a hold keeps the downloads, or AMC cannot sign a record now. The error says which." }
      } }
  ]);
}
