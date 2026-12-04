import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { sessionFromRequest } from "../auth/authApi.js";
import { BrowserReviewSession } from "../casebooks/traceReviewIdentity.js";
import {
  changeTraceCase,
  createTraceCase,
  traceCaseDraftInput,
  showTraceCase,
  traceCaseInbox,
} from "../casebooks/traceCaseReview.js";
import { traceLabels } from "../casebooks/traceCaseRubrics.js";
import { readBoundedBody } from "../gateway/requestBody.js";
import {
  assertNativeBrowserAdmission,
  nativeCsrfTokenForSession,
  NativeAdmissionError,
} from "./nativeAdmission.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const submission = z.strictObject({
  id: digest,
  sequence: z.number().int().min(0).max(511),
  rubric: digest,
  action: z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("label"), label: traceLabels }),
    z.strictObject({
      action: z.literal("recuse"),
      reason: z.string().trim().min(1).max(8192),
    }),
  ]),
});
const esc = (v: unknown) =>
  String(v).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[
        c
      ]!)
  );
const shell = (title: string, body: string) =>
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
  title +
  ' · AMC</title><link rel="stylesheet" href="console/assets/projectTracePage.css"><script defer src="console/assets/traceReviewForm.js"></script></head><body><main><h1>' +
  title +
  "</h1>" +
  body +
  "</main></body></html>";
function renderInbox(data: ReturnType<typeof traceCaseInbox>) {
  const rows = data.items
    .map(
      (row) =>
        '<tr><th scope="row"><a href="?case=' +
        row.id +
        '">Review ' +
        row.id.slice(0, 12) +
        "</a></th><td>" +
        esc(new Date(row.expiresAt).toISOString()) +
        "</td></tr>"
    )
    .join("");
  return shell(
    "My review assignments",
    (rows
      ? '<table><caption>Awaiting your review</caption><thead><tr><th scope="col">Case</th><th scope="col">Expires (UTC)</th></tr></thead><tbody>' +
        rows +
        "</tbody></table>"
      : '<p role="status">No pending assignments on this page.</p>') +
      (data.unavailable
        ? "<p>Evidence unavailable for " +
          data.unavailable +
          " assignment(s).</p>"
        : "") +
      (data.next ? '<a href="?after=' + data.next + '">Next page</a>' : "")
  );
}
function renderCase(
  view: ReturnType<typeof showTraceCase>,
  csrf: string,
  readOnly: boolean
) {
  if (!("assignment" in view) || !view.assignment)
    throw new Error("Review unavailable.");
  const rubric = view.rubric;
  const control =
    rubric.type === "numeric"
      ? '<label for="answer">Score (' +
        esc(rubric.minimum) +
        " to " +
        esc(rubric.maximum) +
        ", " +
        esc(rubric.direction) +
        ')</label><input id="answer" name="answer" type="number" step="any" min="' +
        esc(rubric.minimum) +
        '" max="' +
        esc(rubric.maximum) +
        '">'
      : rubric.type === "categorical"
      ? '<label for="answer">Category</label><select id="answer" name="answer"><option value="">Choose a category</option>' +
        rubric.categories
          .map((c) => '<option value="' + esc(c) + '">' + esc(c) + "</option>")
          .join("") +
        "</select>"
      : '<label for="answer">Independent reference answer</label><textarea id="answer" name="answer" maxlength="8192" rows="4"></textarea>';
  const inputKind =
    rubric.type === "numeric"
      ? "numeric"
      : rubric.type === "categorical"
      ? "category"
      : "reference";
  const form =
    '<form id="trace-review" method="post" data-id="' +
    view.id +
    '" data-sequence="' +
    view.sequence +
    '" data-rubric="' +
    view.rubricSha256 +
    '" data-csrf="' +
    esc(csrf) +
    '" data-kind="' +
    inputKind +
    '">' +
    control +
    '<p><button type="submit" name="decision" value="answer">Submit answer</button> ' +
    '<button type="submit" name="decision" value="reject" formnovalidate>Reject case</button> ' +
    '<button type="submit" name="decision" value="abstain" formnovalidate>Abstain</button></p>' +
    '<details><summary>Recuse myself</summary><label for="recusal">Reason for recusal</label><textarea id="recusal" name="recusal" maxlength="8192" rows="2"></textarea>' +
    '<button type="submit" name="decision" value="recuse" formnovalidate>Record recusal</button></details></form>';
  return shell(
    "Review assigned case",
    '<nav><a href="trace-reviews">Back to my assignments</a></nav><h2>Review question</h2><p>' +
      esc(view.prompt) +
      "</p><h2>Rubric</h2><p>" +
      esc(rubric.instruction) +
      "</p><p>Source " +
      esc(view.sourceTrust) +
      " · " +
      esc(view.source.kind) +
      " · " +
      esc(view.source.status) +
      "</p>" +
      (view.assignment.label
        ? "<p>Submitted.</p>"
        : readOnly
        ? "<p>This workspace is read-only.</p>"
        : form) +
      '<p id="review-status" role="status" tabindex="-1"></p>'
  );
}
export async function handleTraceReviewRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  workspace: string,
  admission: { origins(): readonly string[]; readOnly(): boolean }
): Promise<boolean> {
  const draftRoute = url.pathname === "/trace-reviews/drafts";
  if (url.pathname !== "/trace-reviews" && !draftRoute) return false;
  const post = req.method === "POST";
  const reply = (code: number, value: string) => {
    res.statusCode = code;
    res.end(post ? JSON.stringify({ message: value }) : value);
    return true;
  };
  const fail = (code: number, text: string) =>
    reply(
      code,
      post
        ? text
        : shell(
            "Review unavailable",
            '<p role="alert">' +
              esc(text) +
              '</p><a href="trace-reviews">My assignments</a>'
          )
    );
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader(
    "Content-Type",
    post ? "application/json" : "text/html; charset=utf-8"
  );
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
  );
  try {
    function current() {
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
          "REVIEW_LOGIN",
          "A tracked local human session is required."
        );
      const actor = {
        isAdmin: false,
        userId: payload.userId,
        nativeCsrfToken: nativeCsrfTokenForSession(payload),
      };
      assertNativeBrowserAdmission({
        req,
        actor,
        allowedOrigins: admission.origins(),
      });
      if (post && admission.readOnly())
        throw new NativeAdmissionError(
          403,
          "READ_ONLY",
          "This workspace is read-only."
        );
      return actor;
    }
    const actor = current();
    const recheck = () => {
      if (current().userId !== actor.userId)
        throw new NativeAdmissionError(
          403,
          "REVIEW_LOGIN",
          "Review session changed."
        );
    };
    const credential = new BrowserReviewSession(req, recheck);
    if (draftRoute && !post) {
      res.setHeader("Allow", "POST");
      return fail(405, "Use POST to create a draft.");
    }
    if (post) {
      if (url.search)
        return fail(400, "Submit the case and rubric in the request body.");
      if (
        req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !==
        "application/json"
      )
        return fail(415, "JSON is required.");
      // A draft can carry 64 Unicode categories, a rubric instruction and the redacted question.
      const bytes = await readBoundedBody(req, draftRoute ? 192 * 1024 : 49152);
      if (bytes === null) {
        res.setHeader("Connection", "close");
        res.once("finish", () => req.destroy());
        return fail(413, "Review submission exceeds its limit.");
      }
      let raw: unknown;
      try {
        raw = JSON.parse(bytes.toString("utf8"));
      } catch {
        return fail(400, "Invalid JSON.");
      }
      if (draftRoute) {
        const draft = await createTraceCase(
          workspace,
          credential,
          traceCaseDraftInput.parse(raw)
        );
        res.statusCode = draft.created ? 201 : 200;
        res.end(JSON.stringify(draft));
        return true;
      }
      const data = submission.parse(raw);
      await changeTraceCase(
        workspace,
        credential,
        data.id,
        data.sequence,
        data.rubric,
        data.action
      );
      return reply(
        200,
        data.action.action === "recuse"
          ? "Recusal recorded."
          : "Review submitted."
      );
    }
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET, POST");
      return fail(405, "Use GET or POST.");
    }
    const query = [...url.searchParams];
    if (
      query.length > 1 ||
      (query.length &&
        (!["case", "after"].includes(query[0]![0]) ||
          !digest.safeParse(query[0]![1]).success))
    )
      return fail(400, "Invalid assignment link.");
    const id = url.searchParams.get("case");
    const html = id
      ? renderCase(
          showTraceCase(workspace, credential, id),
          actor.nativeCsrfToken,
          admission.readOnly()
        )
      : renderInbox(
          traceCaseInbox(
            workspace,
            credential,
            url.searchParams.get("after") ?? undefined,
            25
          )
        );
    recheck();
    return reply(200, html);
  } catch (error) {
    if (error instanceof NativeAdmissionError) return fail(403, error.message);
    if (error instanceof z.ZodError)
      return fail(422, "Invalid case, revision or review fields.");
    const m = error instanceof Error ? error.message : "";
    if (draftRoute) {
      if (/operator session|authority changed|trace grant is required/.test(m))
        return fail(
          403,
          "Current project access and an operator session are required."
        );
      if (/revision changed|already exists with different inputs/.test(m))
        return fail(
          409,
          "The dataset or draft changed. Check the revision and assignments."
        );
      if (/distinct active human reviewer/.test(m))
        return fail(
          422,
          "Assign two distinct active reviewers other than yourself."
        );
      if (m === "Use a single filename for the dataset name.")
        return fail(422, "Enter a single dataset name.");
      if (
        /dataset.*not found|Verified trace projection unavailable in the selected scope/.test(
          m
        )
      )
        return fail(404, "The selected source or dataset is unavailable.");
    }
    if (
      /Review unavailable|Review assignment inactive|A tracked local human session/.test(
        m
      )
    )
      return fail(404, "This review assignment is unavailable.");
    if (/revision or rubric changed|already adjudicated/.test(m))
      return fail(409, "This case changed. Reopen it from your assignments.");
    if (/outside the pinned rubric/.test(m))
      return fail(422, "The answer is outside the assigned rubric.");
    return fail(503, "The signed assignment could not be verified.");
  }
}
