import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ADMIN_TOKEN_APPROVE_NOTE, adminTokenApproveNoteHtml, approvalCallHtml, approveControlsHtml, offersApprove } from "../../src/console/assets/approvalCallView.js";

/** UX-04 (H2, M3): the console offers Approve only from the server's `approveHere` flag, on every card and list row. */
describe("approval controls from the server's flag", () => {
  const base = { approvalRequestId: "apprreq_x", toolName: "bash", actionClass: "WRITE_HIGH", riskTier: "high", status: "PENDING" };
  it("offers Approve only for a call Studio marked shown whole", () => {
    expect(offersApprove({ ...base, call: { title: "Run a shell command", lines: ["Command: ls"], complete: true, folder: ".", digest: "a".repeat(64), approveHere: true } })).toBe(true);
    expect(offersApprove({ ...base, call: { withheld: ["aws key"], digest: "a".repeat(64), approveHere: false } }), "withheld").toBe(false);
    expect(offersApprove({ ...base, call: { title: "t", lines: ["… 85 more lines are not shown here."], complete: false, folder: ".", approveHere: false } }), "incomplete").toBe(false);
    expect(offersApprove({ ...base, call: { unavailable: "no agent session recorded this call" } }), "unavailable").toBe(false);
    expect(offersApprove(base), "a list row carries no call").toBe(false);
    expect(offersApprove({ ...base, call: { withheld: ["jwt"], approveHere: true } as never }), "the flag, not the shape, decides").toBe(true);
    expect(offersApprove(base, true), "an agent project's own request keeps its project rules").toBe(true);
  });
  it("says in words why a withheld or incomplete call is decided elsewhere, and shows text as text", () => {
    const withheld = approvalCallHtml({ ...base, call: { withheld: ["private key"], digest: "b".repeat(64), approveHere: false } });
    expect(withheld).toContain("looks like a secret (private key)");
    expect(withheld).toContain("Decide it at the terminal");
    expect(withheld).not.toMatch(/<button/);
    const partial = approvalCallHtml({ ...base, call: { title: "Run a shell command", lines: ["Command: <img src=x onerror=alert(1)>"], complete: false, folder: ".", digest: "c".repeat(64), approveHere: false } });
    expect(partial).toContain("cannot be approved from this page");
    expect(partial).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
  it("HP-14: says in words which fields AMC converted, as text, and keeps Approve for a call shown whole", () => {
    const row = { ...base, call: { title: "Run a shell command", lines: ["Command: echo hi"], complete: true, folder: ".", digest: "d".repeat(64), approveHere: true,
      adjusted: "AMC converted part of this call before anyone was asked: timeoutMs (sent as text, read as a whole number) <b>." } };
    expect(approvalCallHtml(row)).toContain("AMC converted part of this call before anyone was asked: timeoutMs (sent as text, read as a whole number) &lt;b&gt;.");
    expect(offersApprove(row)).toBe(true);
  });
  it("shows an admin-token session a sentence in place of the approve controls, and a signed-in user the controls", () => {
    const row = { ...base, call: { title: "Run a shell command", lines: ["Command: ls"], complete: true, folder: ".", digest: "e".repeat(64), approveHere: true } };
    const admin = String(approveControlsHtml(row, { adminToken: true }));
    expect(admin).toContain("Approving needs a signed-in user");
    expect(admin).toContain("amc user init --username &lt;you&gt;");
    expect(admin).not.toMatch(/<button|data-approve|data-sim/);
    expect(String(approveControlsHtml(row, { isProjectRequest: true, adminToken: true }))).not.toMatch(/data-approve/);
    const user = String(approveControlsHtml(row));
    expect(user).toContain('data-approve="apprreq_x"');
    expect(user).toContain('data-sim="apprreq_x"');
    expect(approveControlsHtml(base), "a row with no call shown whole leaves the fallback to the page").toBeNull();
    const app = readFileSync("src/console/assets/app.js", "utf8");
    expect(app).toContain("approveControlsHtml(row, { isProjectRequest:");
    expect(app).toContain("adminToken: Boolean(getAdminToken())");
    expect(app, "Sign… is hidden from the admin token, which cannot sign").toContain('${getAdminToken() || projectRequest');
    expect(app).not.toContain("a4Rows.includes(row)");
    expect(app).toContain("projectRequests.get(row.approvalRequestId)");
    const audit = readFileSync("src/console/assets/auditRequests.js", "utf8");
    expect(audit).toContain("params.adminToken ? adminTokenApproveNoteHtml()");
    expect(adminTokenApproveNoteHtml()).toContain(ADMIN_TOKEN_APPROVE_NOTE.slice(0, 40));
  });
  it("distinguishes the requested tool from its approval rule and describes a denied call without implying execution", () => {
    const row = { ...base, toolName: "fs.read", actionClass: "WRITE_LOW", status: "DENIED",
      call: { title: "Read a file", lines: ["Read: workspace/example.txt"], complete: true, folder: "." } };
    const html = approvalCallHtml(row);
    expect(html).toContain("Requested call: Read a file");
    expect(html).toContain("<dt>Tool</dt><dd>fs.read</dd>");
    expect(html).toContain("<dt>Approval rule</dt><dd>Small changes</dd>");
    expect(html).toContain("<dt>Approval risk</dt><dd>high</dd>");
    expect(html).not.toMatch(/What you are approving|Kind of action/);
    expect(approvalCallHtml({ ...row, call: { withheld: ["secret"] } })).not.toContain("Decide it at the terminal");
  });
});

describe("one agent can have both project requests and ordinary commands", () => {
  const digest = "a".repeat(64), id = "apprreq_" + "1".repeat(32), projectId = "a4p_" + "2".repeat(32);
  const row = { agentId: "agent", status: "PENDING", approvalRequestId: id, requestDigestSha256: "c".repeat(64), requestBindingDigestSha256: digest };
  const project = { projectId, agentId: "agent" };

  it("only the project readiness entry for the exact request can identify a project decision", async () => {
    const { publishedProjectRequest } = await import("../../src/console/assets/a4Approvals.js");
    const accepts = (codes: string[], item = row) => publishedProjectRequest(item, project, { items: [{ reasonCodes: codes }] });
    const match = "APPROVAL_REQUEST:" + id + ":" + digest;
    expect(accepts([match])).toBe(true);
    expect(accepts(["RESOLUTION_REQUESTED:exec_example:" + id + ":" + digest + ":PENDING"])).toBe(true);
    expect(accepts([])).toBe(false);
    expect(accepts([match], { ...row, agentId: "other" })).toBe(false);
    expect(accepts([match], { ...row, status: "DENIED" })).toBe(false);
    expect(accepts([match], { ...row, requestBindingDigestSha256: "b".repeat(64) })).toBe(false);
    expect(accepts([match], { ...row, requestDigestSha256: digest, requestBindingDigestSha256: "" })).toBe(false);
    expect(accepts([match], { ...row, requestDigestSha256: "" })).toBe(false);
    expect(accepts(["NOTE:" + id + ":" + digest])).toBe(false);
    expect(accepts([match], { ...row, approvalRequestId: "other" })).toBe(false);
    expect(accepts([match], { ...row, intentId: "intent_" + "a".repeat(32) } as typeof row)).toBe(false);
    expect(accepts([match], { ...row, intentId: "a4-a4p_" + "9".repeat(32) + "-rollback" } as typeof row)).toBe(false);
  });

  it("keeps significant spaces visible in a reviewed working folder", () => {
    const html = approvalCallHtml({ ...row, call: { title: "Run a program", lines: [], complete: true, folder: '"two  spaces"', approveHere: true } });
    expect(html).toContain("<code class=\"approval-folder\">&quot;two  spaces&quot;</code>");
    expect(readFileSync("src/console/assets/styles.css", "utf8")).toMatch(/\.approval-folder\s*\{[^}]*white-space:\s*pre-wrap/);
  });
});
