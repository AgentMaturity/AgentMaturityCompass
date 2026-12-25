import { afterEach, expect, test, vi } from "vitest";
import { acts } from "../../../src/console/assets/houseRules/acts.js";
import { issue } from "../../../src/console/assets/self/reads.js";

const budget = (n: number) => ({ budgets: { version: 1, perAgent: {
  default: { daily: { maxLlmRequests: n, maxLlmTokens: 3000 } }, second: { daily: { maxLlmRequests: 45 } }
} } });
const digest = "a".repeat(64), saved = "b".repeat(64);
const preview = { id: "support", diff: { files: [{ changed: true, path: "tools.yaml", beforeSha: "a" }] } };

function workspace() {
  const state = { digest, house: { limits: { digest, state: "signed", everyAgent: { questionsPerDay: 500 } } }, draft: null as number | null, config: budget(500), open: "asks", message: "", readOnly: false, preview, undo: null };
  const update = (patch: object) => Object.assign(state, patch);
  const api = { state, set: update, draw: update, shut: vi.fn(), toast: vi.fn(), me: { nativeCsrfToken: "stand-in", issuedTs: 1, userId: "one", roles: ["OWNER"] } };
  const posts: [string, unknown][] = [];
  const server = { ruleError: "", digest, config: budget(500), diff: preview.diff, status: 200 };
  vi.stubGlobal("window", { location: { pathname: "/w/demo/console/house-rules" } });
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    if (init.method === "POST") posts.push([path, body]);
    if (path === "/w/demo/auth/me") return Response.json(api.me);
    if (path === "/w/demo/budgets?agentId=default") return Response.json({ config: server.config, digest: server.digest });
    if (path === "/w/demo/budgets/apply") {
      if (server.status !== 200) return Response.json({ error: "Failed" }, { status: server.status });
      if (body.expectedDigest !== server.digest) return Response.json({ error: "Changed", code: "LIMITS_CHANGED" }, { status: 409 });
      server.digest = saved;
      server.config = body.config;
      return Response.json({ path: "budgets.yaml", digest: saved });
    }
    if (path.endsWith("/approval/edit")) return Response.json({
      ok: false, code: server.ruleError, error: "A sentence from the server."
    }, { status: 409 });
    if (path.endsWith("/diff")) return Response.json({ diff: server.diff });
    return Response.json({ ok: true, data: { workspace: { readOnly: false } } });
  });
  return { api, server, posts };
}
afterEach(() => { vi.unstubAllGlobals(); });

test("two presses send one full file and undo restores only the chosen number", async () => {
  const { api, posts } = workspace();
  await Promise.all([acts.limit("250", null, api), acts.limit("100", null, api)]);
  expect(posts).toEqual([["/w/demo/budgets/apply", { config: budget(250), expectedDigest: digest }]]);
  expect(api.state.undo).toEqual({ key: "asks", value: 500 });
  await acts.undo("", null, api);
  expect(posts[1]).toEqual(["/w/demo/budgets/apply", { config: budget(500), expectedDigest: saved }]);
  expect(api.state.undo).toBeNull();
});

test("a different agent's change also stops a whole-file write", async () => {
  const { api, server, posts } = workspace();
  server.digest = saved;
  server.config.budgets.perAgent.second.daily.maxLlmRequests++;
  await acts.limit("100", null, api);
  expect(posts).toEqual([["/w/demo/budgets/apply", { config: budget(100), expectedDigest: digest }]]);
  expect(server.config.budgets.perAgent.second.daily.maxLlmRequests).toBe(46);
  expect(api.state.message).toBe("It changed while you were reading. Open it again.");
  expect(api.state.draft).toBe(100);
  expect(api.state.open).toBe("asks");
  await acts.limit("100", null, api);
  expect(posts).toHaveLength(1);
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
  expect(api.state.message).toEqual(status === 409 ? "It changed while you were reading. Open it again." : issue({ status, message: "Failed" }));
});

test("a refusal because AMC runs for agents says so", () => {
  expect(issue({ status: 403, code: "AGENT_MODE", message: "" })).toBe("AMC is running for agents. Open it in owner mode.");
});

test.each(["APPROVAL_FLOOR", "SAVE_INCOMPLETE"])("approval confirmation keeps each warning and the server sentence for %s", async code => {
  const { api, server, posts } = workspace();
  const request = { actionClass: "SECURITY", requiredApprovals: 2, ttlMinutes: 30, rolesAllowed: ["AUDITOR"], expectedDigest: digest };
  const result = { previewDigest: saved, weaker: ["More time", "Different roles"] };
  server.ruleError = code;
  api.set({ review: { request, result }, draft: 250 });
  const agreed = ["0"];
  vi.stubGlobal("FormData", class { getAll(name: string) { return name === "weaker" ? agreed : []; } });
  const form = { isConnected: true };
  await acts.saveRule("", form, api);
  expect(posts).toHaveLength(0);
  expect(api.toast).toHaveBeenCalledWith("Confirm each warning first.");
  agreed.push("1");
  await acts.saveRule("", form, api);
  expect(posts).toEqual([["/w/demo/api/v1/policy/approval/edit", { ...request, confirmDigest: saved, confirmWeaker: true }]]);
  if (code === "APPROVAL_FLOOR") expect(api.toast).toHaveBeenCalledWith("A sentence from the server.", { stay: true });
  else expect(api.state.message).toBe("A sentence from the server.");
});

test("one press takes over the larger numbers for every agent and keeps everything else", async () => {
  const { api, server, posts } = workspace();
  const larger = { daily: { maxLlmRequests: 5000 }, perMinute: { maxLlmRequests: 120 } };
  Object.assign(api.state.config.budgets.perAgent.second, { acceptUnknownUsageBefore: "2026-12-01T00:00:00.000Z" });
  Object.assign(api.state.house.limits, { largerNumbers: larger });
  await acts.larger("", null, api);
  expect(posts).toEqual([["/w/demo/budgets/apply", { expectedDigest: digest, config: { budgets: { version: 1, perAgent: { default: larger,
    second: { ...larger, acceptUnknownUsageBefore: "2026-12-01T00:00:00.000Z" } } } } }]]);
  expect(api.state.message).toBe("AMC uses the larger numbers now.");
  server.digest = "c".repeat(64);
  Object.assign(api.state, { digest, config: budget(500), house: { limits: { digest, state: "signed", largerNumbers: larger } } });
  await acts.larger("", null, api);
  expect(api.state.message).toBe("It changed while you were reading. Open it again.");
  Object.assign(api.me, { roles: ["VIEWER"] });
  await acts.larger("", null, api);
  expect(posts).toHaveLength(2);
});
