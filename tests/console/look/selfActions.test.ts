import { afterEach, expect, test, vi } from "vitest";
import { acts } from "../../../src/console/assets/houseRules/acts.js";
import { issue } from "../../../src/console/assets/self/reads.js";

const budget = (n: number) => ({ budgets: { version: 1, perAgent: {
  default: { daily: { maxLlmRequests: n, maxLlmTokens: 3000 } }, second: { daily: { maxLlmRequests: 45 } }
} } });
const preview = { id: "support", diff: { files: [{ changed: true, path: "tools.yaml", beforeSha: "a" }] } };

function workspace() {
  const state = { config: budget(500), open: "asks", message: "", readOnly: false, preview, undo: null };
  const update = (patch: object) => Object.assign(state, patch);
  const api = { state, set: update, draw: update, shut: vi.fn(), me: { issuedTs: 1, userId: "one", roles: ["OWNER"] } };
  const posts: [string, unknown][] = [];
  const server = { config: budget(500), diff: preview.diff, status: 200 };
  vi.stubGlobal("window", { location: { pathname: "/w/demo/console/house-rules" } });
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    if (init.method === "POST") posts.push([path, body]);
    if (path === "/w/demo/auth/me") return Response.json(api.me);
    if (path === "/w/demo/budgets?agentId=default") return Response.json({ config: server.config });
    if (path === "/w/demo/budgets/apply") {
      if (server.status !== 200) return Response.json({ error: "Failed" }, { status: server.status });
      server.config = body.config;
      return Response.json({ path: "budgets.yaml" });
    }
    if (path.endsWith("/diff")) return Response.json({ diff: server.diff });
    return Response.json({ ok: true, data: { workspace: { readOnly: false } } });
  });
  return { api, server, posts };
}
afterEach(() => { vi.unstubAllGlobals(); });

test("two presses send one full file and undo restores only the chosen number", async () => {
  const { api, posts } = workspace();
  await Promise.all([acts.limit("250", null, api), acts.limit("100", null, api)]);
  expect(posts).toEqual([["/w/demo/budgets/apply", { config: budget(250) }]]);
  expect(api.state.undo).toEqual({ key: "asks", value: 500 });
  await acts.undo("", null, api);
  expect(posts[1]).toEqual(["/w/demo/budgets/apply", { config: budget(500) }]);
  expect(api.state.undo).toBeNull();
});

test("a different agent's change also stops a whole-file write", async () => {
  const { api, server, posts } = workspace();
  server.config.budgets.perAgent.second.daily.maxLlmRequests++;
  await acts.limit("100", null, api);
  expect(posts).toEqual([]);
  expect(api.state.message).toContain("changed");
});

test("read-only workspaces and viewers cannot save", async () => {
  const { api, posts } = workspace();
  api.state.readOnly = true;
  await acts.limit("250", null, api);
  api.state.readOnly = false;
  api.me.roles = ["VIEWER"];
  await acts.apply("support", null, api);
  expect(posts).toEqual([]);
});

test.each([true, false])("compare again before replacing all rules, changed = %s", async changed => {
  const { api, server, posts } = workspace();
  if (changed) server.diff = { files: [] };
  await acts.apply("support", null, api);
  expect(posts[0]).toEqual(["/w/demo/policy-packs/support/diff", { agentId: "default" }]);
  if (changed) expect(posts).toHaveLength(1);
  else expect(posts[1]).toEqual(["/w/demo/policy-packs/support/apply", { agentId: "default" }]);
});

test.each([401, 403, 409, 429, 500])("a refused save (%i) never repeats or offers undo", async status => {
  const { api, server, posts } = workspace();
  server.status = status;
  await acts.limit("100", null, api);
  expect(posts).toHaveLength(1);
  expect(api.state.undo).toBeNull();
  expect(api.state.message).toEqual(issue({ status, message: "Failed" }));
});
