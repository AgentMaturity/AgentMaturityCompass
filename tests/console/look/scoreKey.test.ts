import { expect, test } from "vitest";
import { view as home } from "../../../src/console/assets/home/view.js";
import { view as agent } from "../../../src/console/assets/agentPage/view.js";
import { scoreView } from "../../../src/console/assets/agentPage/score.js";
import { states } from "./pageStates.js";

const assessment = { agentId: "agent0", state: "untrusted", reason: "MONITOR_UNPINNED", latest: null, comparison: null };
const state = { ...states()[0], inventory: null, assessment };
const ask = "Ask an owner to confirm the recording key.";
const command = "amc trust pin-monitor";

for (const [name, render] of Object.entries({ home, agent, scoreView })) {
  test(`${name} offers the recording command only to an owner for an unpinned monitor`, () => {
    const page = String(render(state));
    expect(page).toContain("First confirm the key that AMC uses to record.");
    expect(page).toContain('data-act="fo-key"');
    expect(page).toContain(`<div class="cmd pro"><code>${command}</code>`);
    expect(page).toContain(`data-act="amc-copy" data-val="${command}"`);
    for (const role of ["OPERATOR", "AUDITOR", "APPROVER", "VIEWER"]) {
      const other = String(render({ ...state, me: { roles: [role] } }));
      expect(other).toContain(ask);
      expect(other).not.toContain(command);
    }
    expect(String(render({ ...state, me: { roles: ["OWNER"], userId: "bootstrap-admin" } }))).not.toContain(command);
    for (const data of [{ state: "untrusted" }, { ...assessment, state: "empty" }, null]) {
      const unknown = String(render({ ...state, assessment: data }));
      expect(unknown).not.toContain(command);
      expect(unknown).not.toContain(ask);
    }
  });
}
