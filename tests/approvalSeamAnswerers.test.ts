import { describe, expect, it } from "vitest";
import { ApprovalSeam, type ApprovalAsk } from "../src/approvals/seam/index.js";

/**
 * The approval seam's answerers: registered in composition order, removable by the function `use` returns, and a
 * question the model's arguments were coerced for carries those coercions on its signed request row (HP-14). The
 * session is a recorder here; the rows' signing is tested with the real session in tests/approvalSeam.test.ts.
 */
function seamWithRecorder() {
  const rows: Record<string, unknown>[] = [];
  const session = { recordApproval: (row: Record<string, unknown>) => { rows.push(row); return { eventId: `ev_${rows.length}` }; } };
  let next = 0;
  const seam = new ApprovalSeam({ session: session as never, workspace: "/nowhere", agentId: "default", newApprovalId: () => `apr_${++next}` });
  return { seam, rows };
}
const ASK: ApprovalAsk = { toolCallId: "call-1", toolName: "fs.write", actionClass: "WRITE_LOW", riskTier: "low", question: "may it write a.txt?", intentPayload: { path: "a.txt" } };

describe("ApprovalSeam answerers", () => {
  it("lists answerers in registration order and drops one by the function use returns, once", () => {
    const { seam } = seamWithRecorder();
    const dropFirst = seam.use({ name: "first", answer: async () => null });
    seam.use({ name: "second", answer: async () => null });
    expect(seam.answererNames).toEqual(["first", "second"]);
    dropFirst();
    dropFirst();
    expect(seam.answererNames).toEqual(["second"]);
  });

  it("records the argument coercions on the request row, and the first answerer that claims the question answers it", async () => {
    const { seam, rows } = seamWithRecorder();
    seam.use({ name: "abstains", answer: async () => null });
    seam.use({ name: "policy-bot", answer: async () => "deny" });
    const coercions = [{ field: "count", from: "string", to: "integer" }];
    const decision = await seam.request({ ...ASK, argumentCoercions: coercions as never });
    expect(decision).toMatchObject({ approvalId: "apr_1", answer: "deny", proceed: false, answeredBy: "answerer:policy-bot", requestEventId: "ev_1", answerEventId: "ev_2" });
    expect(rows[0]).toEqual({ phase: "request", approvalId: "apr_1", toolCallId: "call-1", question: "may it write a.txt?", toolName: "fs.write", actionClass: "WRITE_LOW", argumentCoercions: coercions });
    await seam.request({ ...ASK, argumentCoercions: [] });
    expect(rows[2]).not.toHaveProperty("argumentCoercions");
  });
});
