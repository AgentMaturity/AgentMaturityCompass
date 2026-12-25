/** When an agent may be called at work on this computer: its rules are signed off, AMC runs it, and AMC cannot deploy it from here. */
import { afterEach, expect, test, vi } from "vitest";
import { hostingNow, worksHere } from "../../src/a4/a4Deploy.js";
import type { A4ReadinessState } from "../../src/a4/a4Readiness.js";

const state = (stage: string, path: string): Pick<A4ReadinessState, "project" | "revisions"> =>
  ({ project: { stage }, revisions: [{ stage: "assemble", revision_no: 3, spec_json: JSON.stringify({ path }) }] }) as unknown as Pick<A4ReadinessState, "project" | "revisions">;

afterEach(() => { vi.unstubAllEnvs(); });
test("only AMC's own agent, only after Rules, and only where AMC cannot deploy", () => {
  vi.stubEnv("KUBERNETES_SERVICE_HOST", "");
  const noServer = hostingNow().kind === null; // a run inside a container counts as a server
  expect(worksHere(state("activate", "native"))).toBe(noServer);
  expect(worksHere(state("activate", "other"))).toBe(false);
  for (const stage of ["aspire", "assemble", "adapt", "retired"]) expect(worksHere(state(stage, "native"))).toBe(false);
  vi.stubEnv("KUBERNETES_SERVICE_HOST", "10.0.0.1");
  expect(worksHere(state("activate", "native"))).toBe(false);
});
