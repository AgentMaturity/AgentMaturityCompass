import { expect, it } from "vitest";
import { NATIVE_BUILTIN_CAPABILITIES, NATIVE_DELEGATION_CAPABILITIES } from "../src/agent/nativeToolCapabilities.js";
import { CLAUDE_TOOLS, inAmcNames, strangeTools, strangeToolWords } from "../src/skills/claudeToolNames.js";

it("names only tools that AMC has, and leaves other names as they are", () => {
  const known = new Set([...NATIVE_BUILTIN_CAPABILITIES, ...NATIVE_DELEGATION_CAPABILITIES].map(one => one.name));
  for (const [claude, amc] of Object.entries(CLAUDE_TOOLS)) for (const name of amc) expect(known.has(name), `${claude}: ${name}`).toBe(true);
  expect(inAmcNames(["Write", "Edit", "NotebookEdit", "bash", "toString"])).toEqual(["fs.write", "apply_patch", "fs.edit", "bash", "toString"]);
  expect(strangeTools(["bash", "Wirte", "delegate", "mcp__mail__send"])).toEqual(["Wirte", "mcp__mail__send"]);
  expect([strangeToolWords(["bash"]), strangeToolWords(["Wirte", "x"])]).toEqual([null, expect.stringMatching(/^It closes Wirte, x\. AMC does not know these names/)]);
});
