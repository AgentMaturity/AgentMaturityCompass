import { frameworkChoices } from "../compliance/frameworks.js";
import { STATIONS } from "../domains/stations.js";
import { controlPaths, readers } from "./controlOpenapi.js";
import { flag, integer, number, object, stringList, text, type Paths } from "./protectedOpenapi.js";

const station = { ...text, enum: [...STATIONS] };
const framework = { ...text, enum: frameworkChoices() };
const review = object({ status: text, flags: stringList, expertSignOff: {} });
const score = { type: ["number", "null"], minimum: 0, maximum: 1 };
const counts = { satisfied: integer, missing: integer, notEvaluated: integer, score };
const report = { framework, station, familyReview: review };
const query = { framework: { ...text, default: "SOC2" }, station };
const period = (days: number) => ({ ...query, window: { ...text, pattern: "^[0-9]+[dhm]$", default: days + "d" } });
const scope = "Choose a framework ID from /compliance/verify. Set a station to evaluate only mappings tagged for that station. A null score means no checks were evaluated. A coverage score cannot certify compliance.";
const responses = { "400": { description: "Choose one supported value per filter and a positive time window." } };
const list = (items: object) => ({ type: "array", items });

export function complianceReadOperations(): Paths {
  return controlPaths("Compliance evidence", [
    { method: "GET", path: "/compliance/verify", access: readers, summary: "Check the mapping signature and list available filters",
      description: "A valid signature covers the configuration. Applicability and review require separate evidence.",
      data: object({ valid: flag, reason: { type: ["string", "null"] },
        frameworks: list(object({ id: framework, name: text, stations: list(station) }, ["id", "name", "stations"])),
        stations: list(object({ id: station, name: text }, ["id", "name"]))
      }, ["valid", "frameworks", "stations"]) },
    { method: "GET", path: "/compliance/report", access: readers, summary: "Read an agent's evidence for a framework",
      description: scope, query: { ...period(14), agentId: { ...text, default: "default" } }, responses,
      data: object({ ...report, reportId: text, agentId: text, configTrusted: flag, windowStartTs: integer, windowEndTs: integer,
        coverage: object({ ...counts, evaluated: integer }, ["satisfied", "missing", "notEvaluated", "evaluated", "score"]),
        categories: list(object({ id: text, category: text, result: text, description: text, status: text,
          notEvaluatedReasons: stringList, neededToSatisfy: stringList, evidenceRefs: list(object({ eventId: text, eventHash: text, eventType: text }))
        })), trustTierCoverage: object({ observed: number, attested: number, selfReported: number })
      }, ["agentId", "framework", "categories", "coverage", "configTrusted"]) },
    { method: "GET", path: "/compliance/fleet", access: readers, summary: "Compare evidence across agents",
      description: scope + " To compare agents at the same cutoff, pass the first report's window and windowEndTs.", responses,
      query: { ...period(30), windowEndTs: { ...integer, minimum: 1, description: "End time in milliseconds, no later than now." } },
      data: object({ ...report, generatedTs: integer, windowStartTs: integer, windowEndTs: integer, agents: list(object({ ...counts, agentId: text, configTrusted: flag, claim: object({}) },
        ["agentId", "score", "satisfied", "missing", "notEvaluated"])) }, ["framework", "windowStartTs", "windowEndTs", "agents"]) }
  ]);
}
