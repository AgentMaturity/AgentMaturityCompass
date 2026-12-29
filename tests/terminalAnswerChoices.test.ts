import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { beforeEach, expect, test, vi } from "vitest";
import { createNativeInteractiveAskUser, ipcAskUserAnswerer, ipcFrame, parseAskUserInput } from "../src/setup/nativeInteractiveAskUser.js";
const io = vi.hoisted(() => ({
  read: vi.fn(),
  need: vi.fn(),
  sign: vi.fn(),
  stays: vi.fn(),
  allow: vi.fn(),
  question: vi.fn(),
  log: vi.fn(),
  error: vi.fn(),
  opened: vi.fn()
}));
vi.mock("../src/tools/builtin/askUserTool.js", () => ({
  escapeTerminalControls: (s: string) => s,
  needOf: io.need,
  signAskUserAnswer: io.sign
}));
vi.mock("../src/tools/builtin/nativeToolBreadth/signedSessionRecords.js", () => ({
  readSignedRecord: io.read,
  sessionRecordDir: () => "/fixture"
}));
vi.mock("../src/rules/alwaysHere.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/rules/alwaysHere.js")>(), signNeed: io.allow, staysOffHere: io.stays }));
vi.mock("../src/rules/listChange.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/rules/listChange.js")>(), ListRefusal: class extends Error {} }));
vi.mock("../src/utils/terminalMarkdown.js", () => ({ ownSentence: (text: string) => text }));
const asked = { type: "amc/native-ask-user", v: 1, questionId: "q_" + "a".repeat(36), sessionId: "chat" };
const item = { question: "which", choices: ["red", "blue"], multiSelect: true, allowOther: false };
const record = { kind: "amc.native.ask_user.question", sessionId: asked.sessionId, questionId: asked.questionId, questions: [item] };
const workspace = process.env.AMC_HOME!;
beforeEach(() => {
  vi.resetAllMocks();
  io.read.mockReturnValue({ record, digestSha256: "digest" });
  io.sign.mockReturnValue({ signed: true });
  io.stays.mockReturnValue(null);
});
function terminal() {
  const child = Object.assign(new EventEmitter(), { connected: true, send: (reply: unknown) => child.emit("reply", reply) });
  const prompt = createNativeInteractiveAskUser({
    child: child as unknown as ChildProcess,
    workspace,
    question: io.question,
    log: io.log,
    error: io.error,
    opened: io.opened
  });
  const reply = new Promise<unknown>((resolve) => child.once("reply", resolve));
  return { child, prompt, reply };
}
test("answers require a current frame and distinct valid choices", () => {
  expect(ipcFrame(null, asked.type)).toBeNull();
  expect(ipcFrame({ ...asked, v: 2 }, asked.type)).toBeNull();
  expect(parseAskUserInput(item, "1,red")).toBeNull();
  expect(parseAskUserInput(item, "Blue")).toBeNull();
  expect(parseAskUserInput({ ...item, allowOther: true }, "red,green")).toEqual(["red", "green"]);
  expect(parseAskUserInput({ ...item, choices: null, multiSelect: false }, "a,b")).toEqual(["a,b"]);
});
test("the terminal retries an invalid choice and binds the answer to the signed question", async () => {
  const { child, prompt, reply } = terminal();
  io.question.mockResolvedValueOnce("3").mockResolvedValueOnce("2,red");
  child.emit("message", asked);
  expect(await reply).toMatchObject({ answer: { signed: true }, questionId: asked.questionId });
  expect(io.error).toHaveBeenCalledWith(expect.stringContaining("try again"));
  expect(io.sign).toHaveBeenCalledWith(
    workspace,
    expect.objectContaining({ questionSha256: "digest" }),
    [["blue", "red"]],
    "native-chat-terminal"
  );
  prompt.close();
  expect(child.listenerCount("message")).toBe(0);
});
test("invalid identifiers and another session's signed question do not open the prompt", async () => {
  const { child, prompt, reply } = terminal();
  child.emit("message", { ...asked, sessionId: "../other" });
  expect(io.read).not.toHaveBeenCalled();
  io.read.mockReturnValue({ record: { ...record, sessionId: "other" } });
  child.emit("message", asked);
  expect(await reply).toMatchObject({ answer: null });
  expect(io.error).toHaveBeenCalledWith(expect.stringContaining("no matching signed record"));
  expect(io.question).not.toHaveBeenCalled();
  prompt.close();
});
test("a withdrawn question gives no answer", async () => {
  const { child, prompt, reply } = terminal();
  child.emit("message", asked);
  child.emit("message", { ...asked, type: "amc/native-ask-user-cancel" });
  expect(await reply).toMatchObject({ answer: null });
  expect(io.sign).not.toHaveBeenCalled();
  prompt.close();
});
test("a closed command stays off when the folder refuses changes", async () => {
  io.need.mockReturnValue("command");
  io.stays.mockReturnValue("Signed rule");
  const { child, prompt, reply } = terminal();
  child.emit("message", asked);
  await reply;
  expect(io.question).not.toHaveBeenCalled();
  expect(io.allow).not.toHaveBeenCalled();
  expect(io.sign.mock.calls[0]![2]).toEqual([["Commands stay off. Go on without them. Signed rule"]]);
  prompt.close();
});
test("a site opens for the next message only after review and confirmation", async () => {
  const page = "https://example.org";
  io.read.mockReturnValue({ record: { ...record, questions: [{ ...item, page }] } });
  io.need.mockReturnValue("page");
  io.question.mockResolvedValueOnce("f").mockResolvedValueOnce("yes");
  io.allow.mockImplementation(
    async (_root: string, _change: unknown, log: (s: string) => void, confirm: (s: string) => Promise<boolean>) => {
      log("review");
      return confirm("allow?");
    }
  );
  const { child, prompt, reply } = terminal();
  child.emit("message", asked);
  await reply;
  expect(io.allow).toHaveBeenCalledWith(workspace, { page }, expect.any(Function), expect.any(Function), expect.any(Function));
  expect(io.opened).toHaveBeenCalledWith(expect.stringContaining("open this page now"));
  expect(io.sign.mock.calls[0]![2][0][0]).toContain("next message");
  prompt.close();
});

test.each(["cancel", "delivery", "closed"])("a terminal question cannot become a yes after %s", async kind => {
  const send = Object.getOwnPropertyDescriptor(process, "send"), connected = Object.getOwnPropertyDescriptor(process, "connected");
  const frames: unknown[] = [];
  const relay = (value: unknown, done?: (error: Error | null) => void) => {
    frames.push(value);
    done?.(kind === "delivery" ? new Error("unreachable") : null);
    return true;
  };
  Object.defineProperty(process, "send", { configurable: true, value: relay });
  Object.defineProperty(process, "connected", { configurable: true, value: kind !== "closed" });
  const before = process.listenerCount("message"), controller = new AbortController();
  try {
    const reply = ipcAskUserAnswerer()({ ...record, kind: "amc.native.ask_user.question", schemaVersion: "2026-10-29",
      agentId: "default", callId: "one", askedAt: Date.now(), questionSha256: "d".repeat(64) }, controller.signal);
    if (kind === "cancel") {
      controller.abort();
      await expect(reply).resolves.toBeNull();
      expect(frames).toEqual([asked, { type: "amc/native-ask-user-cancel", v: 1, questionId: record.questionId }]);
    } else {
      await expect(reply).rejects.toThrow(kind === "closed" ? "not connected" : "could not deliver the question");
      expect(frames).toEqual(kind === "closed" ? [] : [asked]);
    }
    expect(process.listenerCount("message")).toBe(before);
  } finally {
    if (send) Object.defineProperty(process, "send", send); else Reflect.deleteProperty(process, "send");
    if (connected) Object.defineProperty(process, "connected", connected); else Reflect.deleteProperty(process, "connected");
  }
});
