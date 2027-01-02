import { decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { initApprovalPolicy } from "../../src/approvals/approvalPolicyEngine.js";
import { activateControlPlan } from "../../src/catalog/compiler/activate.js";
import { compilePlan } from "../../src/catalog/compiler/compile.js";
import { signPlan } from "../../src/catalog/compiler/sign.js";
import { catalog } from "../catalog/l0/harness.js";
import { installFixtureStorage } from "./regulatedStorageFixture.js";

/** The profile of a ready plan, as the L0 fixtures hold it. */
export const fixtureProfile = (): unknown => (catalog.fixtures.get("L0-IDN-01/positive/lease-and-principal.json")?.envelope?.setup as { profile: unknown }).profile;

/** A ready plan activated as the L0 fixtures do it (two OWNER decisions on its plan review). */
export function activateStorageFixturePlan(ws: string, options?: { allowStub?: boolean }): void {
  initApprovalPolicy(ws);
  const plan = compilePlan({ profile: installFixtureStorage(ws, fixtureProfile(), options), catalog, asOf: new Date().toISOString() });
  const { signed } = signPlan({ workspace: ws, plan, previous: null, reviewAgentId: "default" });
  const approvalId = signed.review.approvalRequestId!;
  for (const userId of ["owner-1", "owner-2"]) {
    decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace: ws, agentId: "default", approvalId, decision: "APPROVED", mode: "EXECUTE", reason: "fixture plan review",
      userId, username: userId, userRoles: ["OWNER"] });
  }
  activateControlPlan({ workspace: ws, signed, approvalRequestId: approvalId, reviewAgentId: "default" });
}
