import { expect, test } from "vitest";
import { callPaper } from "../../src/evidence/callPaper.js";

const message = { to: "someone@example.test", subject: "News", text: "Hello" };
const show = (value: unknown, tool = "send_email", complete = true) => callPaper(tool, JSON.stringify(value), { complete, lines: [] });

test("one or several exact messages, with no hidden recipients or competing bodies", () => {
  expect(show(message)).toEqual({ kind: "message", ...message });
  expect(show({ messages: [message, message] })).toHaveLength(2);
  for (const change of [{ body: "other" }, { bcc: "elsewhere" }, { text: "abc\u202eabc" }, { subject: "\u0007" },
    { to: Array(50).fill("elsewhere") }, { to: "one,two" }]) expect(show({ ...message, ...change })).toBeUndefined();
  expect(show(message, "delete_email")).toBeUndefined();
  expect(show({ messages: [message, { ...message, extra: true }] })).toBeUndefined();
  const long = { ...message, text: "a".repeat(4010) };
  expect(show(long, "send_email", false)).toMatchObject({ text: expect.stringContaining("10 more characters") });
  expect(show(long), "the lines beside it hold the whole text, so the paper does too").toEqual({ kind: "message", ...long });
});

test("only exact commands, web requests and reviewed file changes get paper", () => {
  expect(show({ command: "pwd", workdir: "work" }, "bash")).toEqual({ kind: "command", line: "pwd", folder: "work" });
  expect(show({ command: "pwd", flag: 1 }, "bash")).toBeUndefined();
  expect(show({ url: "https://example.test/" }, "web_fetch")).toEqual({ kind: "web", method: "GET", address: "https://example.test/", text: "", reads: "AMC reads this page. Nothing but the address is sent." });
  const args = JSON.stringify({ path: "a", content: "b" });
  expect(callPaper("fs.write", args, { complete: true, lines: ["New file: a"] })).toEqual({ kind: "file", path: "a", text: "b" });
  const lines = ["Change to: a", "--- a/a", "+++ b/a", "@@ -1 +1 @@", "-a", "+b"];
  expect(callPaper("fs.write", args, { complete: true, lines })).toEqual({ kind: "change", path: "a", removed: ["a"], added: ["b"] });
  expect(callPaper("fs.write", args, { complete: false, lines })).toBeUndefined();
});

test("a paper leaves out nothing that the lines beside it say", () => {
  for (const url of ["https://bank.example@other.example/", "https://\u0430pple.example/", "https://bank.example\\@other.example/"])
    expect(show({ url }, "web_fetch"), url).toBeUndefined();
  expect(show({ url: "https://example.test", method: "POST" }, "web_fetch"), "this tool only reads").toBeUndefined();
  expect(show({ url: "https://example.test", body: "text" }, "web_fetch")).toBeUndefined();
  const warned = { complete: true, lines: ["Command: x $(y)", "AMC could not read this command (a reason), so it could not check it against the deny rules.", "Folder:  . (this workspace)"] };
  expect(callPaper("bash", JSON.stringify({ command: "x $(y)" }), warned)).toBeUndefined();
  const spaces = { complete: true, lines: ["Change to: a", "--- a/a", "+++ b/a", "@@ -1 +1 @@", "-    a", "+    a"] };
  expect(callPaper("fs.write", JSON.stringify({ path: "a", content: "    a" }), spaces), "a tab that became spaces looks unchanged").toBeUndefined();
});

test("a command keeps its paper with a purpose, a time limit, many letters and a line break", () => {
  const long = "echo " + "a".repeat(900);
  expect(show({ command: "npm test", description: "Run the tests", timeoutMs: 120000 }, "bash"))
    .toEqual({ kind: "command", line: "npm test", folder: ".", said: "Run the tests", stopsAfterMs: 120000 });
  expect(show({ command: long }, "bash")).toMatchObject({ line: long });
  expect(show({ command: "npm test\nnpm run lint" }, "bash")).toMatchObject({ line: "npm test\nnpm run lint" });
  for (const change of [{ command: "a\u202eb" }, { description: "two\nlines" }, { description: "a\u200bb" }, { timeoutMs: "soon" }, { extra: 1 }])
    expect(show({ command: "pwd", ...change }, "bash"), JSON.stringify(change)).toBeUndefined();
});

test("a web page shows its whole address, also when the call says how to read it", () => {
  const url = "https://example.test/search?q=" + "words%20".repeat(20);
  expect(show({ url, format: "text", maxBytes: 5000 }, "web_fetch"))
    .toEqual({ kind: "web", method: "GET", address: url, text: "", reads: "AMC reads this page as text, 5000 bytes at most. Nothing but the address is sent." });
  expect(show({ url, format: "secret" }, "web_fetch")).toBeUndefined();
});

test("approval shows a new file in its copy", () => {
  const args = JSON.stringify({ path: ".agents/copies/tea/notes/a.txt", content: "one\ntwo\n" });
  const path = "notes/a.txt, in the copy tea";
  expect(callPaper("fs.write", args, { complete: true, lines: ["New file: " + path] })).toEqual({ kind: "file", path, text: "one\ntwo\n" });
  expect(callPaper("fs.write", args, { complete: true, lines: ["New file: notes/a.txt"] })).toBeUndefined();
});

test("approval names the copy beside the exact edit it reviewed", () => {
  const args = JSON.stringify({ path: ".agents/copies/tea/a", find: "one", replace: "two" });
  const path = "a, in the copy tea", lines = ["Change to: " + path, "--- a/a", "+++ b/a", "@@ -1 +1 @@", "-one", "+two"];
  expect(callPaper("fs.edit", args, { complete: true, lines })).toEqual({ kind: "change", path, removed: ["one"], added: ["two"] });
  expect(callPaper("fs.edit", args, { complete: true, lines: ["Change to: a, in the copy mug", ...lines.slice(1)] })).toBeUndefined();
});
