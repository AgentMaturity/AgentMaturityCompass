/**
 * Drives handleTraceReviewRoute on a loopback server (port 0). Session lookup, native admission and the signed case
 * store are replaced, so each route, refusal and error mapping of the handler is checked directly.
 */
import { createServer, request, type Server } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  user: "reviewer-1" as string,
  sessionFromRequest: vi.fn(() => ({ ok: true })),
  assertNativeBrowserAdmission: vi.fn(),
  showTraceCase: vi.fn((): unknown => ({})),
  traceCaseInbox: vi.fn((): unknown => ({ items: [], next: null, unavailable: 0 })),
  createTraceCase: vi.fn(async (): Promise<unknown> => ({ created: true, id: "c" })),
  changeTraceCase: vi.fn(async (): Promise<unknown> => ({})),
}));
vi.mock("../../src/auth/authApi.js", () => ({ sessionFromRequest: deps.sessionFromRequest }));
vi.mock("../../src/studio/nativeAdmission.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/studio/nativeAdmission.js")>();
  return {
    NativeAdmissionError: actual.NativeAdmissionError,
    requireTrackedLocalHuman: vi.fn(() => ({ userId: deps.user })),
    nativeCsrfTokenForSession: vi.fn(() => "csrf<1>"),
    assertNativeBrowserAdmission: deps.assertNativeBrowserAdmission,
  };
});
vi.mock("../../src/casebooks/traceCaseReview.js", async (importOriginal) => ({
  traceCaseDraftInput: (await importOriginal<typeof import("../../src/casebooks/traceCaseReview.js")>()).traceCaseDraftInput,
  showTraceCase: deps.showTraceCase, traceCaseInbox: deps.traceCaseInbox,
  createTraceCase: deps.createTraceCase, changeTraceCase: deps.changeTraceCase,
}));
import { NativeAdmissionError } from "../../src/studio/nativeAdmission.js";
import { handleTraceReviewRoute } from "../../src/studio/traceReviewRoutes.js";

const ID = "a".repeat(64), RUBRIC = "b".repeat(64);
let server: Server;
let base = "";
let readOnly = false;
beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    handleTraceReviewRoute(req, res, url, "/ws", { origins: () => ["http://127.0.0.1"], readOnly: () => readOnly })
      .then((handled) => { if (!handled) { res.statusCode = 299; res.end("not handled"); } })
      .catch((error: Error) => { res.statusCode = 599; res.end(error.message); });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
});
afterAll(async () => { server.close(); await once(server, "close"); });
beforeEach(() => {
  vi.clearAllMocks();
  readOnly = false;
  deps.user = "reviewer-1";
});

const get = async (path: string) => {
  const res = await fetch(base + path);
  return { status: res.status, html: await res.text(), headers: res.headers };
};
const post = async (path: string, body: unknown, type = "application/json") => {
  const res = await fetch(base + path, { method: "POST", headers: { "content-type": type }, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { status: res.status, body: await res.json() as { message?: string; created?: boolean } };
};
const view = (rubric: Record<string, unknown>, label: unknown = null) => ({
  id: ID, sequence: 3, rubricSha256: RUBRIC, prompt: "Is <this> right?", rubric: { instruction: "Judge & score", ...rubric },
  source: { kind: "LLM", status: "ok" }, sourceTrust: "self-reported", assignment: { reviewer: "reviewer-1", label },
});
const answer = { id: ID, sequence: 3, rubric: RUBRIC, action: { action: "label", label: { kind: "numeric", value: 2 } } };

it("leaves other paths unhandled", async () => {
  expect((await get("/trace-other")).status).toBe(299);
  expect(deps.sessionFromRequest).not.toHaveBeenCalled();
});

describe("GET inbox", () => {
  it("lists pending assignments with expiry, unavailable count and next page under no-store headers", async () => {
    deps.traceCaseInbox.mockReturnValueOnce({ items: [{ id: ID, expiresAt: Date.UTC(2026, 0, 2) }], next: RUBRIC, unavailable: 2 });
    const page = await get("/trace-reviews?after=" + ID);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("private, no-store");
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(page.html).toContain('<a href="?case=' + ID + '">Review ' + ID.slice(0, 12) + "</a>");
    expect(page.html).toContain("2026-01-02T00:00:00.000Z");
    expect(page.html).toContain("Evidence unavailable for 2 assignment(s).");
    expect(page.html).toContain('<a href="?after=' + RUBRIC + '">Next page</a>');
    expect(deps.traceCaseInbox).toHaveBeenCalledWith("/ws", expect.anything(), ID, 25);
    expect(deps.assertNativeBrowserAdmission).toHaveBeenCalledWith(expect.objectContaining({ allowedOrigins: ["http://127.0.0.1"],
      actor: { isAdmin: false, userId: "reviewer-1", nativeCsrfToken: "csrf<1>" } }));
  });

  it("states an empty page and refuses malformed or extra query parameters", async () => {
    const empty = await get("/trace-reviews");
    expect(empty.html).toContain('<p role="status">No pending assignments on this page.</p>');
    expect(empty.html).not.toContain("Next page");
    for (const query of ["?case=xyz", "?other=" + ID, "?case=" + ID + "&after=" + ID]) {
      const refused = await get("/trace-reviews" + query);
      expect(refused.status).toBe(400);
      expect(refused.html).toContain('<p role="alert">Invalid assignment link.</p>');
    }
  });
});

describe("GET case", () => {
  it("renders a numeric form with the escaped prompt and CSRF token", async () => {
    deps.showTraceCase.mockReturnValueOnce(view({ type: "numeric", minimum: 0, maximum: 5, direction: "higher<better" }));
    const page = await get("/trace-reviews?case=" + ID);
    expect(page.status).toBe(200);
    expect(page.html).toContain("Is &lt;this&gt; right?");
    expect(page.html).toContain("Judge &amp; score");
    expect(page.html).toContain("Score (0 to 5, higher&lt;better)");
    expect(page.html).toContain('data-id="' + ID + '" data-sequence="3" data-rubric="' + RUBRIC + '" data-csrf="csrf&lt;1&gt;" data-kind="numeric"');
    expect(page.html).toContain("Source self-reported · LLM · ok");
    expect(deps.showTraceCase).toHaveBeenCalledWith("/ws", expect.anything(), ID);
  });

  it("renders categorical and reference controls, a submitted case and a read-only workspace", async () => {
    deps.showTraceCase.mockReturnValueOnce(view({ type: "categorical", categories: ["good", "b<a>d"] }));
    const categorical = await get("/trace-reviews?case=" + ID);
    expect(categorical.html).toContain('<option value="b&lt;a&gt;d">b&lt;a&gt;d</option>');
    expect(categorical.html).toContain('data-kind="category"');
    deps.showTraceCase.mockReturnValueOnce(view({ type: "reference" }));
    expect((await get("/trace-reviews?case=" + ID)).html).toContain('data-kind="reference"');
    deps.showTraceCase.mockReturnValueOnce(view({ type: "reference" }, { kind: "abstain" }));
    const submitted = await get("/trace-reviews?case=" + ID);
    expect(submitted.html).toContain("<p>Submitted.</p>");
    expect(submitted.html).not.toContain("<form");
    readOnly = true;
    deps.showTraceCase.mockReturnValueOnce(view({ type: "reference" }));
    const locked = await get("/trace-reviews?case=" + ID);
    expect(locked.html).toContain("<p>This workspace is read-only.</p>");
    expect(locked.html).not.toContain("<form");
  });

  it("answers 404 for a case without an assignment to this reviewer", async () => {
    deps.showTraceCase.mockReturnValueOnce({ id: ID, slots: [] });
    const page = await get("/trace-reviews?case=" + ID);
    expect(page.status).toBe(404);
    expect(page.html).toContain("This review assignment is unavailable.");
  });

  it("refuses when the session user changes between admission and render", async () => {
    deps.showTraceCase.mockImplementationOnce(() => { deps.user = "someone-else"; return view({ type: "reference" }); });
    const page = await get("/trace-reviews?case=" + ID);
    expect(page.status).toBe(403);
    expect(page.html).toContain("Review session changed.");
  });
});

describe("method and admission refusals", () => {
  it("refuses other methods and a GET of the draft route", async () => {
    const put = await fetch(base + "/trace-reviews", { method: "PUT" });
    expect(put.status).toBe(405);
    expect(put.headers.get("allow")).toBe("GET, POST");
    const draft = await get("/trace-reviews/drafts");
    expect(draft.status).toBe(405);
    expect(draft.headers.get("allow")).toBe("POST");
    expect(draft.html).toContain("Use POST to create a draft.");
  });

  it("maps an admission failure and a read-only POST to 403", async () => {
    deps.assertNativeBrowserAdmission.mockImplementationOnce(() => { throw new NativeAdmissionError(403, "ORIGIN", "Origin refused."); });
    expect(await post("/trace-reviews", answer)).toEqual({ status: 403, body: { message: "Origin refused." } });
    readOnly = true;
    expect(await post("/trace-reviews", answer)).toEqual({ status: 403, body: { message: "This workspace is read-only." } });
    expect(deps.changeTraceCase).not.toHaveBeenCalled();
  });
});

describe("POST review", () => {
  it("submits a label or a recusal", async () => {
    expect(await post("/trace-reviews", answer)).toEqual({ status: 200, body: { message: "Review submitted." } });
    expect(deps.changeTraceCase).toHaveBeenCalledWith("/ws", expect.anything(), ID, 3, RUBRIC, { action: "label", label: { kind: "numeric", value: 2 } });
    const recuse = { ...answer, action: { action: "recuse", reason: "  conflict  " } };
    expect(await post("/trace-reviews", recuse)).toEqual({ status: 200, body: { message: "Recusal recorded." } });
    expect(deps.changeTraceCase).toHaveBeenLastCalledWith("/ws", expect.anything(), ID, 3, RUBRIC, { action: "recuse", reason: "conflict" });
  });

  it("refuses a query string, a non-JSON type, malformed JSON, invalid fields and an oversized body", async () => {
    expect(await post("/trace-reviews?case=" + ID, answer)).toEqual({ status: 400, body: { message: "Submit the case and rubric in the request body." } });
    expect(await post("/trace-reviews", "{}", "text/plain")).toEqual({ status: 415, body: { message: "JSON is required." } });
    expect(await post("/trace-reviews", "{bad")).toEqual({ status: 400, body: { message: "Invalid JSON." } });
    expect(await post("/trace-reviews", { ...answer, sequence: 512 })).toEqual({ status: 422, body: { message: "Invalid case, revision or review fields." } });
    const status = await new Promise<number>((done, fail) => {
      const req = request(base + "/trace-reviews", { method: "POST", headers: { "content-type": "application/json" } }, (res) => {
        res.resume();
        done(res.statusCode ?? 0);
      });
      req.on("error", fail);
      req.end(Buffer.alloc(49153, 0x20));
    });
    expect(status).toBe(413);
    expect(deps.changeTraceCase).not.toHaveBeenCalled();
  });

  it("maps store errors to 404, 409, 422 and 503", async () => {
    const cases: Array<[string, number, string]> = [
      ["Review assignment inactive.", 404, "This review assignment is unavailable."],
      ["The revision or rubric changed.", 409, "This case changed. Reopen it from your assignments."],
      ["Case already adjudicated.", 409, "This case changed. Reopen it from your assignments."],
      ["Value outside the pinned rubric.", 422, "The answer is outside the assigned rubric."],
      ["disk failure", 503, "The signed assignment could not be verified."],
    ];
    for (const [error, status, message] of cases) {
      deps.changeTraceCase.mockRejectedValueOnce(new Error(error));
      expect(await post("/trace-reviews", answer)).toEqual({ status, body: { message } });
    }
    deps.changeTraceCase.mockRejectedValueOnce("not an error");
    expect((await post("/trace-reviews", answer)).status).toBe(503);
  });
});

describe("POST draft", () => {
  const draft = { source: { agentId: "a", projectId: "p", leaseId: "l", eventId: "e" }, dataset: "reviewed", expectedHead: ID,
    prompt: "Check this.", reviewers: ["r1", "r2"] };

  it("creates a draft with 201 and returns an existing one with 200", async () => {
    const created = await post("/trace-reviews/drafts", draft);
    expect(created).toEqual({ status: 201, body: { created: true, id: "c" } });
    expect(deps.createTraceCase).toHaveBeenCalledWith("/ws", expect.anything(), draft);
    deps.createTraceCase.mockResolvedValueOnce({ created: false, id: "c" });
    expect((await post("/trace-reviews/drafts", draft)).status).toBe(200);
    expect((await post("/trace-reviews/drafts", { ...draft, reviewers: ["r1"] })).status).toBe(422);
  });

  it("maps draft store errors to 403, 409, 422 and 404, and other errors as for reviews", async () => {
    const cases: Array<[string, number, string]> = [
      ["An operator session is required.", 403, "Current project access and an operator session are required."],
      ["Project authority changed.", 403, "Current project access and an operator session are required."],
      ["A trace grant is required.", 403, "Current project access and an operator session are required."],
      ["Dataset revision changed.", 409, "The dataset or draft changed. Check the revision and assignments."],
      ["Case already exists with different inputs.", 409, "The dataset or draft changed. Check the revision and assignments."],
      ["Choose two distinct active human reviewers.", 422, "Assign two distinct active reviewers other than yourself."],
      ["Use a single filename for the dataset name.", 422, "Enter a single dataset name."],
      ["The dataset reviewed was not found.", 404, "The selected source or dataset is unavailable."],
      ["Verified trace projection unavailable in the selected scope.", 404, "The selected source or dataset is unavailable."],
      ["Review unavailable.", 404, "This review assignment is unavailable."],
      ["boom", 503, "The signed assignment could not be verified."],
    ];
    for (const [error, status, message] of cases) {
      deps.createTraceCase.mockRejectedValueOnce(new Error(error));
      expect(await post("/trace-reviews/drafts", draft), error).toEqual({ status, body: { message } });
    }
  });
});
