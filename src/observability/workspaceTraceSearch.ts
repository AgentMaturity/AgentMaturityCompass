import { registerProjectTraceSharedReference } from "./projectTraceSharedReference.js";
import { checkScopedEgress } from "../residency/checkEgress.js";
import type { Command } from "commander";
import { z } from "zod";
import { createProjectTraceReader } from "../sdk/projectTraceReader.js";
import { readPrivateTokenFile } from "../setup/nativeApprovalIdentity.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { projectPrefix, projectionFilters, TRACE_PROJECTION_POLICY_SHA256 } from "../watch/traceProjection.js";

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const ids = projectionFilters.pick({ agentId: true, projectId: true });
const connection = ids
  .extend({
    baseUrl: z.string().url().max(4096),
    workspaceId: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
    sessionToken: z
      .string()
      .min(1)
      .max(12_288)
      .regex(/^[A-Za-z0-9._-]+$/),
  })
  .strict();
const request = projectionFilters
  .pick({ fromMs: true, untilMs: true, traceId: true, status: true, kind: true })
  .extend({
    fromMs: z.number().int().nonnegative().safe(),
    untilMs: z.number().int().positive().safe(),
    maxPages: z.number().int().min(1).max(25),
    parents: z.boolean().optional(),
  })
  .strict();
const span = ids.extend({
  workspaceId: z.string(),
  traceId: z.string().regex(/^[a-f0-9]{32}$/),
  spanId: z.string().regex(/^[a-f0-9]{16}$/),
  parentSpanId: z
    .string()
    .regex(/^[a-f0-9]{16}$/)
    .nullable(),
  parentState: z.enum(["root", "present", "unavailable", "ambiguous", "cycle"]),
  displayParentEventId: z.string().max(240).nullable(),
  leaseId: z.string().regex(/^[a-zA-Z0-9_-]{1,192}$/),
  eventId: z.string().max(240),
  eventHash: sha,
  payloadSha256: sha,
  kind: projectionFilters.shape.kind.unwrap(),
  status: projectionFilters.shape.status.unwrap(),
  observedMs: z.number().int().nonnegative().safe(),
  policySha256: z.literal(TRACE_PROJECTION_POLICY_SHA256),
  trustTier: z.literal("SELF_REPORTED"),
});
const pageShape = z.object({ spans: z.array(span).max(25), nextCursor: z.string().min(1).max(4096).nullable() });

/** Match identifiers within the authorized result set. Only the source inspector can confirm its own displayed parent. */
function parentReferences(rows: z.infer<typeof span>[]) {
  type Item = (typeof rows)[number];
  const byEvent = new Map(rows.map((row) => [row.workspaceId + "/" + row.eventId, row]));
  const identifiers = new Map<string, { count: number; examples: Item[] }>();
  for (const row of rows) {
    const key = row.traceId + "/" + row.spanId;
    const group = identifiers.get(key) ?? { count: 0, examples: [] };
    group.count++;
    if (group.examples.length < 8) group.examples.push(row);
    identifiers.set(key, group);
  }
  const ref = (r: Item) => ({ workspaceId: r.workspaceId, leaseId: r.leaseId, eventId: r.eventId });
  return rows.map((row) => {
    const source = ref(row);
    if (!row.parentSpanId || row.parentState === "ambiguous" || row.parentState === "cycle")
      return { source, state: row.parentState };
    if (row.parentState === "present") {
      const parent = byEvent.get(row.workspaceId + "/" + row.displayParentEventId);
      return parent &&
        parent.leaseId === row.leaseId &&
        parent.traceId === row.traceId &&
        parent.spanId === row.parentSpanId
        ? { source, state: "same-lease", parent: ref(parent) }
        : { source, state: "outside-selection" };
    }
    const group = identifiers.get(row.traceId + "/" + row.parentSpanId);
    if (!group) return { source, state: "unavailable" };
    const candidates = group.examples.filter(
      (p) => p.workspaceId !== row.workspaceId || p.leaseId !== row.leaseId
    );
    if (group.count === 1 && candidates.length === 1)
      return { source, state: "cross-scope-identifier-match", candidate: ref(candidates[0]!) };
    return { source, state: "ambiguous", identifierMatches: group.count };
  });
}

/** The user supplies independent private connection profiles. A search never redirects or reuses credentials across destinations. */
export async function searchWorkspaceTraces(files: string[], raw: unknown, workspace = process.cwd()) {
  const q = request.parse(raw);
  if (files.length < 1 || files.length > 8 || q.fromMs >= q.untilMs || q.untilMs > Date.now())
    throw new Error("Select one to eight connections and a completed time interval.");
  const sources = files.map((file) =>
    connection.parse(JSON.parse(readPrivateTokenFile(file, "Studio connection profile")))
  );
  if (new Set(sources.map((s) => s.workspaceId)).size !== sources.length)
    throw new Error("Each workspace ID must be unique.");
  const readers = sources.map((s) =>
    createProjectTraceReader({
      baseUrl: s.baseUrl,
      sessionCookie: "amc_session=" + s.sessionToken,
      expectedWorkspaceId: s.workspaceId,
      beforeRequest: (address) => {
        checkScopedEgress(workspace, "network-tool", address, {
          purpose: "trace-search",
          dataClasses: null,
          agentId: s.agentId,
        });
      },
      timeoutMs: 10000,
      maxResponseBytes: 1024 * 1024,
    })
  );
  const filters = (i: number) => ({
    agentId: sources[i]!.agentId,
    projectId: sources[i]!.projectId,
    fromMs: q.fromMs,
    untilMs: q.untilMs,
    traceId: q.traceId,
    status: q.status,
    kind: q.kind,
  });
  const results = await Promise.all(
    sources.map(async (s, i) => {
      const client = readers[i]!,
        filter = filters(i);
      const rows: z.infer<typeof span>[] = [],
        seenEvents = new Set<string>(),
        seenCursors = new Set<string>();
      let cursor: string | undefined;
      for (let pages = 1; pages <= q.maxPages; pages++) {
        const page = pageShape.parse(await client.list({ ...filter, limit: 25, cursor }));
        for (const item of page.spans) {
          const scope = projectPrefix(s.workspaceId, s);
          const identity = sha256Hex(canonicalize([item.leaseId, item.traceId, item.spanId]));
          const expectedId = scope + identity + "_" + item.payloadSha256;
          if (
            item.workspaceId !== s.workspaceId ||
            item.agentId !== s.agentId ||
            item.projectId !== s.projectId ||
            item.eventId !== expectedId ||
            item.observedMs < q.fromMs ||
            item.observedMs >= q.untilMs ||
            (q.kind && item.kind !== q.kind) ||
            (q.traceId && item.traceId !== q.traceId) ||
            (q.status && item.status !== q.status) ||
            seenEvents.has(item.eventId)
          )
            throw new Error("Trace page differs from its requested scope or repeats a receipt.");
          seenEvents.add(item.eventId);
          rows.push(item);
        }
        if (!page.nextCursor)
          return {
            workspaceId: s.workspaceId,
            agentId: s.agentId,
            projectId: s.projectId,
            state: "complete",
            pages,
            rows,
          };
        if (seenCursors.has(page.nextCursor)) throw new Error("Trace reader repeated a cursor.");
        seenCursors.add(page.nextCursor);
        cursor = page.nextCursor;
      }
      return {
        workspaceId: s.workspaceId,
        agentId: s.agentId,
        projectId: s.projectId,
        state: "budget_exhausted",
        pages: q.maxPages,
        rows: [],
      };
    })
  );
  // A slow source must not allow an earlier source's revoked grant to escape this fan-out.
  await Promise.all(readers.map((reader, i) => reader.list({ ...filters(i), limit: 1 })));
  const complete = results.every((result) => result.state === "complete");
  const rows = complete
    ? results
        .flatMap((result) => result.rows)
        .sort(
          (a, b) =>
            a.observedMs - b.observedMs ||
            a.workspaceId.localeCompare(b.workspaceId) ||
            a.eventId.localeCompare(b.eventId)
        )
    : [];
  const report = {
    schema: "amc.workspace-trace-search/v1",
    state: complete ? "complete" : "budget_exhausted",
    query: q,
    sources: results.map(({ rows, ...source }) => ({
      ...source,
      count: source.state === "complete" ? rows.length : null,
    })),
    rows: rows.map(({ parentSpanId, parentState, displayParentEventId, ...record }) => record),
    ...(q.parents ? { parentReferences: parentReferences(rows) } : {}),
  };
  return { ...report, reportSha256: sha256Hex(canonicalize(report)) };
}

export function traceTimeRange(options: { from: string; until: string }): { fromMs: number; untilMs: number } {
  const fromMs = Number(options.from), untilMs = Number(options.until);
  if (!options.from.trim() || !options.until.trim() || !Number.isSafeInteger(fromMs) || !Number.isSafeInteger(untilMs)) {
    throw new Error("Give --from and --until as whole numbers of milliseconds.");
  }
  return { fromMs, untilMs };
}

export function registerWorkspaceTraceSearch(trace: Command) {
  registerProjectTraceSharedReference(trace);
  trace
    .command("search-workspaces <profiles...>")
    .description("Search scoped Studio servers using independently pinned connections")
    .requiredOption("--from <ms>")
    .requiredOption("--until <ms>")
    .option("--max-pages <count>", "page budget per workspace", "4")
    .option("--parents", "include scoped parent references and cross-scope identifier candidates")
    .option("--trace <id>")
    .option("--kind <kind>")
    .option("--status <status>")
    .action(
      async (
        files: string[],
        o: {
          from: string;
          until: string;
          maxPages: string;
          trace?: string;
          kind?: string;
          status?: string;
          parents?: boolean;
        }
      ) => {
        console.log(
          JSON.stringify(
            await searchWorkspaceTraces(files, {
              ...traceTimeRange(o),
              maxPages: Number(o.maxPages),
              traceId: o.trace,
              kind: o.kind,
              status: o.status,
              parents: o.parents,
            }),
            null,
            2
          )
        );
      }
    );
}
