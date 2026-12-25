import { afterEach, expect, test, vi } from "vitest";
import { acts } from "../../../src/console/assets/mine/actions.js";
import { loadMine, problem, unavailable } from "../../../src/console/assets/mine/common.js";
import { loadPaper, skillActs } from "../../../src/console/assets/skills/actions.js";
import { bringActs } from "../../../src/console/assets/bring/actions.js";

const digest = "d".repeat(64), skill = { name: "team:note", digest };
const me = { nativeCsrfToken: "stand-in", issuedTs: 1, userId: "one", roles: ["OWNER"] };
function visit(initial: object, answer: (path: string) => Response) {
  const state: Record<string, unknown> = { ...initial };
  const update = (patch: object) => Object.assign(state, patch);
  const location = { pathname: "/w/clinic/console/skills" };
  vi.stubGlobal("window", { location });
  vi.stubGlobal("location", location);
  const setItem = vi.fn();
  vi.stubGlobal("sessionStorage", { setItem });
  const requests: [string, string, unknown][] = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (init.method !== "GET") expect(new Headers(init.headers).get("x-amc-native-csrf")).toBe(me.nativeCsrfToken);
    requests.push([path, init.method ?? "GET", typeof init.body === "string" ? JSON.parse(init.body) : null]);
    return answer(path);
  });
  return { me, state, requests, setItem, set: update, draw: update, shut: vi.fn(), toast: vi.fn() };
}
const ok = (data: object) => Response.json({ ok: true, data });
afterEach(() => vi.unstubAllGlobals());

test("the role gate makes no request for another person's skills", async () => {
  const read = vi.fn();
  expect(await loadMine(null, "skills", read)).toEqual({ signedOut: true });
  const places = { OPERATOR: "./chat", APPROVER: "./approvals", AUDITOR: "./evidence", VIEWER: "./evidence" };
  for (const [role, to] of Object.entries(places)) {
    const closed = await loadMine({ ...me, roles: [role] }, "skills", read);
    expect(closed).toMatchObject({ denied: true });
    expect(String(unavailable(closed, "Skills")).match(/href="([^"]+)"/)?.[1], role).toBe(to); // only a role that may chat is sent to Chat
  }
  expect(await loadMine({ ...me, thisComputer: true }, "bring", read)).toEqual({ account: true });
  expect(read).not.toHaveBeenCalled();
});
test("a mismatched version never reaches the review page", async () => {
  visit({}, path => path.endsWith("/options") ? ok({ workspace: { readOnly: false } }) : ok({ skill: { ...skill, digest: "b".repeat(64) } }));
  expect(await loadPaper(skill.name, digest)({ me })).toMatchObject({ failure: "It changed while you were reading. Open it again." });
});
test("a double decision carries the read digest once, clears the password and leaves refused text in place", async () => {
  const api = visit({ paper: { skill } }, () => Response.json({ ok: false, code: "SKILL_CHANGED", error: "Read again." }, { status: 409 }));
  const form = { elements: { password: { value: "stand-in" } } };
  const press = () => skillActs["q-confirm"]("accept", form, api);
  await Promise.all([press(), press()]);
  expect(api.requests).toEqual([["/w/clinic/api/v1/skills/team%3Anote/decision", "POST", { password: "stand-in", digest, decision: "accept" }]]);
  expect(form.elements.password.value).toBe("");
  expect(api.toast).toHaveBeenCalledWith("Read again.", { stay: true });
  expect(api.state.paper).toEqual({ skill });
  expect(api.state.busy).toBe(false);
});
test("deleting a switched-off line can never offer to bring it back switched on", async () => {
  const gone = { id: "one", on: false, kind: "work", text: "Private." };
  const api = visit({ note: { allowed: true, lines: [gone] } }, () => ok({ lines: [] }));
  await acts["v-delete"]("one", null, api);
  expect(api.requests).toEqual([["/w/clinic/api/v1/about-you/lines/one", "DELETE", {}]]);
  expect(api.state.gone).toBeNull();
});
test("a failed second group keeps a way back for exactly the first group's addition", async () => {
  const id = "a".repeat(32), groups: object[] = [];
  const part = { from: "codex", items: ["one"], digest, lines: [] };
  const reviewed = { groups, chosen: [], selected: [part, { ...part, items: ["two"] }] };
  let sent = false;
  const api = visit({ found: [{ id: "codex", name: "Codex" }], groups, reviewed, receipts: [] }, () => {
    if (sent) return Response.json({ ok: false, code: "BRING_CHANGED", error: "Look again." }, { status: 409 });
    sent = true;
    return ok({ brought: 1, of: 1, left: [], undo: id });
  });
  await bringActs["n-apply"]("", null, api);
  expect(api.state.receipts).toEqual([{ kind: "undo", id }]);
  expect(api.setItem).toHaveBeenCalledWith(expect.any(String), JSON.stringify(api.state.receipts));
  expect(api.state.results).toEqual(["Codex", "Copied 1 of 1.", "Codex", "Look again."]);
});
test("timeouts, rate limits and either paste limit have a next step", () => {
  for (const status of [400, 413]) expect(problem({ status, code: "PASTED_TOO_LONG" })).toContain("200,000");
  for (const status of [401, 403, 409, 429, 500, undefined]) expect(problem({ status })).toMatch(/again|Wait|before/);
});
