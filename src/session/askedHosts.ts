/** Where the questions of a chat went, as its signed record says. The settings of today can say something else. */
import type { EvidenceEvent } from "../types.js";

/** Every host that got a question, in order, each one once. Made-up answers have none. */
export function askedHosts(rows: readonly Pick<EvidenceEvent, "event_type" | "meta_json">[]): readonly string[] {
  const hosts = new Set<string>();
  for (const { event_type: type, meta_json: json } of rows) {
    if (type !== "request/header") continue;
    try {
      const { providerId, physicalRoute } = JSON.parse(json) as { providerId?: unknown; physicalRoute?: { baseUrl?: unknown } };
      if (providerId !== "stub" && typeof physicalRoute?.baseUrl === "string") hosts.add(new URL(physicalRoute.baseUrl).host);
    } catch { /* a row that AMC cannot read names no host */ }
  }
  return [...hosts];
}
