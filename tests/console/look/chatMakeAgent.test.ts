import { afterEach, expect, test, vi } from "vitest";
import { makeActs } from "../../../src/console/assets/chat/a4/make.js";
import { chatDraft } from "../../../src/console/assets/chat/server.js";
import { sendJob } from "../../../src/console/assets/make/newProject.js";

vi.mock("../../../src/console/assets/chat/flow.js", () => ({ now: (state: object) => state }));
vi.mock("../../../src/console/assets/chat/server.js", () => ({ chatDraft: vi.fn() }));
vi.mock("../../../src/console/assets/chat/private.js", () => ({ isPrivate: ({ task }: { task: { settings: Record<string, boolean> } }) => task.settings["chat.private"] }));
vi.mock("../../../src/console/assets/chat/talk.js", () => ({ buildLink: () => "link" }));
vi.mock("../../../src/console/assets/chat/bar.js", () => ({}));
vi.mock("../../../src/console/assets/chat/menus.js", () => ({}));
vi.mock("../../../src/console/assets/look/parts/account.js", () => ({}));
vi.mock("../../../src/console/assets/chat/a4/plan.js", () => ({ showPlan: vi.fn() }));
vi.mock("../../../src/console/assets/make/newProject.js", () => ({ sendJob: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

const source = { taskId: "chat", revision: 2, answerSha256: "second" };
async function make(index: string, revision = 2, secret = false) {
  vi.stubGlobal("location", new URL("http://localhost/console/chat"));
  const turns = [{ you: "Read <notes>", say: "Answer one" }, { you: "Later question", say: "Answer two" }];
  const state = { turns, canCopyChat: true, task: { taskId: source.taskId, revision: 2, settings: { "chat.private": secret } } };
  const api = { state, me: { userId: "person" }, show: vi.fn(), shut: vi.fn(), say: vi.fn() };
  vi.mocked(chatDraft).mockResolvedValue({ ...source, revision });
  vi.mocked(sendJob).mockResolvedValue({ projectId: "plan" });
  makeActs["agent-make"](index, undefined, api);
  const view = String(api.show.mock.calls[0]![0]);
  expect(view).not.toContain("Answer one");
  await makeActs["agent-save"](undefined, { querySelector: () => ({}), elements: { name: { value: "Notes" }, job: { value: "Read" } } }, api);
  return { view, link: (vi.mocked(sendJob).mock.calls[0]![1] as { source?: typeof source }).source };
}

test("a plan from an earlier answer leaves out the later chat reference", async () => {
  const { view, link } = await make("0");
  expect(view).toContain("Read &lt;notes&gt;");
  expect(view).not.toContain("Later question");
  expect(link).toBeUndefined();
});
test("a plan cites the displayed final answer", async () => {
  expect((await make("1")).link).toEqual(source);
});
test("a plan never cites an answer added after the form opened", async () => {
  expect((await make("1", 3)).link).toBeUndefined();
});
test("a new plan starts blank in a private chat", async () => {
  const { view, link } = await make("1", 2, true);
  expect(view).not.toContain("Later question");
  expect(link).toBeUndefined();
});
