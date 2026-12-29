/** When an agent may be called at work on this computer: its rules are signed off, AMC runs it, and AMC cannot deploy it from here. */
import { afterEach, expect, test, vi } from "vitest";
import { hostingNow, worksHere } from "../../src/a4/a4Deploy.js";
import type { A4ReadinessState } from "../../src/a4/a4Readiness.js";

const state = (stage: string, path: string, step = "built"): Pick<A4ReadinessState, "project" | "revisions"> =>
  ({ project: { stage, step }, revisions: [{ stage: "assemble", revision_no: 3, spec_json: JSON.stringify({ path }) }] }) as unknown as Pick<A4ReadinessState, "project" | "revisions">;

afterEach(() => { vi.unstubAllEnvs(); });
test("after Rules an AMC agent works here where AMC cannot deploy", () => {
  vi.stubEnv("KUBERNETES_SERVICE_HOST", "");
  const noServer = hostingNow().kind === null; // a run inside a container counts as a server
  expect(worksHere(state("activate", "native"))).toBe(noServer);
  expect(worksHere(state("activate", "other"))).toBe(false);
  for (const stage of ["aspire", "assemble", "adapt", "retired"]) expect(worksHere(state(stage, "native"))).toBe(false);
  vi.stubEnv("KUBERNETES_SERVICE_HOST", "10.0.0.1");
  expect(worksHere(state("activate", "native"))).toBe(false);
});

function readiness(selfApprovalAllowed: boolean, review: boolean, status?: string): NonNullable<Parameters<typeof worksHere>[1]> {
  return { selfApprovalAllowed, allowed: { review: { allowed: review } },
    gates: { direction: { selfApproved: selfApprovalAllowed }, completion: status ? { status } : null } } as unknown as NonNullable<Parameters<typeof worksHere>[1]>;
}

test("an owner alone can finish Setup when the AI run is closed and review is allowed", () => {
  const ready = readiness(true, true);
  expect(worksHere(state("assemble", "native"), ready)).toBe(true);
  expect(worksHere(state("assemble", "native"), readiness(true, false))).toBe(false);
  expect(worksHere(state("assemble", "native", "reviewed"), readiness(true, false))).toBe(true);
  expect(worksHere(state("assemble", "other"), ready)).toBe(false);
  expect(worksHere(state("adapt", "native"), ready)).toBe(false);
});

test.each(["built", "reviewed"])("a strict Setup at %s waits for sign-off when other people approved its direction", step => {
  expect(worksHere(state("assemble", "native", step), readiness(false, true))).toBe(false);
  expect(worksHere(state("assemble", "native", step), readiness(false, true), () => false)).toBe(true);
});

test.each(["PENDING", "QUORUM_MET", "CONSUMED", "DENIED", "CHANGES_REQUESTED"])(
  "Setup respects the %s decision on a request for sign-off", status => {
    expect(worksHere(state("assemble", "native", "reviewed"), readiness(true, true, status))).toBe(false);
  });

import { isRegulated } from "../../src/a4/a4Readiness.js";

test.each(["low", "medium", "high"])("the sign-off for a %s risk Setup follows the approved plan", tier => {
  const setup = state("assemble", "native");
  const project = { ...setup, chain: [], revisions: [...setup.revisions,
    { stage: "aspire", revision_no: 1, spec_json: JSON.stringify({ riskTier: tier }), resource_digests_json: "{}" }] } as unknown as A4ReadinessState;
  const strict = () => isRegulated(project, {} as Parameters<typeof isRegulated>[1]);
  expect(worksHere(project, readiness(false, true), strict)).toBe(tier !== "high");
});

test("a colleague joining after self-approval keeps the completed Setup at work", () => {
  const ready = readiness(false, true);
  const approved = { ...ready, gates: { ...ready.gates, direction: { selfApproved: true } } } as typeof ready;
  expect(worksHere(state("assemble", "native"), approved, () => true)).toBe(true);
});


test.each(["built", "reviewed"])("a Setup at %s keeps the approval recorded before another person joined", step => {
  const setup = state("assemble", "native", step);
  expect(worksHere(setup, { ...readiness(true, true), selfApprovalAllowed: false })).toBe(true);
  expect(worksHere(setup, readiness(false, true), () => false)).toBe(true);
  expect(worksHere(setup, { ...readiness(false, true), selfApprovalAllowed: true }, () => true)).toBe(false);
});
