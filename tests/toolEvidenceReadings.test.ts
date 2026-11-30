import { describe, expect, it } from "vitest";
import { describeToolCallReadings } from "../src/tools/toolEvidence.js";

/** HP-13/HP-14: how `amc session show` words what AMC did with a call's arguments and an edit it refused. */
const audit = (meta: Record<string, unknown>) => ({ event_type: "audit", meta_json: JSON.stringify({ auditType: "TOOL_CALL_DENIED", toolName: "fs.edit", ...meta }) });

describe("describeToolCallReadings", () => {
  it("says an edit was refused when its lenient search ran out of budget, and when it was ambiguous", () => {
    expect(describeToolCallReadings([audit({ ownerStep: { turn: 2 }, editRefusal: "canonical-budget" }), audit({ editRefusal: "ambiguous-canonical" })])).toEqual([
      "Turn 2: fs.edit: the text to replace was not in the file byte for byte, and the call had used its budget for looking again, so AMC changed nothing.",
      "fs.edit: the text to replace was not in the file byte for byte and matched more than one place when read leniently, so AMC changed nothing."
    ]);
  });

  it("skips other rows and says how many audit rows could not be read", () => {
    expect(describeToolCallReadings([{ event_type: "audit", meta_json: "{broken" }, { event_type: "user/message", meta_json: null },
      { event_type: "audit", meta_json: JSON.stringify({ auditType: "SOMETHING_ELSE", editRefusal: "canonical-budget" }) }]))
      .toEqual(["1 audit row could not be read, so this list may be incomplete."]);
  });
});
