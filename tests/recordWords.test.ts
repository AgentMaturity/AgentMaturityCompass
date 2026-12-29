import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { EVIDENCE_EVENT_TYPES } from "../src/contracts/v1/evidenceEvent.js";
import { refusedStep, kindOf, sentenceFor, sentences, whoOf } from "../src/evidence/recordWords.js";
import { WITNESS_GROUPS } from "../src/transparency/configWitness.js";

test("the number of audit names without words can only fall", () => {
  const missing = new Set<string>();
  const named = new Map<string, string>(), used = new Set<string>();
  for (const path of readdirSync("src", { recursive: true, encoding: "utf8" })) {
    if (!path.endsWith(".ts") && !path.endsWith(".js")) continue;
    const source = readFileSync(join("src", path), "utf8");
    for (const match of source.matchAll(/\bauditType\s*:\s*(["'`])([^"'`\n]+)\1/g)) {
      const type = match[2]!;
      if (!type.includes("${") && !Object.hasOwn(sentences, type)) missing.add(type);
    }
    for (const match of source.matchAll(/\bconst ([A-Z][A-Z0-9_]+)(?::[^=\n]+)? = "([^"\n]+)"/g)) named.set(match[1]!, match[2]!);
    for (const match of source.matchAll(/\bauditType\s*:\s*([A-Z][A-Z0-9_]+)\b(?!\[)/g)) used.add(match[1]!);
    for (const match of source.matchAll(/\bauditType = "([A-Z0-9_]+)"/g)) if (!Object.hasOwn(sentences, match[1]!)) missing.add(match[1]!);
  }
  // The rules select three events each for commands, web pages and tool programs.
  const rules = readFileSync("src/rules/ownYes.ts", "utf8");
  const indexed = [...rules.matchAll(/\b(?:started|changed|kept): "([A-Z_]+)"/g)].map(match => match[1]!);
  const program = "OWN_YES_FOR_TOOL_PROGRAMS_";
  expect(indexed.filter(type => !type.startsWith(program))).toHaveLength(6);
  expect(indexed.filter(type => type.startsWith(program))).toEqual([
    "OWN_YES_FOR_TOOL_PROGRAMS_STARTED", "OWN_YES_FOR_TOOL_PROGRAMS_CHANGED", "OWN_YES_FOR_TOOL_PROGRAMS_KEPT"
  ]);
  for (const type of indexed) if (!Object.hasOwn(sentences, type)) missing.add(type);
  // The witnesses of a new workspace are the first records that a person sees.
  for (const type of WITNESS_GROUPS.flat()) if (!Object.hasOwn(sentences, type)) missing.add(type);
  for (const constant of used) {
    const type = named.get(constant);
    if (type !== undefined && !Object.hasOwn(sentences, type)) missing.add(type);
  }
  expect(missing.size, [...missing].sort().join(", ")).toBeLessThanOrEqual(0);
});

test("a record of a helper names it and how its task ended, and a record of an answer says so", () => {
  const helper = { childRunAs: "look around", settledAs: "reported" };
  expect(sentenceFor("agent_delegation_started", helper, null, "seen")).toBe("The AI gave a task to the helper “look around”.");
  expect(sentenceFor("agent_delegation_completed", helper, null, "seen")).toBe("The task for the helper “look around” ended and the chat got its answer.");
  expect(sentenceFor("agent_delegation_completed", { childRunAs: "a\u001b[2Jb", settledAs: "failed" }, null, "seen")).toBe("The task for a helper ended without an answer.");
  expect(sentenceFor("assistant/block", { blockKind: "text" }, null, "seen")).toBe("AMC recorded what the AI answered.");
  expect(sentenceFor("assistant/block", {}, null, "seen")).toBe("AMC recorded part of an answer.");
});

test("every kind of row has a sentence, and an audit without a name says no more than that", () => {
  expect(EVIDENCE_EVENT_TYPES.filter(type => !Object.hasOwn(sentences, type))).toEqual(["audit"]);
  expect(sentenceFor("audit", {}, null, "seen")).toBe("AMC recorded an event.");
});

test("the record describes owner checks, chat restrictions and decisions in plain words", () => {
  const expected = {
    OWN_YES_FOR_TOOL_PROGRAMS_KEPT: "An owner kept the rule that one yes is enough to use a tool of a tool program.",
    HELPER_KIND_SAVED: "A person chose to save a helper.",
    HELPER_KIND_ON: "A person chose to turn on a helper.",
    HELPER_KIND_OFF: "A person chose to turn off a helper.",
    HELPER_KIND_FAILED: "AMC could not make the change to a helper.",
    OWNER_REAUTH_FAILED: "The password for a decision was wrong.",
    NATIVE_SKILL_TOOLS_CLOSED: "The tools that a skill closed stay closed in a chat that goes on.",
    SKILL_DECIDED: "An owner decided about a skill.",
    SKILL_DECISION_FAILED: "AMC could not carry out a decision about a skill.",
    BRING_APPLIED: "An owner chose things to copy from another program.",
    BRING_UNDONE: "An owner chose to take a copy back.",
    BRING_INCOMPLETE: "AMC could not copy or take back everything."
  };
  for (const [type, words] of Object.entries(expected)) expect(sentenceFor(type, {}, null, "seen"), type).toBe(words);
});

test("helper choices and failures describe changes without naming the person", () => {
  for (const type of ["HELPER_KIND_SAVED", "HELPER_KIND_ON", "HELPER_KIND_OFF", "HELPER_KIND_FAILED"]) {
    expect(kindOf(type, {}), type).toBe("change");
    expect(whoOf(type, { username: "reader" }, false), type).toBeNull();
    expect(whoOf(type, { username: "reader" }, true), type).toBeNull();
  }
});

test("skill decisions and copies name the person only for an owner", () => {
  const meta = { username: "reader" };
  for (const type of ["SKILL_DECIDED", "SKILL_DECISION_FAILED", "BRING_APPLIED", "BRING_UNDONE", "BRING_INCOMPLETE"]) {
    expect(kindOf(type, meta), type).toBe("change");
    expect(whoOf(type, meta, true), type).toBe("reader");
    expect(whoOf(type, meta, false), type).toBeNull();
  }
});

test("the words follow what the row holds", () => {
  const answer = (value: string, answeredBy: string) =>
    sentenceFor("approval/answer", { answer: value, answeredBy }, null, "seen");
  expect(answer("allow", "approvals-engine")).toBe("A person said yes.");
  expect(answer("deny", "approvals-engine")).toBe("A person said no.");
  expect(answer("allow", "answerer:rule")).toBe("The request was allowed. No person was asked.");
  expect(answer("deny", "answerer:rule")).toBe("The request was refused. No person was asked.");
  expect(answer("unavailable", "approvals-engine")).toBe("The request ended without an answer.");
  expect(sentenceFor("tool/call", { toolName: "Bash" }, null, "told"))
    .toBe("An agent asked to use Bash. Another program reported this. AMC did not see it itself.");
  expect(sentenceFor("audit", { source: "unreadable" }, null, "told")).toBe("AMC cannot open the details of this record.");
});

test.each([
  ["KEY_PROGRAM_CHOSEN", "An owner chose a password program that AMC asks for a key."],
  ["KEY_PROGRAM_FAILED", "AMC did not begin to ask a password program for a key."]
])("the record describes %s and shows the name only to an owner", (type, sentence) => {
  expect(sentenceFor(type, {}, null, "seen")).toBe(sentence);
  expect(whoOf(type, { username: "Ana" }, true)).toBe("Ana");
  expect(whoOf(type, { username: "Ana" }, false)).toBeNull();
});

test.each([
  [{ action: "ends-never" }, "Ana took the end day off Pat."],
  [{ action: "lent-end" }, "Ana ended the lent rights of Pat."],
  [{ action: "roles", lentEnded: true }, "Ana changed the account for Pat. The lent rights of Pat ended with it."],
  [{ action: "name-corrected", formerName: "P", fullName: "Pat" }, "Ana corrected the name for signatures of Pat from “P” to “Pat”."],
  [{ action: "signed-out" }, "Ana ended all sign-ins of Pat in the terminal."],
  [{ action: "sign-in-rules" }, "Ana changed the rules for signing in."]
] as const)("the record distinguishes account decisions for %j", (meta, words) => {
  expect(sentenceFor("USER_CHANGE", { ...meta, username: "Pat" }, "Ana", "seen")).toBe(words);
});

test.each([
  ["tool/result", { denied: true }, true, true],
  ["tool/result", { outcome: "DENIED" }, true, true],
  ["approval/answer", { approvalControlSchemaVersion: 1, decision: "deny" }, false, true],
  ["request", { controlSchemaVersion: 1, decision: "deny" }, false, true],
  ["request", { controlSchemaVersion: 1, decision: "allow" }, false, false],
  ["MANAGED_MODEL_REFUSED", {}, false, true],
  ["MANAGED_MODEL_REFUSED", {}, true, false],
  ["ACTION_DISPATCH_DENIED", {}, false, true],
  ["ACTION_DISPATCH_DENIED", {}, true, false],
  ["TOOL_CALL_DENIED", {}, true, false],
  ["DELIVERY_BLOCKED", {}, false, false],
  ["ASSURANCE_FAILED", {}, false, false],
  ["MODEL_REFUSED", {}, false, false]
] as const)("counts %s %j in chat %s as a refusal only for the deciding row", (type, fields, chat, expected) => {
  expect(refusedStep(type, fields, chat)).toBe(expected);
});

test.each([
  ["add", "a", "Ada made the account of Bea and its first password."],
  ["password", "a", "Ada set a new password for Bea."],
  ["password", "b", "Bea chose a password of their own. Ada had made the one before."]
])("the account record names who made the password for %s by %s", (action, userId, words) => {
  const row = { action, username: "Bea", userId: "b", passwordFrom: "Ada", actor: { kind: "session", userId } };
  expect(sentenceFor("USER_CHANGE", row, "Ada", "seen")).toBe(words);
});

test("requests and refusals use the page label for an AMC tool and the recorded name for other tools", () => {
  const program = "mcp_notes_0123456789abcdef", longest = "x".repeat(256);
  for (const [toolName, label] of [["fs.read", "“Read files”"], ["bash", "“Run a command”"], [program, program], [longest, longest]]) {
    expect(sentenceFor("tool/call", { toolName }, null, "seen")).toBe(`An agent asked to use ${label}.`);
    expect(sentenceFor("TOOL_CALL_DENIED", { toolName }, null, "seen")).toBe(`AMC refused a request to use ${label}.`);
  }
});

test("requests and refusals use the general sentence when the tool name is missing, empty, too long or not text", () => {
  for (const toolName of [undefined, "", "x".repeat(257), ["bash"], 42]) {
    expect(sentenceFor("tool/call", { toolName }, null, "seen")).toBe("An agent asked to use a tool.");
    expect(sentenceFor("TOOL_CALL_DENIED", { toolName }, null, "seen")).toBe("AMC refused an action.");
  }
});
