/** The browser reaches a person's own page only through the checks of the chats: same origin, intent and the token of the sign-in. */
import { afterEach, expect, test, vi } from "vitest";
import { apiNativeRequest } from "../../src/console/assets/api.js";
import { isNativeProtectedPath, isNativeStudioPath, NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE } from "../../src/studio/nativeAdmission.js";

afterEach(() => vi.unstubAllGlobals());

test("every address of the page stands behind the browser checks, on this computer and on a shared server", () => {
  for (const path of ["/api/v1/about-you", "/api/v1/about-you/lines", "/api/v1/about-you/lines/1", "/api/v1/about-you/used"]) {
    expect(isNativeStudioPath(path), path).toBe(true);
    for (const method of ["GET", "POST", "PATCH", "DELETE"]) expect(isNativeProtectedPath(path, method), `${method} ${path}`).toBe(true);
  }
  expect(isNativeStudioPath("/api/v1/about-yourself")).toBe(false);
});

test("the page's request helper reaches it and carries the token of the sign-in", async () => {
  const sent = vi.fn(async (_path: string, _options: { method: string; headers: Record<string, string>; body?: string }) =>
    new Response(JSON.stringify({ ok: true, data: { on: true } }), { status: 200, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", sent);
  vi.stubGlobal("window", { location: { pathname: "/w/clinic/console/chat" } }); // a shared server puts the project before the address
  expect(await apiNativeRequest("/api/v1/about-you")).toEqual({ on: true });
  await expect(apiNativeRequest("/api/v1/about-you", { method: "PATCH", body: { on: false } })).rejects.toMatchObject({ code: "NATIVE_CSRF_REQUIRED" });
  for (const [method, path] of [["PATCH", "/api/v1/about-you"], ["DELETE", "/api/v1/about-you/lines/1"], ["GET", "/api/v1/about-you/used?chat=1"]]) {
    await apiNativeRequest(path, { method, nativeCsrfToken: "token-of-this-sign-in", ...(method === "GET" ? {} : { body: { on: false } }) });
    const [address, options] = sent.mock.lastCall!;
    expect([options.method, address]).toEqual([method, `/w/clinic${path}`]);
    if (method !== "GET") expect(options.headers).toMatchObject({ [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE, [NATIVE_CSRF_HEADER]: "token-of-this-sign-in" });
  }
  await expect(apiNativeRequest("/api/v1/about-yourself")).rejects.toThrow("Invalid native task API path");
});
