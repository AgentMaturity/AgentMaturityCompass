import { afterEach, expect, test, vi } from "vitest";
import { FakeDocument } from "../fakeDom.js";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

test.each(["old", "new"])("a 401 after a limited session has restart words on the %s pages", async look => {
  const doc = new FakeDocument();
  // This minimal page has no rail or top bar. FakeDocument supports only simple selectors.
  const find = doc.querySelector.bind(doc);
  doc.querySelector = selector => selector === 'nav a[href="./login"]' || selector === "main .topbar" ? null : find(selector);
  Object.assign(doc.body.dataset, { look, page: "login" });
  doc.body.appendChild(doc.el("main", {}, []));
  const api = await import("../../../src/console/assets/api.js");
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", { location: { pathname: "/console/chat", search: "" } });
  vi.stubGlobal("fetch", async (path: string) => path === "/auth/me" ?
    Response.json({ thisComputer: true, account: false, username: "local", roles: ["OPERATOR"], userId: "local" }) :
    Response.json({ error: "sign in" }, { status: 401 }));
  await api.whoami();
  await expect(api.apiGet("/status")).rejects.toMatchObject({ status: 401 });
  const notice = doc.getElementById("shellNotice");
  expect(notice?.textContent).toContain("This link has done its work.");
  expect(notice?.textContent).toContain("Type amc again.");
  expect(notice?.textContent).not.toContain("You are signed out");
  expect(api.getCurrentUser()).toBeNull();
});

test("a missed start checks health before saying AMC stopped", async () => {
  const location = new URL("http://127.0.0.1:49099/console/chat#start=" + crypto.randomUUID().replaceAll("-", ""));
  vi.stubGlobal("window", { location, history: { replaceState: () => { location.hash = ""; } } });
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (path: string) => {
    paths.push(path);
    if (path === "/healthz") return Response.json({ ok: true });
    throw new TypeError("no reply");
  });
  const { startReady } = await import("../../../src/console/assets/startCode.js");
  expect(await startReady).toBe("requestFailed");
  expect(paths).toEqual(["/auth/start", "/healthz"]);
});
