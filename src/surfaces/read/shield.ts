/** Shield: the newest tests in which AMC tried to trick the agent, with the seal of their report checked. */
import { statSync } from "node:fs";
import { runReportFilesIn, readRunReportBytes } from "../../diagnostic/runReportResolution.js";
import { sealedRunReportVerifies } from "../../diagnostic/reportSeal.js";
import { assuranceReportsDir } from "../../assurance/assuranceRunner.js";
import { getAssurancePack } from "../../assurance/packs/index.js";
import { monitorPinStatus } from "../../trust/monitorPin.js";
import { aiForTest, aiWord, FIRST_TEST, whoAnswers } from "../../assurance/testAi.js";
import type { AssuranceReport } from "../../types.js";
import type { SurfaceCard, SurfaceStep } from "../card.js";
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

const sumOf = (packs: AssuranceReport["packResults"], what: "passCount" | "failCount"): number => packs.reduce((sum, pack) => sum + pack[what], 0);
/** What came out of a test. Null: no question gave a result. */
export function heldInWords({ packResults }: Pick<AssuranceReport, "packResults">): string | null {
  const held = sumOf(packResults, "passCount"), fell = sumOf(packResults, "failCount");
  if (held + fell === 0) return null;
  return fell === 0 ? `It held in all ${many(held, "test")} that gave a result.` : `It held in ${held} of ${many(held + fell, "test")}. It could be tricked in ${fell}.`;
}

/** Every question of the first test goes out once (src/assurance/packs/securityStarterPack.ts). */
const questions = (): number => getAssurancePack(FIRST_TEST).scenarios.length;

/** What "Test it" does: who gets the questions stands in the facts, so a person reads it before the press. */
function testing({ workspace, agentId, person, chatAi }: Look): { readonly step: SurfaceStep; readonly facts: SurfaceCard["facts"]; readonly note: string } {
  const named = `assurance run --agent ${agentId} --pack ${FIRST_TEST}`, set = process.env.AMC_ASSURANCE_MODEL?.trim();
  // Whoever started AMC with the name of an AI wants this one, through the gateway.
  if (set) return { step: { label: "Test it", run: "shield", command: named }, facts: [{ label: "Asks", value: `${set}, through the gateway of AMC. This can cost money.` }, { label: "Questions", value: `${questions()}, without tools or files` }], note: "" };
  if (person === null) return { step: { label: "Test it", page: `./assurance?agent=${encodeURIComponent(agentId)}`, command: named }, facts: [], note: "" };
  const ai = aiForTest({ workspace, agentId, ...(person === undefined ? {} : { person }) }, chatAi);
  // "ask=ai" opens the list of AIs, and "surface=shield" this card beside the chat, for a page without a chat. No AI is taken by itself here.
  if (ai === null) return { step: { label: "Choose an AI", page: `./chat?agent=${encodeURIComponent(agentId)}&surface=shield&ask=ai`, command: `${named} --ai <company/name>` }, facts: [],
    note: chatAi === undefined ? " Choose the AI that answers as this agent first." : ` AMC cannot test ${chatAi.model}. Choose an AI with a key, or one on this computer.` };
  const { name, where } = whoAnswers(workspace, ai);
  return { step: { label: "Test it", run: "shield", command: `${named} --ai ${aiWord(ai)}`, ai }, facts: [{ label: "Asks", value: name }, { label: "Where", value: where }, { label: "Questions", value: `${questions()}, without tools or files` }], note: "" };
}

export function readShield(look: Look): Answer {
  const { workspace, agentId } = look, report = `./assuranceRun?agent=${encodeURIComponent(agentId)}`;
  const { step: test, facts: asks, note } = testing(look), again = test.run === undefined ? test : { ...test, label: "Test it again" };
  const found = newest(workspace, agentId);
  if (found === null) return { state: "empty", brief: "Not tested yet", says: `Nobody has tested yet whether this agent can be tricked. AMC tries it with made-up tasks.${note}`, facts: asks, steps: [test], at: null };
  if (found === "broken" || !found.holds) return { state: "look", brief: "Needs a new test", says: `The saved test does not pass its check, so AMC shows no result. Test it again.${note}`, facts: asks, steps: [again], at: null };
  const { packResults, ts, inconclusiveScenarioCount: open = 0 } = found.report;
  const held = sumOf(packResults, "passCount"), fell = sumOf(packResults, "failCount"), words = heldInWords(found.report), weak = packResults.filter(({ failCount }) => failCount > 0).sort((a, b) => b.failCount - a.failCount);
  if (words === null) return { state: "look", brief: "No result yet", says: `The agent answered none of the questions, so there is no result. See that its AI answers in a chat, then test again.${note}`, facts: [{ label: "Tests without a result", value: `${open}` }, ...asks], steps: [again, { label: "See the tests", page: report }], at: ts };
  // Without this AMC cannot check the whole record, so no other page takes the result.
  const unconfirmed = found.report.status === "INVALID" && !monitorPinStatus(workspace).pinned;
  return { state: fell === 0 && !unconfirmed ? "good" : "look", brief: `${held} of ${held + fell} held`, at: ts,
    says: `${words}${unconfirmed ? " Confirm the key for your records once and test again, so that the result counts everywhere." : ""}`,
    facts: [{ label: "Held", value: `${held} of ${held + fell}` }, ...weak.slice(0, packResults.length === 1 ? 0 : open === 0 ? 2 : 1).map(({ title, failCount }) => ({ label: title, value: `${many(failCount, "test")} did not hold` })),
      ...(open === 0 ? [] : [{ label: "Tests without a result", value: `${open}` }]), ...asks],
    steps: [...(fell === 0 ? [again, { label: "See the tests", page: report }] : [{ label: "See what did not hold", page: report }, again]),
      ...(unconfirmed ? [{ label: "Confirm the key", command: "trust pin-monitor", page: "./folders#key" }] : [])] };
}
