import type { ProjectedSpan, ProjectionPage, ProjectionQuery, ProjectionSource } from "../watch/traceProjection.js";

export interface ProjectTraceReaderOptions {
  /** Studio HTTP base, optionally including its workspace routing prefix. */
  baseUrl: string;
  /** Node clients can supply the authorized tracked human's Cookie header. Browsers use their same-origin session. */
  sessionCookie?: string;
  timeoutMs?: number;
  /** Pin the responding workspace, including on empty pages. Requires a server returning X-AMC-Workspace-Id. */
  expectedWorkspaceId?: string;
  maxResponseBytes?: number;
  /** Called before each network request, including continuation pages. A refusal prevents dispatch. */
  beforeRequest?: (address: string) => void;
}

export function createProjectTraceReader(opts: ProjectTraceReaderOptions) {
  const root = new URL(opts.baseUrl);
  const loopback = ["localhost","127.0.0.1","[::1]"].includes(root.hostname);
  if (root.username || root.password || root.search || root.hash || !(root.protocol === "https:" || (loopback && root.protocol === "http:"))) {
    throw new Error("Trace reader requires an HTTPS Studio URL or loopback HTTP.");
  }
  const timeout = opts.timeoutMs ?? 15_000;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120_000) throw new Error("Invalid trace reader timeout.");
  const limit = opts.maxResponseBytes;
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 8 * 1024 * 1024)) throw new Error("Invalid trace reader byte limit.");
  const base = root.toString().replace(/\/+$/, "") + "/api/v1/trace-projections/";
  async function get<T>(route: string, fields: Record<string, string | number | undefined>): Promise<T> {
    const url = new URL(base + route);
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) url.searchParams.set(k, String(v));
    const headers: Record<string,string> = { accept: "application/json" };
    if (opts.sessionCookie) headers.cookie = opts.sessionCookie;
    opts.beforeRequest?.(url.origin + url.pathname);
    const result = await fetch(url, {headers, redirect:"error", credentials:"same-origin", cache:"no-store", signal:AbortSignal.timeout(timeout)});
    if (!result.ok || (opts.expectedWorkspaceId !== undefined && result.headers.get("x-amc-workspace-id") !== opts.expectedWorkspaceId)) {
      await result.body?.cancel();
      if (!result.ok) throw new Error("Trace read refused or unavailable (HTTP " + result.status + ").");
      throw new Error("Trace read returned an unexpected workspace identity.");
    }
    if (limit !== undefined) {
      const reader = result.body?.getReader();
      if (!reader) throw new Error("Trace read returned an empty body.");
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const {value, done} = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > limit) { await reader.cancel(); throw new Error("Trace response exceeds the byte budget."); }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      return JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(bytes)) as T;
    }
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
