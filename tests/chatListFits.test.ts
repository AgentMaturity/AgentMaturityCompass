import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import YAML from "yaml";
import { starterToolsText } from "../src/setup/startingRules.js";
import { listFits, onlyQuestionsDiffer, rulesCopyPath } from "../src/toolhub/listFits.js";
import { toolsConfigSchema, type ToolsConfig } from "../src/toolhub/toolsSchema.js";
import { sha256Hex } from "../src/utils/hash.js";

const read = (text: string): ToolsConfig => toolsConfigSchema.parse(YAML.parse(text));
const before = starterToolsText({ hide: true }), after = starterToolsText({ hide: true, looking: true });

test("only command rules can move while a chat is open", () => {
  const old = read(before), now = read(after);
  expect(onlyQuestionsDiffer(old, now)).toBe(true);
  expect(onlyQuestionsDiffer(now, old)).toBe(true);
  expect(onlyQuestionsDiffer(now, read(starterToolsText({ looking: true })))).toBe(false);
  expect(onlyQuestionsDiffer(now, read(starterToolsText({ hide: true, looking: true, look: true })))).toBe(false);
  const stricter = read(after), bash = stricter.tools.allowedTools.find(tool => tool.name === "bash")!;
  bash.questions = { ...bash.questions, always: ["npm test"] };
  expect(onlyQuestionsDiffer(now, stricter)).toBe(true);
  expect(onlyQuestionsDiffer(stricter, now)).toBe(false);
  bash.nativeSandbox!.egress = { allowHosts: ["example.com"] };
  expect(onlyQuestionsDiffer(now, stricter)).toBe(true);
  bash.questions = now.tools.allowedTools.find(tool => tool.name === "bash")!.questions;
  expect(onlyQuestionsDiffer(stricter, now)).toBe(false);
});

test("the starting copy must be a regular file with the exact bytes for this chat", () => {
  const dir = mkdtempSync(join(tmpdir(), "amc-pinned-")), pinned = sha256Hex(before), path = rulesCopyPath(dir, pinned);
  const snapshot = { signatureValid: true, signatureExists: true, reason: null, digestSha256: sha256Hex(after), config: read(after) };
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, after);
    expect(listFits(dir, pinned, snapshot)).toBe(false);
    writeFileSync(path + ".other", before);
    symlinkSync(path + ".other", path + ".link");
    renameSync(path + ".link", path);
    expect(listFits(dir, pinned, snapshot)).toBe(false);
    renameSync(path + ".other", path);
    expect(listFits(dir, pinned, snapshot)).toBe(true);
    expect(listFits(dir, pinned, { ...snapshot, signatureValid: false })).toBe(false);
    writeFileSync(path, after);
    expect(listFits(dir, pinned, snapshot)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
