import { afterEach, expect, test, vi } from "vitest";
import { pickApproval } from "../../../src/console/assets/pickOne.js";

const get = vi.hoisted(() => vi.fn());
vi.mock("../../../src/console/assets/api.js", () => ({ apiGet: get }));
vi.mock("../../../src/console/assets/home/facts.js", () => ({ stamp: String }));
vi.mock("../../../src/console/assets/plainError.js", () => ({ plainCode: String }));
afterEach(() => { vi.unstubAllGlobals(); get.mockReset(); });

test("the approval list belongs to the agent chosen most recently", async () => {
  let finish!: (value: unknown) => void;
  const first = new Promise<unknown>(resolve => { finish = resolve; });
  const reply = (id: string) => ({ integrity: { valid: true }, requests: [{ approvalRequestId: id, actionClass: "WRITE", decisionCount: 1 }] });
  get.mockReturnValueOnce(first).mockResolvedValueOnce(reply("current"));
  let shown: string[] = [];
  const element = () => ({
    append: (...items: HTMLOptionElement[]) => { shown = items.map(item => item.value); },
    replaceChildren: vi.fn(), addEventListener: vi.fn(), classList: { add: vi.fn() }, dataset: {}, before: vi.fn()
  });
  vi.stubGlobal("document", { createElement: element });
  const field = { ...element(), value: "", closest: element } as unknown as HTMLInputElement;
  const earlier = pickApproval(field, "one");
  await pickApproval(field, "two");
  expect(shown).toContain("current");
  finish(reply("previous"));
  await earlier;
  expect(shown).toEqual(["", "current", ""]);
});
