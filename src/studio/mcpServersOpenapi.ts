/** /api/v1/mcp/servers/… in Studio's API description. src/api/mcpServerStepsRouter.ts answers it and docs/NATIVE_MCP.md explains it. */
import { flag, integer, object, only, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const sha256 = { ...text, pattern: "^[a-f0-9]{64}$", description: "The fingerprint of the settings that the person saw. When they are others now, nothing happens." };
const password = { ...text, format: "password", minLength: 1, maxLength: 1_024, description: "The owner's own password, checked again. It is never written down." };
const write = { sessionOnly: true, nativeIntent: true };
const refused = {
  "400": { description: "AMC did not understand the request." },
  "403": { description: "Not the owner at the computer where AMC runs, a wrong password, or records that do not verify." },
  "404": { description: "There is no saved program with this name." },
  "409": { description: "The settings changed meanwhile, the vault is locked, or this folder has not allowed the program." }
};

export function mcpServersOperations(): Paths {
  return protectedEndpoints("MCP", [
    { method: "POST", path: "/mcp/servers/{name}/try", ...write, summary: "Start a saved tool program once and see whether it works",
      description: "The name is `user:notes` or `project:notes`. Only a program that this folder allows is started.", body: only({ sha256 }), responses: refused,
      data: object({ state: { ...text, enum: ["works", "changed", "sign-in", "failed", "not-allowed"] }, tools: integer, ms: integer,
        why: { ...text, description: "Why it did not start. The last words of the program can stand in it, with every hidden sign made visible and without its keys." } }, ["state"]) },
    { method: "POST", path: "/mcp/servers/{name}/switch", ...write, summary: "Say whether each new chat in this folder starts a saved tool program", body: only({ sha256, to: { ...text, enum: ["on", "off", "must"] } }),
      responses: refused, data: object({ use: { ...text, enum: ["on", "off", "must"] } }, ["use"]) },
    { method: "POST", path: "/mcp/servers/{name}/remove", ...write, summary: "Remove a saved tool program with its tools in this folder and its sign-in", body: only({ sha256, password }),
      responses: { ...refused, "429": { description: "Too many wrong passwords. Retry-After says how many seconds to wait." } },
      data: object({ removed: flag, tools: integer, signedOut: flag, keys: { ...stringList, description: "Names of the saved keys that it used. They are still there." } }, ["removed", "tools", "signedOut", "keys"]) }
  ]);
}
