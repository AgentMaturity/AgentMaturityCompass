export const CONTENT_OMISSION_CODES = ["archived-or-pruned", "byte-limit", "unsafe-address", "hit-limit", "quarantined-sessions"] as const;
export const COVERAGE_FAILURE_CODES = ["history-limit", "history-unverified", "time-limit", "text-budget", "omission-address-limit",
  "payload-unavailable", "spill-unavailable", "unsupported-content", "reviewed-hit-unavailable"] as const;

export type ContentOmissionCode = typeof CONTENT_OMISSION_CODES[number];
export type SearchCoverageFailure = typeof COVERAGE_FAILURE_CODES[number];
type OmissionAddress = { sessionId: string; eventId: string };
export type ContentOmission = { code: ContentOmissionCode; count: number; rows: OmissionAddress[] };

export const MAX_OMISSION_ADDRESS_BYTES = 64 * 1024;
export const MANUAL_CONTENT_MESSAGE = "not searched by AMC; check by hand";
export const NARROW_SUBJECT_SEARCH = "Search one identifier at a time to narrow the results.";

export function subjectOmissionName(code: ContentOmissionCode): string {
  return { "archived-or-pruned": "archived or pruned content", "byte-limit": "oversized fields",
    "unsafe-address": "unsafe row addresses", "hit-limit": "matches beyond 200 hits", "quarantined-sessions": "quarantined sessions" }[code];
}
