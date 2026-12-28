import { expect, test, vi } from "vitest";
import { steps } from "../../../src/console/assets/chat/workView.js";

const me = vi.hoisted(() => ({ userId: "person", roles: ["OWNER"] }));
vi.mock("../../../src/console/assets/api.js", async original => ({
  ...await original<typeof import("../../../src/console/assets/api.js")>(), getCurrentUser: () => me
}));

test("only an owner in the original folder can ask to open a command site", () => {
  const line = { text: "bash", status: "failed", output: "amc: blocked a network connection to docs.example." };
  const view = (task: object) => String(steps([line], true, "", task, true));
  expect(view({})).toContain("reach-open");
  expect(view({ folderCopy: "copy" })).not.toContain("reach-open");
  me.roles = ["VIEWER"];
  expect(view({})).not.toContain("reach-open");
});
