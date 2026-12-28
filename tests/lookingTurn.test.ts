import { expect, test } from "vitest";
import { computeTurnVerification } from "../src/agent/turnVerification.js";
import { LOOKS } from "../src/rules/keptNames.js";
import type { EvidenceEvent } from "../src/types.js";

function row(event_type: EvidenceEvent["event_type"], id: string, meta: object): EvidenceEvent {
  return { event_type, id, meta_json: JSON.stringify(meta) } as EvidenceEvent;
}

const call = (toolCallId: string, toolName = "bash") => row("tool/call", "call-" + toolCallId, { turn: 1, toolName, toolCallId });
const answer = (toolCallId: string, outcome = "OK") => row("tool/result", "result-" + toolCallId, { turn: 1, toolCallId, outcome });
const rule = (signedRule = LOOKS) => row("audit", "rule", { signedRule, callId: "a", toolName: "bash" });
const look = [call("a"), rule(), answer("a")];

test.each(["OK", "ERROR"])("a read under the signed looking rule counts as no change (%s)", outcome => {
  expect(computeTurnVerification([call("a"), rule(), answer("a", outcome)], 1)).toMatchObject({ changes: 0, status: "no-changes" });
});

test.each(["fs.write", "bash"])("a look leaves the following %s to be checked", tool => {
  expect(computeTurnVerification([...look, call("b", tool), answer("b")], 1))
    .toMatchObject({ changes: 1, status: "changed-unchecked", lastChangeEventId: "result-b" });
});

test("a mixed rule leaves the command to be checked", () => {
  expect(computeTurnVerification([call("a"), rule(LOOKS + ", npm test"), answer("a")], 1))
    .toMatchObject({ changes: 1, status: "changed-unchecked" });
});

test("a look without a result leaves its effect unknown", () => {
  expect(computeTurnVerification([call("a"), rule()], 1)).toMatchObject({ changes: 1, status: "changed-unchecked", lastChangeEventId: "call-a" });
});

test("a repeated call id leaves the second command unchecked", () => {
  expect(computeTurnVerification([...look, call("a"), answer("a")], 1).status).toBe("changed-unchecked");
});
