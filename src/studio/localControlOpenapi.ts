import { controlPaths, operators, readers } from "./controlOpenapi.js";
import { flag, integer, number, object, stringList, text, type Paths } from "./protectedOpenapi.js";

const command = object({
  command: { ...text, maxLength: 2000, pattern: "\\S" },
  args: { type: "object", additionalProperties: text },
  confirm: flag, format: { ...text, enum: ["json", "text"] },
  timeout: { ...number, exclusiveMinimum: 0, maximum: 300000, description: "Milliseconds, default 120000." }
}, ["command"]);
const result = object({ ok: flag, command: text, exitCode: integer, stdout: text, stderr: text, durationMs: number, structured: {} });
const localOnly = { "404": { description: "Host mode does not offer the CLI bridge." } };
const execution = {
  ...localOnly,
  "400": { description: "Invalid command request." },
  "422": { description: "The command ran and reported a failure." }
};
const scoring = {
  "404": { description: "This local scoring action is unavailable in host mode." },
  "422": { description: "Scoring reported a failure." }
};
const permission = "Operators can use a limited set of read-only commands. Broader access requires the owner role or an admin token. " +
  "Only supported commands can run here. Some require explicit confirmation.";

export function localControlOperations(): Paths {
  return controlPaths("Studio", [
    { method: "GET", path: "/favicon.ico", summary: "Read the Studio icon", access: "public",
      download: { "image/png": { schema: { type: "string", format: "binary" } } } },
    { method: "GET", path: "/events/org", summary: "Subscribe to organization events", access: readers,
      download: { "text/event-stream": { schema: text } },
      responses: { "503": { description: "The stream limit was reached. Close another connection first." } } },
    { method: "GET", path: "/console/snapshot", summary: "Write and return the signed console snapshot", access: readers,
      data: object({ snapshotPath: text, signaturePath: text }) },
    { method: "POST", path: "/pair/create", summary: "Create a short-lived pairing code", access: operators,
      description: "Supply agentName for an agent bridge code (ttlMinutes). Without a name this requests a local network sign-in code (ttlSeconds), which requires the owner role and signed pairing settings.",
      bodyOptional: true, body: object({ agentName: text, ttlMinutes: number, ttlSeconds: number }),
      data: object({ pairingId: text, code: text, expiresTs: number, agentId: text, mode: { ...text, enum: ["AGENT_BRIDGE", "LAN_LOGIN"] } }) },
    { method: "POST", path: "/pair/redeem", summary: "Trade an agent pairing code for a lease", access: "public",
      body: object({ code: { ...text, pattern: "\\S" }, leaseTtlMinutes: number }, ["code"]),
      data: object({ ok: flag, pairingId: text, agentId: text, workspaceId: text, expiresTs: number, lease: text }),
      responses: { "429": { description: "Too many pairing attempts." } } },
    { method: "POST", path: "/pair/claim", summary: "Pair this browser on a local network", access: "public",
      description: "Sets the amc_pairing cookie. Sign in separately with /auth/login in this browser.",
      body: object({ code: { ...text, pattern: "\\S" } }, ["code"]), data: object({ ok: flag, expiresTs: number }) },
    { method: "POST", path: "/onboarding/run", summary: "Run the local onboarding assessment", access: operators,
      data: object({ result, state: object({}), activation: object({}) }), responses: scoring },
    { method: "POST", path: "/agents/{agentId}/full-score", summary: "Run a full score for one local agent", access: operators,
      data: result, responses: scoring },
    { method: "GET", path: "/cli/commands", summary: "List available commands", access: operators,
      description: permission, data: object({ commands: stringList }), responses: localOnly },
    { method: "POST", path: "/cli/validate", summary: "Check a command without running it", access: operators,
      description: permission + " Check valid in the response, including on HTTP 200.",
      body: command, data: object({ valid: flag, error: { type: ["string", "null"] }, status: integer }), responses: localOnly },
    { method: "POST", path: "/cli/exec", summary: "Run one authorized command", access: operators,
      description: permission, body: command, data: result, responses: execution },
    { method: "POST", path: "/cli/batch", summary: "Check all commands first, then run them in order", access: operators,
      description: permission, body: object({ commands: { type: "array", maxItems: 20, items: command }, stopOnError: flag }, ["commands"]),
      data: object({ ok: flag, results: { type: "array", items: result }, totalDurationMs: number }), responses: execution }
  ]);
}
