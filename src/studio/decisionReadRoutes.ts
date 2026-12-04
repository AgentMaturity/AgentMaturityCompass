import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { sessionFromRequest } from "../auth/authApi.js";
import { showTraceCase, traceCaseInbox } from "../casebooks/traceCaseReview.js";
import { BrowserReviewSession } from "../casebooks/traceReviewIdentity.js";
import { readDatasetRevision } from "../eval/datasetRevisions.js";
import { verifyDecisionPacket } from "../experiments/verifyDecisionPacket.js";
import { readBoundedBody } from "../gateway/requestBody.js";
import { getSigningPublicKeyPem } from "../keys/signingKeys.js";
import {
  decisionDigest,
  decisionPacketByteLimit,
  decisionReadSchemas,
} from "../sdk/decisionReadSchemas.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";
import {
  assertNativeBrowserAdmission,
  nativeCsrfTokenForSession,
  NativeAdmissionError,
} from "./nativeAdmission.js";

import {
  comparisonUploadLimit,
  reviewUploadedComparison,
} from "./decisionComparisonUpload.js";

const base = "/api/v1/decision-reads/";
const routes = new Set([
  "dataset-revision",
  "annotations",
  "annotation",
  "packet",
  "comparison",
]);
const pageQuery = z.strictObject({ after: decisionDigest.optional() });
const idQuery = z.strictObject({ case: decisionDigest });
const datasetQuery = z.strictObject({
  dataset: z
    .string()
    .min(1)
    .max(240)
    .refine(
      (s) =>
        s.trim().length > 0 &&
        s !== "." &&
        s !== ".." &&
        !/[\\/:\x00-\x1f]/u.test(s)
    ),
  revision: decisionDigest.optional(),
});
const counts = z.object({
  pairedCases: z.number().int().nonnegative().optional(),
  excludedCases: z.number().int().nonnegative().optional(),
  candidateUnavailable: z.number().int().nonnegative().optional(),
});
const projectedReport = z.object({
  counts: counts.optional(),
  upliftSuccessRate: z.number().finite().nullish(),
  upliftValuePoints: z.number().finite().nullish(),
  valueUnit: z.string().optional(),
  confidenceInterval95: z
    .array(z.number().finite())
    .length(2)
    .nullable()
    .optional(),
});

/** Reads local decision evidence using the tracked human's current workspace authority. */
export async function handleDecisionReadRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  workspace: string,
  origins: () => readonly string[]
) {
  if (!url.pathname.startsWith(base)) return false;
  const route = url.pathname.slice(base.length);
  if (!routes.has(route)) return false;
  const send = (code: number, body: unknown) => {
    res.statusCode = code;
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", "application/json");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(JSON.stringify(body));
    return true;
  };
  const fail = (code: number, error: string) => send(code, { error });
  const upload = route === "packet" || route === "comparison";
  const ownerOnly = route === "dataset-revision" || upload;
  try {
    function admit() {
      const { ok, payload, authSource } = sessionFromRequest({
        workspace,
        req,
      });
      if (
        !ok ||
        !payload ||
        authSource !== "LOCAL_USER" ||
        payload.userId === "local-demo" ||
        payload.roles.includes("AGENT")
      )
        throw new NativeAdmissionError(
          403,
          "SESSION_REQUIRED",
          "A tracked local human session is required."
        );
      assertNativeBrowserAdmission({
        req,
        allowedOrigins: origins(),
        actor: {
          isAdmin: false,
          userId: payload.userId,
          nativeCsrfToken: nativeCsrfTokenForSession(payload),
        },
      });
      if (ownerOnly && !payload.roles.includes("OWNER"))
        throw new NativeAdmissionError(
          403,
          "OWNER_REQUIRED",
          "A workspace owner is required."
        );
      return payload.userId;
    }
    const user = admit();
    function recheck() {
      if (admit() !== user)
        throw new NativeAdmissionError(
          403,
          "SESSION_CHANGED",
          "The session changed."
        );
    }
    const method = upload ? "POST" : "GET";
    if (req.method !== method) {
      res.setHeader("Allow", method);
      return fail(405, "Unsupported method.");
    }
    const fields = Object.fromEntries(url.searchParams);
    if (url.searchParams.size !== Object.keys(fields).length)
      return fail(400, "Duplicate query parameter.");
    let body;
    if (route === "dataset-revision") {
      const q = datasetQuery.safeParse(fields);
      if (!q.success) return fail(400, "Invalid dataset selector.");
      const d = readDatasetRevision(
        workspace,
        q.data.dataset,
        q.data.revision,
        { maxFiles: 32, maxBytes: 4 * 1024 * 1024 }
      );
      body = decisionReadSchemas.DatasetRevision.parse({
        schema: "amc.dataset-revision-read/v1",
        dataset: d.dataset.name,
        revision: d.revision,
        parent: d.parent,
        contentDigest: d.contentDigest,
        examplesDigest: d.examplesDigest,
        sourceDigest: d.sourceDigest ?? null,
        exampleCount: d.dataset.cases.length,
      });
    } else if (upload) {
      if (url.search)
        return fail(400, "No packet query parameters are accepted.");
      if (
        req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !==
        "application/json"
      )
        return fail(415, "Send a JSON packet.");
      const bytes = await readBoundedBody(
        req,
        route === "comparison" ? comparisonUploadLimit : decisionPacketByteLimit
      );
      if (bytes === null) {
        res.setHeader("Connection", "close");
        res.once("finish", () => req.destroy());
        return fail(
          413,
          route === "comparison"
            ? "Comparison exceeds 8 MiB."
            : "Packet exceeds 32 MiB."
        );
      }
      recheck();
      const key = getSigningPublicKeyPem(workspace, "artifact-seal");
      if (route === "comparison") {
        try {
          body = reviewUploadedComparison(bytes, key);
        } catch {
          return fail(
            422,
            "Comparison refused. Check filenames, manifest, packet signatures and shared experiment scope."
          );
        }
        recheck();
        return send(200, body);
      }
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        const packet = JSON.parse(text);
        assertNoDuplicateJsonKeys(text);
        const verified = verifyDecisionPacket(packet, key);
        const report = projectedReport.parse(packet.payload.report);
        body = decisionReadSchemas.PacketResult.parse({
          schema: "amc.decision-read/v1",
          scope: verified.scope,
          sha256: verified.sha256,
          reportJsonSha256: verified.reportJsonSha256,
          status: verified.status,
          decision: verified.decision,
          comparison: {
            pairedCases: report.counts?.pairedCases ?? null,
            excludedCases: report.counts?.excludedCases ?? null,
            candidateUnavailable: report.counts?.candidateUnavailable ?? null,
            upliftSuccessRate: report.upliftSuccessRate ?? null,
            upliftValuePoints: report.upliftValuePoints ?? null,
            valueUnit: report.valueUnit === "points" ? "points" : null,
            lower95: report.confidenceInterval95?.[0] ?? null,
            upper95: report.confidenceInterval95?.[1] ?? null,
          },
        });
      } catch {
        return fail(
          422,
          "Invalid packet or decision signatures for this workspace and active key."
        );
      }
    } else {
      const credential = new BrowserReviewSession(req, recheck);
      if (route === "annotations") {
        const q = pageQuery.safeParse(fields);
        if (!q.success) return fail(400, "Invalid assignment cursor.");
        const page = traceCaseInbox(workspace, credential, q.data.after, 25);
        body = decisionReadSchemas.AnnotationInbox.parse({
          schema: "amc.annotation-inbox/v1",
          ...page,
        });
      } else {
        const q = idQuery.safeParse(fields);
        if (!q.success) return fail(400, "Invalid assignment selector.");
        const item = showTraceCase(workspace, credential, q.data.case);
        if (!("assignment" in item) || !item.assignment)
          return fail(404, "Assignment unavailable.");
        body = decisionReadSchemas.Annotation.parse({
          schema: "amc.assigned-annotation/v1",
          id: item.id,
          sequence: item.sequence,
          expiresAt: item.assignment.expiresAt,
          rubricSha256: item.rubricSha256,
          status: item.assignment.label ? "submitted" : "pending",
        });
      }
    }
    recheck();
    return send(200, body);
  } catch (error) {
    if (error instanceof NativeAdmissionError)
      return fail(403, "Current human access to this resource is required.");
    if (
      error instanceof Error &&
      /not found\.|was not published in this dataset|Review unavailable|Review assignment inactive/.test(
        error.message
      )
    )
      return fail(404, "Selected resource unavailable.");
    return fail(503, "The selected evidence could not be verified.");
  }
}
