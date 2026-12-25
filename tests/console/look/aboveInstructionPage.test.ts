import { afterEach, expect, test, vi } from "vitest";
import { start } from "../../../src/console/assets/look/frame.js";
import { get } from "../../../src/console/assets/mine/common.js";
import "../../../src/console/assets/folderInstructions.js";

vi.mock("../../../src/console/assets/look/frame.js", () => ({ start: vi.fn() }));
vi.mock("../../../src/console/assets/chat/bar.js", () => ({}));
vi.mock("../../../src/console/assets/mine/common.js", async original => ({ ...await original<object>(), get: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.mocked(get).mockReset(); });
const { render, acts } = vi.mocked(start).mock.calls[0]![0] as unknown as {
  render: (state: object) => unknown;
  acts: { "f-open": (name: string, control: object, api: object) => Promise<void> };
};
const one = { name: "../AGENTS.md", state: "new", folder: "Top", sha256: "a".repeat(64), notes: [] };
const list = { above: [one], files: [], first: [], searched: [], findings: [], trusted: true, limits: {} };
const file = { name: one.name, sha256: one.sha256, before: "Run <tests>", after: "" };

test("the owner opens the exact text before switching it on", () => {
  const page = (opened?: typeof file) => String(render({ owner: true, list, file: opened }));
  expect(page()).not.toContain('data-act="f-switch"');
  expect(page({ ...file, sha256: "b".repeat(64) })).not.toContain('data-act="f-switch"');
  expect(page(file)).toContain('data-act="f-switch"');
  expect(page(file)).toContain("Run &lt;tests&gt;");
});

test("the latest file selection stays open when an earlier read finishes", async () => {
  vi.stubGlobal("document", { getElementById: vi.fn() });
  const api = { me: {}, state: {}, draw: vi.fn(), set: vi.fn(), toast: vi.fn() };
  let finish!: (value: object) => void;
  vi.mocked(get).mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(file);
  const earlier = acts["f-open"]("../AMC.md", {}, api);
  await acts["f-open"](file.name, {}, api);
  finish({ ...file, name: "../AMC.md" });
  await earlier;
  expect(api.draw).toHaveBeenCalledOnce();
  expect(api.draw).toHaveBeenCalledWith({ file, result: "" });
});
