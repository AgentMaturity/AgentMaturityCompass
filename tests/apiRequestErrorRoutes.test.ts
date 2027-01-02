import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { handleProductRoute } from "../src/api/productRouter.js";
import { setApiLogSink, type ApiErrorLogLine } from "../src/api/requestContext.js";
import { handleVaultRoute } from "../src/api/vaultRouter.js";
import { handleEnforceRoute } from "../src/api/enforceRouter.js";
import { handleShieldRoute } from "../src/api/shieldRouter.js";
import { STORE_ID_REFUSED } from "../src/utils/pathSafety.js";

type Handler = (pathname: string, method: string, req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const lines: ApiErrorLogLine[] = [];
beforeEach(() => {
  lines.length = 0;
  setApiLogSink((line) => { lines.push(line); });
});
afterEach(() => setApiLogSink(null));

const product: Handler = (pathname, method, req, res) => handleProductRoute(pathname, method, req, res, {
  workspace: process.cwd(),
  principal: "authenticated-contract-fixture"
});

const routes: [Handler, string, number, string][] = [
  [product, "/api/v1/product/batch/create", 500, "Internal error"],
  [product, "/api/v1/product/portal/submit", 500, "Internal error"],
  [handleVaultRoute, "/api/v1/vault/redact", 500, "Internal error"],
  [handleVaultRoute, "/api/v1/vault/classify", 500, "Internal error"],
  [handleEnforceRoute, "/api/v1/enforce/evaluate", 500, "Internal error"],
  [handleEnforceRoute, "/api/v1/enforce/formal/verify", 500, "Formal verification failed"],
  [handleEnforceRoute, "/api/v1/enforce/formal/certificate", 500, "Certificate verification failed"],
  [handleShieldRoute, "/api/v1/shield/scan/skill", 500, "Internal error"],
  [handleShieldRoute, "/api/v1/shield/detect/injection", 500, "Internal error"],
  [handleShieldRoute, "/api/v1/shield/sanitize", 500, "Internal error"],
  [handleShieldRoute, "/api/v1/shield/red-team/run", 500, "Red team run failed"],
  [handleShieldRoute, "/api/v1/shield/exploit-confirmation/scopes", 400, "Could not write exploit confirmation scope"],
  [handleShieldRoute, "/api/v1/shield/exploit-confirmation/run", 400, "Exploit confirmation failed"],
  [handleShieldRoute, "/api/v1/shield/exploit-confirmation/proofs/fixture/export", 400, "Could not export exploit confirmation proof"],
  [handleShieldRoute, "/api/v1/shield/trust-pipeline/run", 500, "Trust pipeline failed"],
  [handleShieldRoute, "/api/v1/shield/red-team/attack", 500, "Attack generation failed"]
];

async function requestError(handler: Handler, pathname: string, input: { body: string } | { error: unknown }) {
  const req = new Readable({
    read() {
      if ("body" in input) this.push(input.body);
      else this.emit("error", input.error);
      this.push(null);
    }
  }) as IncomingMessage;
  req.method = "POST";
  req.url = pathname;
  const statuses: number[] = [];
  const headers: unknown[] = [];
  const bodies: string[] = [];
  const res = {
    writeHead(status: number, value: unknown) {
      statuses.push(status);
      headers.push(value);
    },
    end(body: string) { bodies.push(body); }
  } as unknown as ServerResponse;
  expect(await handler(pathname, "POST", req, res)).toBe(true);
  expect(statuses).toHaveLength(1);
  expect(bodies).toHaveLength(1);
  // P1-55: every error carries one request id, in the body and the header.
  const { requestId, ...body } = JSON.parse(bodies[0]!) as { requestId?: string };
  expect(requestId).toMatch(UUID);
  expect(headers).toEqual([{ "Content-Type": "application/json", "X-Request-Id": requestId }]);
  return { status: statuses[0], body };
}

// P1-55: a 500 body never carries the message. P0-55: nor does any other status; the body is the route's fallback
// text and the internal detail is kept in the error log line instead.
function expectRouteMessage(status: number, fallback: string, detail: string) {
  expect(lines.map((line) => line.detail?.message)).toEqual([detail]);
  return { ok: false, error: status === 500 ? "Internal server error" : fallback };
}

for (const [handler, pathname, fallbackStatus, fallback] of routes) {
  describe(`request-error response contract: ${pathname}`, () => {
    test("preserves the body limit's 413 status and exact message", async () => {
      expect(await requestError(handler, pathname, { body: "x".repeat(1_048_577) })).toEqual({
        status: 413,
        body: { ok: false, error: "JSON body exceeds 1048576 bytes" }
      });
    });

    test("preserves malformed JSON as a 400 body error", async () => {
      expect(await requestError(handler, pathname, { body: "{" })).toEqual({
        status: 400,
        body: { ok: false, error: "Invalid JSON body" }
      });
    });

    test("keeps the ordinary stream error's status and its message in the log only", async () => {
      const out = await requestError(handler, pathname, { error: new Error("request stream failed") });
      expect(out).toEqual({ status: fallbackStatus, body: expectRouteMessage(fallbackStatus, fallback, "request stream failed") });
    });

    test("answers the route-specific fallback for a non-Error failure and logs the failure", async () => {
      const out = await requestError(handler, pathname, { error: "non-Error failure" });
      expect(out).toEqual({ status: fallbackStatus, body: expectRouteMessage(fallbackStatus, fallback, "non-Error failure") });
    });
  });
}

test("an id or a new name that a store refused answers 400 in the same words, whatever the route's fallback is", async () => {
  const taken = '"ops" and "Ops" differ only in upper and lower case. A Mac or Windows disk reads them as one name. Choose another name.';
  for (const [handler, pathname] of [[product, "/api/v1/product/batch/create"], [handleShieldRoute, "/api/v1/shield/exploit-confirmation/scopes"]] as const) {
    for (const [message, words] of [[`path escapes the test scopes folder: "made-up"`, STORE_ID_REFUSED], [taken, taken]] as const) {
      expect(await requestError(handler, pathname, { error: new Error(message) }), pathname).toEqual({ status: 400, body: { ok: false, error: words, code: "BAD_INPUT" } });
    }
  }
});

// P0-55: a certificate with no proof tree is a malformed request (400), never a 500 from inside the verifier.
test("formal/certificate refuses { proof: true } as an invalid request body", async () => {
  const out = await requestError(handleEnforceRoute, "/api/v1/enforce/formal/certificate", { body: JSON.stringify({ certificate: { proof: true } }) });
  expect(out.status).toBe(400);
  expect(out.body).toMatchObject({ ok: false, error: expect.stringContaining("Invalid request body:") });
  expect(JSON.stringify(out.body)).not.toContain("argument must be of type");
});
