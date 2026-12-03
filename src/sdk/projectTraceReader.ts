import type { ProjectedSpan, ProjectionPage, ProjectionQuery, ProjectionSource } from "../watch/traceProjection.js";

export interface ProjectTraceReaderOptions {
  /** Studio HTTP base, optionally including its workspace routing prefix. */
  baseUrl: string;
  /** Node clients can supply the authorized tracked human's Cookie header. Browsers use their same-origin session. */
  sessionCookie?: string;
  timeoutMs?: number;
}

export function createProjectTraceReader(opts: ProjectTraceReaderOptions) {
  const root = new URL(opts.baseUrl);
  const loopback = ["localhost","127.0.0.1","[::1]"].includes(root.hostname);
  if (root.username || root.password || root.search || root.hash || !(root.protocol === "https:" || (loopback && root.protocol === "http:"))) {
    throw new Error("Trace reader requires an HTTPS Studio URL or loopback HTTP.");
  }
  const timeout = opts.timeoutMs ?? 15_000;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120_000) throw new Error("Invalid trace reader timeout.");
  const base = root.toString().replace(/\/+$/, "") + "/api/v1/trace-projections/";
  async function get<T>(route: string, fields: Record<string, string | number | undefined>): Promise<T> {
    const url = new URL(base + route);
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) url.searchParams.set(k, String(v));
    const headers: Record<string,string> = { accept: "application/json" };
    if (opts.sessionCookie) headers.cookie = opts.sessionCookie;
    const result = await fetch(url, {headers, redirect:"error", credentials:"same-origin", cache:"no-store", signal:AbortSignal.timeout(timeout)});
    if (!result.ok) throw new Error("Trace read refused or unavailable (HTTP " + result.status + ").");
    return await result.json() as T;
  }
  function page(route: "spans" | "export", q: ProjectionQuery): Promise<ProjectionPage> {
    return get(route, { agent:q.agentId, project:q.projectId, trace:q.traceId, lease:q.leaseId, status:q.status, kind:q.kind,
      from:q.fromMs, until:q.untilMs, limit:q.limit, cursor:q.cursor });
  }
  return {
    list(q: ProjectionQuery) { return page("spans", q); },
    exportPage(q: ProjectionQuery) { return page("export", q); },
    open(s: ProjectionSource): Promise<ProjectedSpan> {
      return get("span", {agent:s.agentId, project:s.projectId, lease:s.leaseId, event:s.eventId});
    },
  };
}
