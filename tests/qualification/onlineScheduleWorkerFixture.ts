import { prepareOnlineSchedule } from "../../src/eval/onlineProjectionSchedule.js";
import { changeProjectTraceGrant } from "../../src/watch/projectTraceGrants.js";
import { AGENT, governanceFixture, loginAs } from "../governor/governanceFixture.js";

export async function prepareWorkerFixture() {
  const { workspace } = governanceFixture(),
    owner = loginAs(workspace, "worker-owner", ["OWNER"]),
    operator = loginAs(workspace, "worker-operator", ["OPERATOR"]);
  await changeProjectTraceGrant(
    workspace,
    {
      action: "issue",
      subjectUserId: operator.userId,
      projectId: "support",
      agentId: AGENT,
      expiresMs: Date.now() + 600_000,
    },
    () => owner.userId
  );
  const untilMs = Date.now() - 5000;
  const spec = {
    schema: "amc.online-evaluation.schedule/v1",
    graceMs: 0,
    maxWindows: 3,
    batch: 1,
    maxAttempts: 2,
    retryDelayMs: 1000,
    firstWindow: {
      schema: "amc.online-evaluation/v1",
      runKey: "worker",
      mode: "window",
      query: {
        agentId: AGENT,
        projectId: "support",
        fromMs: untilMs - 600_000,
        untilMs,
      },
      evaluator: { metric: "span-success" },
      seed: "worker",
      samplePermille: 1000,
      cap: 0,
      trafficClass: "synthetic_example",
    },
  };
  const { id } = await prepareOnlineSchedule(workspace, operator.tokenFile, spec);
  return { workspace, operator, id };
}
