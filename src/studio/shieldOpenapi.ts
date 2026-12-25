import { flag, integer, object, protectedEndpoints, text, type Paths } from "./protectedOpenapi.js";

export function reviewOperations(): Paths {
  return protectedEndpoints("Safety review", [
    { method: "GET", path: "/shield/score-explainability/{runId}", summary: "Read the evidence behind a score",
      query: { agentId: text }, data: object({ agentId: text, runId: text, failClosed: flag }),
      responses: { "404": { description: "The score explanation is unavailable." } } },
    { method: "GET", path: "/shield/exploit-confirmation/scopes/{scopeId}",
      summary: "Inspect the saved scope of an authorized review",
      data: object({ scope: object({}) }), responses: { "404": { description: "No saved scope was found." } } },
    { method: "GET", path: "/shield/red-team/status", summary: "Inspect the status of the safety testing module",
      description: "Module availability does not establish safety or authorization to conduct a test." },
    { method: "POST", path: "/shield/red-team/attack", summary: "Request a restricted test scenario",
      description: "For an authorized simulation only. The response is test material and gives no assurance about a live deployment.",
      body: object({}), bodyOptional: true, data: object({ generated: integer }) }
  ]);
}
