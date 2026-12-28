import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { start } from "../../../src/console/assets/look/frame.js";
import { apiNativeRequest, apiPost } from "../../../src/console/assets/api.js";
import { renderAuditRequestsPage } from "../../../src/console/assets/auditRequests.js";

vi.mock("../../../src/console/assets/look/frame.js", () => ({ start: vi.fn() }));
vi.mock("../../../src/console/assets/api.js", async original => ({
  ...await original<object>(), apiPost: vi.fn(), apiNativeRequest: vi.fn(), apiGet: async () => ({}),
  applyRoleGates: vi.fn(), getCurrentUser: () => ({ roles: ["OWNER"] })
}));
vi.mock("../../../src/console/assets/pageKit.js", async original => ({ ...await original<object>(), confirmPress: () => true }));
vi.mock("../../../src/console/assets/components/requestCard.js", () => ({ renderRequestCard: () => "" }));
const heard = vi.fn();
beforeEach(() => {
  const target = new EventTarget();
  target.addEventListener("amc-requests-changed", heard);
  vi.stubGlobal("window", target);
  vi.stubGlobal("dispatchEvent", target.dispatchEvent.bind(target));
  vi.stubGlobal("location", { search: "" });
  vi.stubGlobal("document", { getElementById: () => ({ addEventListener: vi.fn(), isConnected: true, value: "Reviewed" }) });
  heard.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

test.each([true, false])("a plan write refreshes Approvals unless it saves a draft (draft %s)", async draft => {
  const { send } = await import("../../../src/console/assets/a4Send.js");
  vi.mocked(apiNativeRequest).mockResolvedValueOnce({ accepted: true });
  await send({ path: "/api/v1/a4/projects/p/approve", body: { clientRequestId: "one" }, label: "Approve", draft });
  expect(heard).toHaveBeenCalledTimes(draft ? 0 : 1);
});

test.each([true, false])("Case file refreshes Approvals once for an accepted answer (accepted %s)", async accepted => {
  await import("../../../src/console/assets/caseFile.js");
  const { acts } = vi.mocked(start).mock.calls[0]![0] as unknown as { acts: { no: (a: null, b: null, api: object) => Promise<void> } };
  const api = { state: { asked: { id: "one" }, preview: { expiresTs: Date.now() + 60000, requestDigestSha256: "digest" } }, draw: vi.fn(), me: {} };
  if (accepted) vi.mocked(apiPost).mockResolvedValueOnce({ approval: { approvalRequestId: "one", status: "DENIED" } });
  else vi.mocked(apiPost).mockRejectedValueOnce({ status: 403, code: "REFUSED" });
  await acts.no(null, null, api);
  expect(apiPost).toHaveBeenLastCalledWith("/approvals/requests/one/decide", expect.objectContaining({ decision: "DENY" }));
  expect(heard).toHaveBeenCalledTimes(accepted ? 1 : 0);
});

test.each([true, false])("Evidence requests refreshes Approvals once for an accepted answer (accepted %s)", async accepted => {
  const button = { dataset: { action: "reject", id: "one" }, disabled: false };
  const root = { querySelector: () => null, querySelectorAll: () => [button] };
  const apiGet = async () => ({ requests: [{ requestId: "one", review: { state: "PENDING" } }] });
  const post = vi.fn();
  if (accepted) post.mockResolvedValueOnce({});
  else post.mockRejectedValueOnce(new Error("refused"));
  let press!: () => Promise<void>;
  await renderAuditRequestsPage({ root, apiGet, apiPost: post, onAction: (element: object, _: string, action: typeof press) => {
    if (element === button) press = action;
  } });
  if (accepted) await press();
  else await expect(press()).rejects.toThrow("refused");
  expect(post).toHaveBeenCalledWith("/audit/requests/one/reject", {});
  expect(heard).toHaveBeenCalledTimes(accepted ? 1 : 0);
});

vi.mock("../../../src/console/assets/chat/made.js", () => ({ showBeside: vi.fn(), besideNow: () => null }));
test.each([
  ["DENIED", 1, "The answer was no. Change an answer to make a new plan.", "Open the plan"],
  ["PENDING", 1, "You may say it yourself.", "Read it and decide"],
  ["PENDING", 2, "The plan needs its yes before anything is built.", "See who says yes"]
] as const)("the plan beside the chat shows the next step after %s with %i required", async (status, required, next, button) => {
  const { showPlan } = await import("../../../src/console/assets/chat/a4/plan.js");
  const { showBeside } = await import("../../../src/console/assets/chat/made.js");
  vi.stubGlobal("removeEventListener", vi.fn());
  vi.stubGlobal("addEventListener", vi.fn());
  vi.stubGlobal("setInterval", vi.fn());
  vi.mocked(apiNativeRequest).mockImplementation(async path => {
    if (path.endsWith("/revisions")) return { revisions: [] };
    if (path.endsWith("/readiness")) return { selfApprovalAllowed: true, nextGate: { status, required } };
    return { project: { projectId: "p", name: "Invoicing", step: "proposed", stage: "aspire" } };
  });
  await showPlan({}, "p", null);
  const foot = String((vi.mocked(showBeside).mock.calls.at(-1)![1] as { foot: unknown }).foot);
  expect(foot).toContain(next);
  expect(foot).toContain(button);
  expect(foot.includes("You may say it yourself.")).toBe(status === "PENDING" && required === 1);
});
