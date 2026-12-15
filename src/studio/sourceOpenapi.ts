import { flag, integer, object, protectedEndpoints, text, type Paths } from "./protectedOpenapi.js";
import { sourceCatalog } from "../compliance/regulatory/feeds.js";
import { NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE, NATIVE_CSRF_HEADER } from "./nativeAdmission.js";

const all = (fields: Record<string, object>) => object(fields, Object.keys(fields));
const rows = (items: object) => ({ type: "array", items });
const framework = { type: "string", enum: [...new Set(sourceCatalog().map(f => f.framework))] };
const severity = { type: "string", enum: ["low", "medium", "high", "critical"], description: "Keyword-based review priority." };
const date = { type: ["integer", "null"], description: "Unix milliseconds. Date-only notices keep the printed day at UTC midnight." };
const hash = { type: ["string", "null"], pattern: "^[a-f0-9]{64}$" };
const changes = rows(all({
  id: text, feedId: text, framework, contentHash: text, title: text, source: text,
  observedAt: integer, severity, effectiveDate: date, publishedDate: date, humanReviewed: { type: "boolean", const: false }
}));
const report = all({
  state: { type: "string", enum: ["unobserved", "manual-only", "baseline", "mixed", "partial", "unavailable", "compared"] },
  historyHash: hash, checkedAt: { type: ["string", "null"], format: "date-time" },
  dueCount: integer, attempted: integer, liveCount: integer, manualCount: integer, failedCount: integer,
  newCount: integer, count: integer, truncated: flag, reviewRequired: { type: "boolean", const: true }, changes,
  observations: rows(all({ name: text, framework, url: text, feedId: text, matches: integer, checkedAt: date, nextCheckAt: date,
    lastSuccessfulAt: date, contentHash: hash,
    status: { type: "string", enum: ["manual-only", "unobserved", "baseline", "error", "unchanged", "changed"] } })),
  results: rows(all({ feedId: text, timestamp: integer, status: { type: "string", enum: ["new_content", "changed", "unchanged", "error"] }, changes }))
});
const responses = {
  "400": { description: "Unsupported or repeated filter." },
  "409": { description: "Busy, unable to sign, or unable to verify the saved record." }
};

export function sourceOperations(): Paths {
  const path = "/compliance/regulatory/";
  const result = protectedEndpoints("Official sources", [
    { method: "GET", path: path + "feeds", summary: "List available publishers and sources for manual review",
      description: "The catalogue contains historical reachability notes. Use the saved observations for this workspace’s last reading.",
      data: all({ count: integer, feeds: rows(all({ id: text, name: text, url: text, framework, enabled: flag,
        pollIntervalMs: integer, contract: { type: "string", enum: ["live", "manual-review-required"] } })) }) },
    { method: "GET", path: path + "changes", summary: "Read the workspace’s last verified comparison without contacting publishers",
      description: "Up to 60 recent matches across all sources are retained before filtering. Review the coverage and due dates even when there are no matches.",
      query: { framework, severity }, data: report, responses },
    { method: "POST", path: path + "check", summary: "Contact due sources and sign a comparison in this workspace",
      description: "An owner session or the admin token is required for this signing action. Only configured public URLs can be checked. Cookie requests require the Studio origin and the session proof. The first successful reading sets a baseline. Changes are unreviewed leads. A successful response can report unavailable sources and never establishes legal compliance.",
      body: { ...object({ framework }), additionalProperties: false }, bodyOptional: true, data: report, responses }
  ]);
  result["/api/v1" + path + "check"]!.post!.parameters = [
    { name: NATIVE_INTENT_HEADER, in: "header", required: true, schema: { type: "string", enum: [NATIVE_INTENT_VALUE] } },
    { name: NATIVE_CSRF_HEADER, in: "header", description: "Required for a browser session.", required: false, schema: text }
  ];
  return result;
}
