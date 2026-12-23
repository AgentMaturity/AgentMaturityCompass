import { expect, test } from "vitest";
import { view } from "../../../src/console/assets/agents/view.js";
import { acts } from "../../../src/console/assets/agents/actions.js";
import { checkPage, states } from "./pageStates.js";

test("every visible agent opens by id and all controls work in each state", () => {
  for (const state of states()) checkPage(String(view(state)), acts);
  const many = String(view(states()[2]));
  expect(many).toContain("100 agents");
  expect(many).toContain("./agent?agent=agent99");
  expect(many).toContain("Download as CSV");
  expect(many).toContain("Download as JSON");
  expect(many).toContain("&lt;b&gt;");
  expect(String(view(states()[4]))).not.toContain("New agent");
});
