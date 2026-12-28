import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createAcpPermissionHandler, type AcpApprovalRaised } from "../src/acp/acpPermission.js";

const io = vi.hoisted(() => ({
  item: vi.fn(),
  decide: vi.fn(),
  deliver: vi.fn(),
  allowed: vi.fn(),
  dialog: vi.fn(),
  cancel: vi.fn(),
  log: vi.fn(),
  spawn: vi.fn()
}));
vi.mock("node:child_process", () => ({ spawn: io.spawn }));
vi.mock("../src/approvals/approvalDelivery.js", () => ({ deliverApprovalLifecycle: io.deliver }));
vi.mock("../src/approvals/approvalEngine.js", () => ({ cliInitiator: () => "local", decideApprovalForIntent: io.decide }));
vi.mock("../src/approvals/editorYes.js", () => ({
  EDITOR_NAMES: { zed: "Zed" },
  editorPermission: io.allowed,
  editorMayAnswer: () => true
}));
vi.mock("../src/approvals/approvalSchemas.js", () => ({ approvalRequestBindingDigest: () => "digest" }));
vi.mock("../src/approvals/approvalInbox.js", () => ({ getApprovalInboxItem: io.item }));
vi.mock("../src/approvals/seam/denialWords.js", () => ({ denialWordsRefusal: () => null, NO_REASON_GIVEN: "unspecified" }));
vi.mock("../src/setup/nativeApprovalIdentity.js", () => ({
  readNativeApprovalActor: () => ({ userId: "pat", username: "Pat", roles: ["OWNER"] })
}));
vi.mock("../src/acp/acpAsk.js", () => ({ acpAsk: () => ({ mayAllow: true }), ALLOW: "yes", GO_ON: "no" }));
vi.mock("../src/acp/acpSchema.js", () => ({ checkAcpShape: () => ({ ok: true }) }));
vi.mock("../src/acp/acpToolCallView.js", () => ({ acpToolKind: () => "other" }));
vi.mock("../src/acp/acpRuntimeContracts.js", () => ({ ACP_RUNTIME_META_KEY: "amc" }));
const valid = { valid: true };
const pending = {
  status: "PENDING",
  request: {
    approvalRequestId: "request",
    agentId: "shop",
    intentId: "intent",
    expiresTs: Date.UTC(2030, 1),
    rolesAllowed: ["OWNER"],
    effectiveMode: "EXECUTE"
  },
  requestIntegrity: valid,
  chainIntegrity: valid,
  contextIntegrity: valid,
  requestDigestSha256: "digest",
  decisions: [{ approvalDecisionId: "earlier" }]
};
const permission = { editor: "zed", permissionId: "permit", givenBy: "pat" };
const start = (reviewer = false) => {
  const init = {
    workspace: process.env.AMC_HOME!,
    agentId: "shop",
    log: io.log,
    cli: { execPath: "node", execArgv: [], entry: "amc" },
    ...(reviewer ? { reviewer: { tokenFile: "fixture", reason: "reviewed" } } : { editor: "zed" as const })
  };
  const event: AcpApprovalRaised = {
    sessionId: "chat",
    approvalId: "intent",
    approvalRequestId: "request",
    negotiated: true,
    toolCallId: "call",
    request: io.dialog,
    turnEnded: new AbortController().signal,
    cancelTurn: io.cancel
  };
  createAcpPermissionHandler(init).handle(event);
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 1));
  vi.resetAllMocks();
  io.item.mockReturnValue(pending);
  io.allowed.mockReturnValue(permission);
  io.dialog.mockResolvedValue({ outcome: { outcome: "selected", optionId: "yes" } });
  io.decide.mockReturnValue({ approval: { status: "APPROVED", lastDecisionId: "decision" } });
  io.deliver.mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());
test("an editor permission taken back before the reply cancels without a decision", async () => {
  io.allowed.mockReturnValueOnce(permission).mockReturnValueOnce(null);
  start();
  await vi.advanceTimersByTimeAsync(0);
  expect(io.cancel).toHaveBeenCalledWith("acp-permission-taken-back");
  expect(io.decide).not.toHaveBeenCalled();
});
test("an editor signs only the reviewed request and a delivery failure leaves that decision in place", async () => {
  io.deliver.mockRejectedValue(new Error("offline"));
  start();
  await vi.advanceTimersByTimeAsync(0);
  expect(io.decide).toHaveBeenCalledWith(
    expect.objectContaining({ decision: "APPROVED", editor: { name: "zed", permission: "permit" }, expectedRequestDigestSha256: "digest" })
  );
  expect(io.log).toHaveBeenCalledWith(expect.stringContaining("yes stands"));
  expect(io.cancel).not.toHaveBeenCalled();
});
test("continuing after a refusal needs a recorded denial", async () => {
  io.dialog.mockResolvedValue({ outcome: { outcome: "selected", optionId: "no" }, _meta: { amc: { reason: " keep files " } } });
  io.decide.mockReturnValueOnce({ approval: { status: "DENIED" } });
  io.deliver.mockRejectedValue(new Error("offline"));
  start(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(io.decide).toHaveBeenCalledWith(expect.objectContaining({ decision: "DENIED", userId: "pat", reason: "keep files" }));
  expect(io.log).toHaveBeenCalledWith(expect.stringContaining("no stands"));
  expect(io.cancel).not.toHaveBeenCalled();
  start();
  await vi.advanceTimersByTimeAsync(0);
  expect(io.cancel).toHaveBeenCalledWith("acp-permission-unconfirmed");
});
test("a request with a changed digest cannot receive the pending yes", async () => {
  io.item.mockReturnValueOnce(pending).mockReturnValueOnce({ ...pending, requestDigestSha256: "changed" });
  start();
  await vi.advanceTimersByTimeAsync(0);
  expect(io.decide).not.toHaveBeenCalled();
  expect(io.cancel).toHaveBeenCalledWith("acp-permission-failed");
});
test("a reviewer needs a new signed decision and a clean command exit", async () => {
  const child = Object.assign(new EventEmitter(), { stderr: Object.assign(new EventEmitter(), { setEncoding: vi.fn() }), kill: vi.fn() });
  io.spawn.mockReturnValue(child);
  start(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(io.spawn).toHaveBeenCalledWith(
    "node",
    expect.arrayContaining(["--expect-request-digest", "digest", "request"]),
    expect.objectContaining({ shell: false })
  );
  io.item.mockReturnValue({
    ...pending,
    status: "APPROVED",
    quorum: { received: 1, required: 1 },
    decisions: [
      ...pending.decisions,
      { approvalDecisionId: "new", decision: "APPROVE_EXECUTE", username: "Pat", userId: "pat", requestDigestSha256: "digest" }
    ]
  });
  child.stderr.emit("data", "refused");
  child.emit("close", 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(io.cancel).toHaveBeenCalledWith("acp-permission-unconfirmed");
  expect(io.log).toHaveBeenCalledWith(expect.stringContaining("decision new is recorded"));
});
test("a decision made elsewhere withdraws the dialog without cancelling the turn", async () => {
  io.dialog.mockImplementation(
    (_: string, _params: unknown, signal: AbortSignal) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("withdrawn"))))
  );
  start();
  io.item.mockReturnValue({ ...pending, status: "DENIED" });
  await vi.advanceTimersByTimeAsync(1000);
  expect(io.log).toHaveBeenCalledWith(expect.stringContaining("decided elsewhere"));
  expect(io.cancel).not.toHaveBeenCalled();
});
