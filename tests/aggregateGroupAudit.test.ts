import { afterEach, expect, it } from "vitest";
import {
  governanceFixture,
  cleanupGovernanceFixtures,
  loginAs,
  decideBound,
  OWNER,
  AUDITOR,
  AGENT,
} from "./governor/governanceFixture.js";
import {
  fileGroupUse,
  evaluateGroupOutcomes,
  requestGroupUse,
  proposeGroupUse,
} from "../src/monitoring/groupOutcomeAudit.js";
afterEach(cleanupGovernanceFixtures);
it("requires an actual signed owner request and distinct bound review before computing permitted aggregates", async () => {
  const { workspace } = governanceFixture(),
    owner = loginAs(workspace, "study-owner", ["OWNER"]),
    reviewer = loginAs(workspace, "study-auditor", ["AUDITOR"]);
  const study = {
    schema: "amc.aggregate-group-audit/v1",
    purpose: "aggregate-group-outcome-audit",
    requesterId: owner.userId,
    basis: "Synthetic pilot contract",
    project: "support",
    model: "fixture",
    version: "one",
    populationDigest: "d".repeat(64),
    minGroup: 10,
    referenceGroup: "A",
    groups: [
      { group: "A", total: 100, selected: 50, actualPositive: 40, truePositive: 20 },
      { group: "B", total: 20, selected: 5, actualPositive: 4, truePositive: 2 },
      { group: "small-private", total: 3, selected: 1, actualPositive: 1, truePositive: 1 },
    ],
  };
  await expect(
    requestGroupUse(workspace, reviewer.tokenFile, AGENT, "support", study, new Date(Date.now() + 100000).toISOString())
  ).rejects.toThrow();
  await proposeGroupUse(workspace, owner.tokenFile, "support", study);
  expect(() => evaluateGroupOutcomes(workspace, owner.tokenFile, "support", study)).toThrow(/approved/);
  const request = await requestGroupUse(
    workspace,
    reviewer.tokenFile,
    AGENT,
    "support",
    study,
    new Date(Date.now() + 360000).toISOString()
  );
  decideBound(workspace, request.approval, [OWNER, AUDITOR]);
  await fileGroupUse(workspace, reviewer.tokenFile, request);
  const result = evaluateGroupOutcomes(workspace, owner.tokenFile, "support", study);
  expect(result.groups[1]).toMatchObject({
    selectionRateDifference: -0.25,
    selectionRateRatio: 0.5,
    truePositiveRate: null,
  });
  expect(result.suppressed).toBe(1);
  expect(JSON.stringify(result)).not.toContain("small-private");
  expect(() => evaluateGroupOutcomes(workspace, owner.tokenFile, "support", { ...study, minGroup: 2 })).toThrow();
});
