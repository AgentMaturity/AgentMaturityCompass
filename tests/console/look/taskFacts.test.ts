import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { taskAddress, sample } from "../../../src/console/assets/chat/taskAddress.js";
import { steps } from "../../../src/console/assets/chat/workView.js";
import { toolWords, stepLine, stopped, summary, planLine } from "../../../src/console/assets/chat/workFacts.js";
import { turnsOf } from "../../../src/console/assets/chat/turns.js";

test("bookmarks keep agent and project, and only a bare address starts with folder access", () => {
  expect(taskAddress("")).toBe("./chat?chat=new&folder=1");
  expect(taskAddress("?agent=clinic&task=12345678&project=p&tool=score")).toBe("./chat?agent=clinic&project=p&tool=score&chat=12345678");
  expect(taskAddress("?agent=a&sample=1")).toBe("./chat?agent=a&sample=1");
  expect(String(sample("a", false))).toContain("Yes, once");
  expect(String(sample("a", true))).not.toContain("Yes, once");
});

test("every native tool including delegation has words", () => {
  const source = readFileSync("src/agent/nativeToolCapabilities.ts", "utf8");
  const names = [...source.matchAll(/\bname:\s*"([^"]+)"\s*,\s*actionClass:/g)].map(m => m[1]);
  expect(names.length).toBeGreaterThan(30);
  for (const name of names) expect(Object.hasOwn(toolWords, name!), name).toBe(true);
});

test("keep the call name when the result holds output and never infer success from it", () => {
  const [turn] = turnsOf([{ kind: "user", text: "Go" }, { kind: "tool", text: "fs.read", toolCallId: "a" },
    { kind: "tool-update", text: "file content", toolCallId: "a", status: "completed" }], {});
  expect(turn.steps[0]).toMatchObject({ text: "fs.read" });
  expect(summary(turn.steps)).toContain("1 step");
  expect(stepLine({ text: "external.tool", status: "failed" })).toContain("external.tool");
  expect(stepLine({ text: "fs.edit", status: "pending" })).toContain("Wants to change");
  const step = (reason: string) => ({ text: "fs.write note.txt", status: "failed", output: "[amc] " + reason });
  const unread = step('guard denied: edit requires reading "/home/mia/work/note.txt" first \u2014 read the file, then retry');
  expect(stepLine(unread)).toBe("Change note.txt · not allowed");
  expect(stopped(unread)).toBe("The AI had not read note.txt in this chat. AMC lets it change a file only after it has read it.");
  expect(summary([unread, unread, { text: "ls", status: "completed" }])).toBe("3 steps · 2 not allowed");
  expect(stopped(step("approval denied: approval denied"))).toBe("Somebody said no to this step.");
  expect(stopped(step("approval denied: approval unavailable"))).toBe("This step needed a yes and did not get one.");
  const waits = step("authorization denied: blocked_by_unreconciled:act-1: an earlier action's outcome or evidence is unreconciled");
  expect(stopped(waits)).toBe("AMC does not know how an earlier step ended, so this agent waits. Look at your files. Then an owner opens a terminal in this folder, signs in and says how it ended:");
  expect(String(steps([waits]))).toContain("amc action resolve act-1 --effect applied");
  expect(stopped(step("authorization denied: tool is not on the list"))).toBe("The rules of this workspace do not allow it.");
  expect(String(steps([step("authorization denied: tool is not on the list")]))).not.toContain("amc action resolve");
  expect(stopped({ text: "bash npm test", status: "failed", output: "guard denied: words of a program" })).toBe("");
  expect(stepLine({ text: "bash", status: "unknown" })).toContain("unknown");
  expect(planLine("[completed] Read\n[in_progress] Compare\n[pending] Write")).toBe("Step 2 of 3 · Compare");
});
