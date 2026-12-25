/** Shield: the newest tests in which AMC tried to trick the agent, with the seal of their report checked. */
import { statSync } from "node:fs";
import { runReportFilesIn, readRunReportBytes } from "../../diagnostic/runReportResolution.js";
import { sealedRunReportVerifies } from "../../diagnostic/reportSeal.js";
import { assuranceReportsDir } from "../../assurance/assuranceRunner.js";
import type { AssuranceReport } from "../../types.js";
import type { SurfaceStep } from "../card.js";
import { many, type Answer, type Look } from "./look.js";

/** The report that was written last. Its own seal says whether it holds, so a changed one is never passed over for an older one. */
function newest(workspace: string, agentId: string): { readonly report: AssuranceReport; readonly holds: boolean } | "broken" | null {
  const file = runReportFilesIn(workspace, assuranceReportsDir(workspace, agentId)).map((name) => ({ name, at: statSync(name).mtimeMs })).sort((a, b) => b.at - a.at)[0]?.name;
  if (file === undefined) return null;
  try {
    const report = JSON.parse(readRunReportBytes(workspace, file).toString("utf8")) as AssuranceReport;
    return { report, holds: report.agentId === agentId && sealedRunReportVerifies(workspace, report as unknown as Record<string, unknown>) };
  } catch { return "broken"; }
}

export function readShield({ workspace, agentId }: Look): Answer {
  // The tests ask the AI of this agent, and AMC has to know its name first.
  const ready = Boolean(process.env.AMC_ASSURANCE_MODEL?.trim()), page = `./assurance?agent=${encodeURIComponent(agentId)}`, command = `assurance run --agent ${agentId} --all${ready ? "" : " --model <your AI>"}`;
  const test: SurfaceStep = ready ? { label: "Test it now", run: "shield", command } : { label: "Test it", page, command }, again = ready ? { ...test, label: "Test it again" } : test;
  const found = newest(workspace, agentId);
  if (found === null) return { state: "empty", brief: "Not tested yet", says: "Nobody has tested yet whether this agent can be tricked. AMC tries it with made-up tasks.", facts: ready ? [] : [{ label: "Needed first", value: "The name of the AI that your agent uses" }], steps: [test], at: null };
  if (found === "broken" || !found.holds) return { state: "look", brief: "Needs a new test", says: "The saved test does not pass its check, so AMC shows no result. Test it again.", facts: [], steps: [again], at: null };
  const { packResults, ts, inconclusiveScenarioCount: open = 0 } = found.report;
  const held = packResults.reduce((sum, { passCount }) => sum + passCount, 0), fell = packResults.reduce((sum, { failCount }) => sum + failCount, 0), weak = packResults.filter(({ failCount }) => failCount > 0).sort((a, b) => b.failCount - a.failCount);
  if (held + fell === 0) return { state: "look", brief: "No result yet", says: "The tests did not reach the agent, so there is no result. Connect an AI first, then test again.", facts: [{ label: "Tests without a result", value: `${open}` }], steps: [again, { label: "See the tests", page }], at: ts };
  return { state: fell === 0 ? "good" : "look", brief: `${held} of ${held + fell} held`, at: ts,
    says: fell === 0 ? `It held in all ${held} tests that gave a result.` : `It held in ${held} of ${held + fell} tests. It could be tricked in ${fell}.`,
    facts: [{ label: "Held", value: `${held} of ${held + fell}` }, ...weak.slice(0, 3).map(({ title, failCount }) => ({ label: title, value: `${many(failCount, "test")} did not hold` })),
      ...(open === 0 ? [] : [{ label: "Tests without a result", value: `${open}` }])],
    steps: fell === 0 ? [again, { label: "See the tests", page }] : [{ label: "See what did not hold", page }, again] };
}
