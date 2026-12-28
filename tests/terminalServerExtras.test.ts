import { beforeEach, test, expect, vi } from "vitest";
import { callHelpers, chatExtras } from "../src/setup/nativeChatExtras.js";
const io = vi.hoisted(() => ({
  entry: vi.fn(),
  offer: vi.fn(),
  request: vi.fn(),
  page: vi.fn(),
  operator: vi.fn(),
  say: vi.fn(),
  error: vi.fn(),
  question: vi.fn()
}));
vi.mock("../src/mcp/mcpAddReview.js", () => ({ shownServerText: (text: string) => text }));
vi.mock("../src/mcp/mcpScopes.js", () => ({ findScopedMcp: io.entry, scopedMcpDirs: () => [], McpScopeError: class extends Error {} }));
vi.mock("../src/mcp/serverExtras.js", () => ({
  serverExtras: io.offer,
  takeServerPage: io.page,
  takeServerRequest: io.request,
  ServerExtraRefused: class extends Error {}
}));
vi.mock("../src/vault/operatorContext.js", () => ({ interactiveOperator: io.operator, operatorRefusalText: () => "agent" }));
vi.mock("../src/setup/nativeInteractiveCommands.js", () => ({ nativeInteractiveCompleter: (s: string) => [[], s] }));
const workspace = process.env.AMC_HOME!;
const book = {
  requests: [
    {
      name: "review",
      description: "Check files",
      arguments: [
        { name: "topic", required: true, description: "subject" },
        { name: "scope", required: false }
      ]
    }
  ],
  pages: [{ uri: "docs", name: "Notes" }],
  pagesClosed: true
};
function create() {
  return chatExtras({
    workspace,
    home: undefined,
    servers: () => ["folder:team"],
    helpers: () => ["reader"],
    names: () => ["team:mine"],
    say: io.say,
    error: io.error,
    question: io.question
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  io.operator.mockReturnValue({ ok: true });
  io.entry.mockReturnValue({ sha256: "one" });
  io.offer.mockResolvedValue(book);
  io.request.mockResolvedValue("begin\nrequest\nend");
  io.page.mockResolvedValue("begin\npage\nend");
});
test("only named helpers and enabled servers take part in completion", async () => {
  const chat = create();
  const hits = (line: string) => new Promise<[string[], string]>((resolve) => chat.complete(line, (_, result) => resolve(result)));
  expect(callHelpers("@reader help @reader, @other", ["reader"])).toBe("Use the helper reader for this: help the helper reader, @other");
  expect(chat.named("/team:mine")).toBe(false);
  expect(chat.named("/team:review")).toBe(true);
  expect(chat.completes("/te")).toBe(true);
  expect(chat.completes("@rea")).toBe(true);
  expect(await hits("/te")).toEqual([["/team:"], "/te"]);
  expect(await hits("/team:re")).toEqual([["/team:review"], "/team:re"]);
  expect(await hits("see @team:d")).toEqual([["@team:docs"], "@team:d"]);
  expect(await hits("@r")).toEqual([["@reader"], "@r"]);
  expect(io.offer).toHaveBeenCalledOnce();
  io.entry.mockReturnValue({ sha256: "two" });
  await hits("/team:");
  expect(io.offer).toHaveBeenCalledTimes(2);
});
test("a failed lookup is retried and an unknown request lists the available choices", async () => {
  const chat = create();
  io.offer.mockRejectedValueOnce(new Error("offline"));
  const result = await new Promise((resolve) => chat.complete("/team:", (_, value) => resolve(value)));
  expect(result).toEqual([[], "/team:"]);
  expect(await chat.take("/team:missing")).toBeNull();
  expect(io.error).toHaveBeenCalledWith(expect.stringContaining("no prepared request"));
  expect(io.say.mock.calls.flat().join(" ")).toMatch(/topic=.*scope=.*@team:docs.*--pages/);
  expect(io.request).not.toHaveBeenCalled();
});
test("quoted and positional values stay separate and extra words follow the request", async () => {
  const chat = create();
  await chat.take('/team:review topic="two words" this folder');
  expect(io.request).toHaveBeenCalledWith(workspace, { sha256: "one" }, "review", { topic: "two words", scope: "this folder" }, undefined);
  const taken = await chat.take("/team:review topic=api scope=small explain it");
  expect(taken?.words).toContain("explain it");
  expect(taken?.texts).toEqual(["begin\nrequest\nend"]);
});
test("a required value may be supplied or cancelled at the terminal", async () => {
  const chat = create();
  io.question.mockResolvedValueOnce(null).mockResolvedValueOnce(" docs ");
  expect(await chat.take("/team:review")).toBeNull();
  expect(io.request).not.toHaveBeenCalled();
  expect(io.say).toHaveBeenCalledWith("Nothing was sent.");
  await chat.take("/team:review");
  expect(io.request).toHaveBeenCalledWith(workspace, { sha256: "one" }, "review", { topic: "docs" }, undefined);
});
test("a non-person gets no pages and repeated mentions take only one copy", async () => {
  const chat = create();
  io.operator.mockReturnValueOnce({ ok: false });
  expect(await chat.take("see @team:docs")).toBeNull();
  expect(io.offer).not.toHaveBeenCalled();
  expect((await chat.take("see @unknown:docs"))?.texts).toEqual([]);
  const taken = await chat.take("see @team:docs. @team:docs.");
  expect(taken?.texts).toEqual(["begin\npage\nend"]);
  expect(io.page).toHaveBeenCalledExactlyOnceWith(workspace, { sha256: "one" }, "docs", undefined);
});
