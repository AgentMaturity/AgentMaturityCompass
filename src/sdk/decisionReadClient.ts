import {
  decisionPacketByteLimit,
  decisionReadSchemas,
  type DecisionRead,
} from "./decisionReadSchemas.js";
import type { ProjectTraceReaderOptions } from "./projectTraceReader.js";

/** Read verified decision metadata with a tracked Studio session. Packet replay never creates a release. */
export function createDecisionReader(opts: ProjectTraceReaderOptions) {
  const root = new URL(opts.baseUrl);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(root.hostname);
  if (
    root.username ||
    root.password ||
    root.search ||
    root.hash ||
    !(root.protocol === "https:" || (local && root.protocol === "http:"))
  )
    throw Error("Use an HTTPS Studio URL or loopback HTTP.");
  const timeout = opts.timeoutMs ?? 15_000;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120_000)
    throw Error("Invalid decision reader timeout.");
  const base = root.toString().replace(/\/+$/, "") + "/api/v1/";
  async function json(
    path: string,
    headers: Record<string, string> = {},
    body?: string
  ) {
    const response = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      body,
      headers: {
        accept: "application/json",
        ...(opts.sessionCookie ? { cookie: opts.sessionCookie } : {}),
        ...headers,
      },
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok)
      throw Error(
        "Decision read refused or unavailable (HTTP " + response.status + ")."
      );
    if (!response.body) throw Error("Studio returned an empty response.");
    let received = 0;
    const bounded = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          received += chunk.byteLength;
          if (received > 256 * 1024)
            throw Error("Studio response exceeds 256 KiB.");
          controller.enqueue(chunk);
        },
      })
    );
    return new Response(bounded).json() as Promise<unknown>;
  }
  return {
    async datasetRevision(
      dataset: string,
      revision?: string
    ): Promise<DecisionRead<"DatasetRevision">> {
      const query = new URLSearchParams({ dataset });
      if (revision !== undefined) query.set("revision", revision);
      const selected = decisionReadSchemas.DatasetRevision.parse(
        await json("decision-reads/dataset-revision?" + query)
      );
      if (
        selected.dataset !== dataset ||
        (revision !== undefined && revision !== selected.revision)
      )
        throw Error("Studio returned a different dataset revision.");
      return selected;
    },
    async annotations(
      after?: string
    ): Promise<DecisionRead<"AnnotationInbox">> {
      return decisionReadSchemas.AnnotationInbox.parse(
        await json(
          "decision-reads/annotations" +
            (after === undefined ? "" : "?" + new URLSearchParams({ after }))
        )
      );
    },
    async annotation(id: string): Promise<DecisionRead<"Annotation">> {
      const assigned = decisionReadSchemas.Annotation.parse(
        await json(
          "decision-reads/annotation?" + new URLSearchParams({ case: id })
        )
      );
      if (assigned.id !== id)
        throw Error("Studio returned a different assignment.");
      return assigned;
    },
    async verifyPacket(packet: unknown): Promise<DecisionRead<"PacketResult">> {
      const serialized = JSON.stringify(packet);
      if (
        typeof serialized !== "string" ||
        new TextEncoder().encode(serialized).byteLength >
          decisionPacketByteLimit
      )
        throw Error("Provide a JSON packet within 32 MiB.");
      const options = (await json("native-tasks/options")) as {
        data?: { nativeCsrfToken?: unknown };
      };
      const csrf = options?.data?.nativeCsrfToken;
      if (typeof csrf !== "string" || !/^[a-f0-9]{64}$/.test(csrf))
        throw Error("Studio session proof unavailable.");
      const result = decisionReadSchemas.PacketResult.parse(
        await json(
          "decision-reads/packet",
          {
            origin: root.origin,
            "x-amc-native-intent": "task-workspace-v1",
            "x-amc-native-csrf": csrf,
            "content-type": "application/json",
          },
          serialized
        )
      );
      const identity = JSON.parse(serialized) as {
        sha256?: string;
        payload?: { report?: { reportJsonSha256?: string } };
      } | null;
      const decisions = {
        pass: "promote-candidate",
        fail: "keep-baseline",
        inconclusive: "abstain",
      };
      if (
        identity?.sha256 !== result.sha256 ||
        identity?.payload?.report?.reportJsonSha256 !==
          result.reportJsonSha256 ||
        decisions[result.status] !== result.decision
      )
        throw Error("Studio returned a different packet or inconsistent gate.");
      return result;
    },
  };
}
