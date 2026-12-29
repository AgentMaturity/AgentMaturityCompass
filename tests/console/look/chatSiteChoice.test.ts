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

test("a command value and the server setting each have one link in the original folder", () => {
  const output = "listen failed\namc: commands start no servers here.";
  const line = { text: "bash", status: "failed", output, missed: ["PROJECT_TEST_VALUE"] };
  const view = (task: object, finished = true) => String(steps([line, { ...line, text: "job_output" }], finished, "", task, true));
  for (const setting of ["names", "servers"]) {
    const link = "ai-rules#" + setting;
    expect(view({}).split(link)).toHaveLength(2);
    expect(view({ folderCopy: "draft" })).not.toContain(link);
    expect(view({}, false)).not.toContain(link);
  }
  expect(String(steps([{ text: "fs.read", output }], true))).not.toContain("ai-rules#servers");
});
