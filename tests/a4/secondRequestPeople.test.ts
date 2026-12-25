/**
 * studio-ui inherit slice: once a step's own approval has its quorum, the panel waits on a second request (Assemble's
 * apply, Adapt's plan activation, Activate's release). Readiness names no people, so the panel holds a place that a4Approvals.js
 * fills from GET /approvals/requests/:id/view (the read that writes nothing), drawn as people like the Approvals page.
 */
import { readFileSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import * as start from "../../src/console/assets/a4Start.js";
import { approvalPeopleHtml } from "../../src/console/assets/dailyView.js";

// The step each stage is at while its second request waits (src/a4/a4Gates.ts: a gate's quorum does not move the step;
// consuming it does): Assemble's apply and Adapt's plan activation open on the completion gate, at "reviewed"; Activate's
// release opens on the direction gate (src/a4/spec/activate.ts, release_effect) and consumes it, so the step is "proposed".
const STEP: Record<string, string> = { assemble: "reviewed", adapt: "reviewed", activate: "proposed" };
const GATE: Record<string, string> = { reviewed: "completion", proposed: "direction" };
const readiness = (code: string, status: string, step: string) => ({ status: "WAITING", allowed: {},
  gates: { [GATE[step] ?? "completion"]: { gateId: "g7", status: "QUORUM_MET", required: 2, approvals: 2,
    decisions: [{ decisionId: "d1", username: "first", decision: "APPROVE" }] } },
  items: [{ id: code, status: "WAITING", mandatory: false, reasonCodes: ["APPROVAL_REQUEST:r9:d1", `APPROVAL_STATUS:${status}`], acknowledged: null, nextAction: null }] });
const ctx = (stage: string, code: string, status = "PENDING", step = STEP[stage] ?? "reviewed") => ({ stage,
  project: { projectId: "a4p_1", agentId: "helper", stage, step, hold: false, members: [],
    planStorage: stage === "adapt" ? { matchesReview: true, approvalRequestId: "r9" } : undefined },
  gates: [{ gateId: "g7", excludedKeys: [] }], members: { candidates: [] }, questions: [], readiness: readiness(code, status, step),
  me: { userId: "u2", username: "second", roles: ["APPROVER"] }, allowed: { requestChanges: { allowed: true, reasonCodes: [] } } });

describe("a second request's people in the A4 panel", () => {
  test("the pending second request of each stage is named; a decided one is not", () => {
    expect(start.pendingSecondRequest(ctx("assemble", "effect_gate") as never)).toBe("r9");
    expect(start.pendingSecondRequest(ctx("adapt", "plan_review_opened") as never)).toBe("r9");
    expect(start.pendingSecondRequest(ctx("activate", "release_effect") as never)).toBe("r9");
    expect(start.pendingSecondRequest(ctx("assemble", "effect_gate", "QUORUM_MET") as never)).toBe("");
    expect(start.pendingSecondRequest(ctx("assemble", "plan_review_opened") as never)).toBe("");
  });

  test("the panel holds a place for the second request's people at the step each stage is really at", () => {
    for (const [stage, code] of [["assemble", "effect_gate"], ["adapt", "plan_review_opened"], ["activate", "release_effect"]]) {
      const html = start.renderStartHere(ctx(stage, code) as never);
      expect(html, stage).toContain('data-a4-second="r9"');
      // The first approval's people are only a hidden fallback for a failed read of the second request.
      expect(html.replace(/<div hidden data-a4-second-fallback>[\s\S]*?<\/div><\/div>/, ""), stage).not.toContain('aria-label="Who approves"');
    }
    // Activate's release before its plan is proposed: no gate and no second request yet, so no place either.
    expect(start.renderStartHere(ctx("activate", "release_effect", "PENDING", "asked") as never)).not.toContain("data-a4-second");
  });

  test("only the current workspace approval can name reviewers beside Apply", () => {
    const base = ctx("adapt", "plan_review_opened", "QUORUM_MET");
    const view = (matchesReview: boolean) => start.renderStartHere({ ...base,
      project: { ...base.project, planStorage: { matchesReview, approvalRequestId: "r9", status: matchesReview ? "READY" : "REVIEW_CHANGED" } },
      readiness: { ...base.readiness, items: [...base.readiness.items,
        { id: "plan_activated", status: "READY", reasonCodes: ["ACTIVATED_AT_COMPLETION"] }] }
    } as never);
    expect(view(true)).toContain("Plan and storage reviewers");
    expect(view(true)).toContain('data-a4-second="r9"');
    expect(view(true)).not.toContain(">first<");
    expect(view(false)).not.toContain('data-a4-second="r9"');
    expect(view(false)).not.toContain(">first<");
  });

  test("a retry shows the current replacement approval even though the project moved on to Activate", () => {
    const base = ctx("adapt", "plan_review_opened", "QUORUM_MET");
    const retry = (canRenew: boolean) => ({ ...base, project: { ...base.project, stage: "activate", step: "asked",
      planStorage: { ...base.project.planStorage, retryGateId: "g7", canRenew } } });
    expect(start.renderStartHere(retry(false) as never)).toContain('data-a4-second="r9"');
    expect(start.renderStartHere(retry(true) as never)).not.toContain("Plan and storage reviewers");
  });

  test("a retry cannot borrow a different vote or head while the old button is visible", async () => {
    const { register } = await import("../../src/console/assets/a4Adapt.js");
    const { stageAction } = await import("../../src/console/assets/a4Cards.js");
    const { completionPin } = await import("../../src/console/assets/a4View.js");
    register();
    const base = ctx("adapt", "plan_review_opened", "QUORUM_MET");
    const at = (headSeq: number, id: string, canRenew = false) => ({
      ...base, project: { ...base.project, stage: "activate", step: "asked", headSeq,
        planStorage: { matchesReview: true, approvalRequestId: id, retryGateId: "g7", canRenew } },
      readiness: { ...base.readiness, items: [{ id: "plan_review_opened",
        reasonCodes: ["APPROVAL_REQUEST:" + id + ":d1", "APPROVAL_STATUS:QUORUM_MET"] }] }
    });
    const pin = completionPin(at(10, "r9"), { gateId: "g7" });
    const retry = stageAction("adapt", "retry-activation") as (input: unknown) => unknown;
    const click = (state: ReturnType<typeof at>) => retry({ state,
      button: { dataset: { gate: "g7", completionPin: pin } },
      projectPath: (path: string) => path, headBinding: () => ({ expectedHeadSeq: state.project.headSeq })
    });
    expect(click(at(10, "r9"))).toMatchObject({ body: { gateId: "g7", expectedHeadSeq: 10 } });
    expect(() => click(at(11, "r9"))).toThrow(/review/i);
    expect(() => click(at(10, "r10"))).toThrow(/review/i);
    expect(() => click(at(10, "r9", true))).toThrow(/review/i);
  });

  test("a partial vote refreshes verified names and a role withdrawal invalidates a matching request", async () => {
    const api = await import("../../src/console/assets/api.js");
    const { planReviewCurrent } = await import("../../src/console/assets/a4Approvals.js");
    const storage = { matchesReview: true, approvalRequestId: "r9", canRenew: false };
    const project = vi.spyOn(api, "apiNativeRequest").mockResolvedValue({ planStorage: storage });
    const decision = { username: "third", decision: "APPROVE_EXECUTE", authentication: "authenticated", requestDigestSha256: "d1" };
    const detail = { status: "PENDING", decisions: [decision], requestIntegrity: { valid: true }, chainIntegrity: { valid: true },
      request: { approvalRequestId: "r9", rolesAllowed: ["APPROVER"] }, quorum: { required: 2, received: 1 } };
    const vote = vi.spyOn(api, "apiGet").mockResolvedValue(detail);
    const holder = { isConnected: true, innerHTML: "", dataset: { a4Second: "r9", planDigest: "d1", planStatus: "PENDING" },
      getAttribute: () => "r9" };
    const read = () => (planReviewCurrent as (...args: unknown[]) => Promise<boolean>)("p", "r9", "PENDING", { querySelector: () => holder, querySelectorAll: () => [] });
    try {
      expect(await read()).toBe(true);
      expect(holder.innerHTML).toContain("third");
      expect(holder.innerHTML).toContain("1 of 2 approvals");
      decision.requestDigestSha256 = "wrong";
      await read();
      expect(holder.innerHTML).not.toContain("third");
      decision.requestDigestSha256 = "d1";
      storage.canRenew = true;
      detail.status = "QUORUM_MET";
      holder.dataset.planStatus = "QUORUM_MET";
      expect(await planReviewCurrent("p", "r9", "QUORUM_MET")).toBe(false);
    } finally {
      project.mockRestore();
      vote.mockRestore();
    }
  });

  test("a slower initial read cannot remove a recorded vote that the poll has shown", async () => {
    const api = await import("../../src/console/assets/api.js");
    const { planReviewCurrent, showSecondPeople } = await import("../../src/console/assets/a4Approvals.js");
    const project = vi.spyOn(api, "apiNativeRequest").mockResolvedValue({ planStorage: { matchesReview: true, approvalRequestId: "r9" } });
    const detail = { status: "PENDING", requestIntegrity: { valid: true }, chainIntegrity: { valid: true },
      request: { approvalRequestId: "r9", rolesAllowed: ["APPROVER"] }, decisions: [], quorum: { required: 2, received: 0 } };
    let release!: () => void;
    const first = new Promise<typeof detail>(resolve => { release = () => resolve(detail); });
    const reads = vi.spyOn(api, "apiGet").mockReturnValueOnce(first).mockResolvedValue({
      ...detail, decisions: [{ username: "third", decision: "APPROVE_EXECUTE", authentication: "authenticated", requestDigestSha256: "d1" }],
      quorum: { required: 2, received: 1 }
    });
    const holder = { isConnected: true, innerHTML: "", dataset: { a4Second: "r9", planDigest: "d1", planStatus: "PENDING" },
      getAttribute: () => "r9" };
    const root = { querySelector: () => holder, querySelectorAll: () => [] };
    try {
      showSecondPeople(root);
      await planReviewCurrent("p", "r9", "PENDING", root);
      expect(holder.innerHTML).toContain("third");
      release();
      await first;
      expect(holder.innerHTML).toContain("third");
      expect(holder.innerHTML).toContain("1 of 2 approvals");
    } finally {
      release();
      project.mockRestore();
      reads.mockRestore();
    }
  });


  test("Activate shows the plan approval's people as the fallback; a failed read reveals it", () => {
    const html = start.renderStartHere(ctx("activate", "release_effect") as never);
    expect(html).toMatch(/<div hidden data-a4-second-fallback><ul class="a4-people-row" aria-label="Who approves">[\s\S]*first/);
    expect(readFileSync("src/console/assets/a4Approvals.js", "utf8")).toMatch(/\.catch\(\(\) => root\?\.querySelector\(`\[data-a4-second="[^`]*\] \[data-a4-second-fallback\]`\)\?\.removeAttribute\("hidden"\)\)/);
  });

  test("a4Approvals.js fills it from the read that writes nothing, drawn as people", () => {
    const a4 = readFileSync("src/console/assets/a4Approvals.js", "utf8");
    expect(a4).toContain("apiGet(`/approvals/requests/${encodeURIComponent(id)}/view`)");
    expect(a4).not.toMatch(/apiGet\(`\/approvals\/requests\/\$\{encodeURIComponent\(id\)\}`\)/);
    const people = approvalPeopleHtml({ status: "PENDING", quorum: { required: 2, received: 1 } },
      { decisions: [{ username: "third", decision: "APPROVE_EXECUTE", authentication: "authenticated" }], request: { rolesAllowed: ["APPROVER"] } });
    expect(people).toContain("third");
    expect(people).toContain("An approver");
    expect(people).toContain("1 of 2 approvals");
  });
});
