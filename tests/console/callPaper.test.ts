import { expect, test } from "vitest";
import { callPaper } from "../../src/evidence/callPaper.js";

const message = { to: "someone@example.test", subject: "News", text: "Hello" };
const show = (value: unknown, tool = "send_email") => callPaper(tool, JSON.stringify(value), { complete: true, lines: [] });

test("one or several exact messages, with no hidden recipients or competing bodies", () => {
  expect(show(message)).toEqual({ kind: "message", ...message });
  expect(show({ messages: [message, message] })).toHaveLength(2);
  for (const change of [{ body: "other" }, { bcc: "elsewhere" }, { text: "abc\u202eabc" }, { subject: "\u0007" },
    { to: Array(50).fill("elsewhere") }, { to: "one,two" }]) expect(show({ ...message, ...change })).toBeUndefined();
  expect(show(message, "delete_email")).toBeUndefined();
  expect(show({ messages: [message, { ...message, extra: true }] })).toBeUndefined();
  expect(show({ ...message, text: "a".repeat(4010) })).toMatchObject({ text: expect.stringContaining("10 more characters") });
});

test("only exact commands, web requests and reviewed file changes get paper", () => {
  expect(show({ command: "pwd", workdir: "work" }, "bash")).toEqual({ kind: "command", line: "pwd", folder: "work" });
  expect(show({ command: "pwd", flag: 1 }, "bash")).toBeUndefined();
  expect(show({ url: "https://example.test/" }, "web_fetch")).toEqual({ kind: "web", method: "GET", address: "https://example.test/", text: "" });
  const args = JSON.stringify({ path: "a", content: "b" });
  expect(callPaper("fs.write", args, { complete: true, lines: ["New file: a"] })).toEqual({ kind: "file", path: "a", text: "b" });
  const lines = ["Change to: a", "--- a/a", "+++ b/a", "@@ -1 +1 @@", "-a", "+b"];
  expect(callPaper("fs.write", args, { complete: true, lines })).toEqual({ kind: "change", path: "a", removed: ["a"], added: ["b"] });
  expect(callPaper("fs.write", args, { complete: false, lines })).toBeUndefined();
});
