import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { registerToldCommands, toldInSession } from "../src/cli-told-commands.js";
import { told } from "../src/setup/chat-commands/told.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";
import { contextSnapshotBody, joinContextSections, renderPrompt, renderContextSections } from "../src/prompt/assembly/interpolate.js";
import {
  aboutYouContextPlugin,
  isMarkedFor,
  linesNamedIn,
  aboutYouPart,
  givenText,
  givenTexts,
  holdsAboutYou,
  textsIn
} from "../src/prompt/context/aboutYouContext.js";
import { compositionSource } from "../src/prompt/context/compositionProvenance.js";
import { organisationContext } from "../src/prompt/context/organisationContext.js";
import { unchangedLine } from "../src/prompt/context/unchangedParts.js";
import { filesIn, piecesOf } from "../src/prompt/told/snapshotPieces.js";
import { toldInTurn, withoutOwnersWords } from "../src/prompt/told/toldInTurn.js";
import { toldFileName, toldLines, toldMarkdown, toldSentences } from "../src/prompt/told/toldText.js";
import { sha256Hex } from "../src/utils/hash.js";

const source = vi.hoisted(() => ({
  events: vi.fn(),
  payload: vi.fn(),
  derive: vi.fn(),
  vault: vi.fn(),
  managed: vi.fn(),
  latest: vi.fn()
}));
vi.mock("../src/cli-session-list-commands.js", () => ({ openVaultForChats: async () => undefined, recordNamed: (_workspace: string, typed: string) => typed }));
vi.mock("../src/managed/managedPolicy.js", () => ({ loadManagedState: source.managed }));
vi.mock("../src/agent/compaction/summaryPrompt.js", () => ({ compactionSummaryRows: () => () => false }));
vi.mock("../src/llm/request/requestSources.js", () => ({ parseToolSchemas: () => [{ name: "read", description: "Read file" }] }));
vi.mock("../src/llm/request/deriveRequest.js", () => ({ deriveRecordedRequest: source.derive }));
vi.mock("../src/llm/providers/piAi/piAiAdapter.js", () => ({ piAiEncodersFromEvents: async () => null }));
vi.mock("../src/sdk/amcEvidence.js", () => ({ redactSdkText: (s: string) => s.replace("private token", "[hidden]") }));
vi.mock("../src/session/eventPayload.js", () => ({ readEventPayload: source.payload }));
vi.mock("../src/session/forkWords.js", () => ({
  messageCounter: () => {
    let n = 0;
    return ({ id }: { id: string }) => (id.startsWith("q") ? ++n : null);
  }
}));
vi.mock("../src/session/requestHeaderMeta.js", () => ({
  parseRequestHeaderMeta: () => ({
    providerId: "local",
    model: "demo",
    projectionCutoffEventId: "q2",
    systemPromptEventId: "system",
    toolSchemaEventId: "tools"
  })
}));
vi.mock("../src/session/sessionTypes.js", () => ({ extractEnvelope: (s: string) => JSON.parse(s) }));
vi.mock("../src/session/surfaceProjection.js", () => ({
  foldSurfaceEntries: (events: { id: string }[]) => events.map(({ id }) => ({ sourceEventId: id }))
}));
vi.mock("../src/skills/skillPrompt.js", () => ({ SKILL_CONTEXT_PREFIX: "skill:" }));
vi.mock("../src/studio/nativeTaskProjection.js", () => ({ authenticatedHistory: () => ({ events: source.events() }) }));
vi.mock("../src/studio/nativeTaskContext.js", () => ({ NATIVE_DEFAULT_SYSTEM_PROMPT: "Base prompt" }));
vi.mock("../src/prompt/answerStyles.js", () => ({ ANSWER_STYLES: { short: "Keep it short" } }));
vi.mock("../src/auth/authApi.js", () => ({ usersConfigPath: () => import.meta.filename }));
vi.mock("../src/fleet/paths.js", () => ({ resolveAgentId: () => "agent" }));
vi.mock("../src/session/latestSession.js", () => ({ resolveLatestSession: source.latest }));
vi.mock("../src/session/readNativeSessionEvents.js", () => ({ readNativeSessionEvents: source.events }));
vi.mock("../src/vault/operatorContext.js", () => ({ unlockSavedForReading: async () => undefined }));
vi.mock("../src/vault/vault.js", () => ({ vaultStatus: source.vault }));
vi.mock("../src/vault/vaultLockedError.js", () => ({ VAULT_UNLOCK_PATHS: "unlock first" }));

const chat = { sessionId: "chat", agentId: "agent" };
const root = process.env.AMC_HOME!;
const row = (id: string, event_type: string, text: string, meta: Record<string, unknown> = {}) => ({
  id,
  event_type,
  text,
  ts: 0,
  payload_sha256: sha256Hex(text),
  meta_json: JSON.stringify({ turn: 2, agentId: "agent", ...meta })
});
const list = (phase: string, meta: Record<string, unknown>) =>
  row(phase, "audit", "", { kind: "native-composition-provenance", step: 1, phase, ...meta });
const file =
  "Instructions from AGENTS.md (project scope; sha256 " +
  "a".repeat(64) +
  "):\n\n[amc: file AGENTS.md 123456abcdef; data]\nUse tests\n[amc: end of file AGENTS.md 123456abcdef]";
const person = aboutYouPart([
  { kind: "text", id: "123", text: "Use metric\nunits" },
  { kind: "way", id: "456", text: "Plain words" },
  { kind: "fact", id: "789", text: "I teach" }
]);
const mission = { name: "context:mission", text: "Read notes\n\nReview them" };
function record() {
  const persona = "Base prompt\n\nAgent wording\n\nKeep it short";
  const parts = [
    { name: "context:workspace-instructions", text: "Workspace instructions follow.\n\n" + file },
    { name: "context:about-you", text: person },
    { name: "context:operator-skill", text: "# Skill: math\nCalculate" },
    { name: mission.name, text: unchangedLine(mission) },
    { name: "context:agent-rules", text: "Review the names of the stations" },
    { name: "context:time", text: "Time sampled while preparing turn 2" }
  ];
  return [
    row("system", "system/prompt", "Harness\n\n" + persona),
    list("compose", {
      sources: [compositionSource("prompt", "harness:base", "Harness"), compositionSource("prompt", "deployment:persona", persona)]
    }),
    row("tools", "tools", "read"),
    row("q1", "user/message", "first", { turn: 1 }),
    row("past", "user/message", joinContextSections([mission]), { turn: 1, step: 1 }),
    list("context", { turn: 1, sources: [compositionSource("context", mission.name, mission.text)] }),
    list("context-delivery", { turn: 1, contextEventId: "past" }),
    row("summary", "loop/compact", "notes"),
    row("pic", "user/attachment", "image"),
    row("q2", "user/message", "show ``` with private token"),
    list("context", { sources: parts.map(({ name, text }) => compositionSource("context", name, text)) }),
    row("snapshot", "user/message", joinContextSections(parts)),
    list("context-delivery", { contextEventId: "snapshot" }),
    row("h", "request/header", ""),
    row("result", "tool/result", "done"),
    row("extra", "user/message", "[amc: added]", { step: 2 }),
    row("h2", "request/header", ""),
    row("late", "user/message", "not sent")
  ];
}
const exit = process.exitCode;
beforeEach(() => {
  source.events.mockReturnValue(record());
  source.payload.mockImplementation((_: string, event: { text: string }) => ({ status: "ok", bytes: Buffer.from(event.text) }));
  source.derive.mockReturnValue({ status: "reconstructed" });
  source.vault.mockReturnValue({ unlocked: true, exists: true });
  source.latest.mockReturnValue({ ok: true, session: chat });
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = exit;
});

test("the record names the original writer and row, including a part unchanged since the first question", async () => {
  const one = await toldInSession(root, "chat");
  expect(one).toMatchObject({ message: 2, requests: 2, results: 1, check: "same", before: { questions: 1, files: 1 } });
  expect(one.parts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "file", title: "AGENTS.md", text: file }),
      expect.objectContaining({ kind: "style", text: "Keep it short" }),
      expect.objectContaining({ kind: "instruction", text: mission.text, since: 1, row: expect.objectContaining({ id: "past" }) }),
      expect.objectContaining({ kind: "skill", title: "Skill: math" }),
      expect.objectContaining({ kind: "tools", text: "read: Read file" }),
      expect.objectContaining({ kind: "summary", text: "notes" }),
      expect.objectContaining({ kind: "added", step: 2 }),
      expect.objectContaining({ kind: "question", hidden: true, text: "show ``` with [hidden]" })
    ])
  );
  const md = toldMarkdown(one);
  expect(md).toMatch(/since your first question/);
  expect(md).toContain("````text\nshow ```");
  expect(md).not.toMatch(/private token|not sent/);
  expect(toldFileName(one)).toBe("told-question-2-1970-01-01.md");
  expect(toldLines(one, false).join(" ")).not.toContain("Use tests");
  expect(toldLines(one, true).join(" ")).toContain("Use tests");
  const limited = withoutOwnersWords(one);
  expect(toldMarkdown(limited)).not.toMatch(/Use tests|Agent wording|Calculate/);
  expect(limited.parts.find((p) => p.kind === "file")).toMatchObject({ missing: "owner-only", text: null });
  expect(one.parts.find((p) => p.kind === "file")?.text).toBe(file);
});

test("deleted words and a different request are reported separately", async () => {
  source.payload.mockImplementation((_: string, e: { id: string; text: string }) =>
    e.id === "snapshot" ? { status: "pruned" } : { status: "ok", bytes: Buffer.from(e.text) }
  );
  source.derive.mockReturnValue({ status: "payload-pruned" });
  const one = await toldInSession(root, "chat", 2);
  expect(one.parts.find((p) => p.kind === "file")).toMatchObject({ text: null, length: null, missing: "deleted" });
  expect(toldMarkdown(one)).toContain("words were deleted");
  expect(toldSentences({ ...one, check: "different" }).join(" ")).toContain("not the same");
  expect(toldSentences({ ...one, parts: [], requests: 1 }).join(" ")).toContain("Older words");
  expect(toldSentences({ ...one, parts: [], check: "unknown" }).join(" ")).toContain("nothing checked");
});

test("missing, copied and unanswered questions give distinct directions", async () => {
  source.events.mockReturnValueOnce([]);
  await expect(toldInSession(root, "chat")).rejects.toThrow("does not find");
  await expect(toldInTurn(root, chat, 3)).rejects.toMatchObject({ statusCode: 404 });
  source.events.mockReturnValue([row("q1", "user/message", "copy", { turn: null })]);
  await expect(toldInSession(root, "chat")).rejects.toThrow("older chat");
  source.events.mockReturnValue([row("q1", "user/message", "hello")]);
  await expect(toldInSession(root, "chat")).rejects.toThrow("no AI");
});

test("an unreadable payload stops the report and a locked account hides owner words", async () => {
  source.vault.mockReturnValue({ exists: true, unlocked: false });
  expect(toldMarkdown(await toldInSession(root, "chat"))).not.toContain("Use tests");
  source.payload.mockReturnValue({ status: "ok", bytes: Buffer.from("different") });
  await expect(toldInSession(root, "chat")).rejects.toThrow("vault is locked");
  await expect(toldInTurn(root, chat)).rejects.toMatchObject({ code: "CHAT_UNREADABLE" });
});

test("terminal preview gives the exact command for words and refuses invalid numbers", async () => {
  const lines: string[] = [],
    log = (s: string): void => {
      lines.push(s);
    };
  const view = { ...chat, workspace: root, say: log, log } as ChatCommandView;
  await told.run(" 2 ", view);
  expect(lines.join(" ")).toContain("The job and the rules of this agent");
  expect(lines.join(" ")).not.toContain("Review the names of the stations");
  expect(lines.at(-1)).toContain("amc told chat --turn 2 --words");
  expect(lines.join(" ")).not.toContain("Use tests");
  for (const value of ["0", "-1", "two", "1000000"]) await expect(told.run(value, view)).rejects.toThrow("number");
});

test("told supports newest chat, words, JSON and exclusive Markdown export", async () => {
  const output = vi.spyOn(console, "log").mockImplementation(() => undefined),
    error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const run = async (...args: string[]) => {
    const program = new Command();
    registerToldCommands(program);
    await program.parseAsync(["told", ...args], { from: "user" });
  };
  await run();
  expect(output).toHaveBeenLastCalledWith(expect.stringContaining("--turn 2 --words"));
  await run("chat", "--turn", "2", "--words");
  expect(output).toHaveBeenCalledWith(expect.stringContaining("Use tests"));
  await run("chat", "--json");
  expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toMatchObject({ message: 2, check: "same" });
  const path = join(root, "answer.md");
  await run("chat", "--out", path);
  expect(readFileSync(path, "utf8")).toContain("How to check this");
  expect(error).toHaveBeenCalledWith(expect.stringContaining("about you"));
  writeFileSync(path, "keep");
  await run("chat", "--out", path);
  expect(process.exitCode).toBe(1);
  expect(readFileSync(path, "utf8")).toBe("keep");
  expect(error).toHaveBeenLastCalledWith(expect.stringContaining("already"));
});

test("partial files and unmatched context stay visible without a guessed writer", () => {
  expect(filesIn(file.slice(0, -1)).files).toEqual([]);
  expect(filesIn(file).files[0]?.words).toBe("Use tests");
  const sources = ["x", "y", "context:time"].map((id) => compositionSource("context", id, "old"));
  expect(piecesOf("new\n\nTime sampled while preparing turn 1", sources)).toEqual([
    { name: null, text: "new", names: ["x", "y"] },
    { name: "context:time", text: "Time sampled while preparing turn 1" }
  ]);
  expect(contextSnapshotBody("plain")).toBe("plain");
});

test("only a full snapshot gives personal text, with its original line breaks", () => {
  const snapshot = joinContextSections([{ name: "personal", text: person }]);
  expect(contextSnapshotBody(snapshot)).toBe(person);
  expect(givenText(snapshot, "123")).toBe("Use metric\nunits");
  expect(givenTexts(snapshot, 1)).toEqual(["I teach"]);
  expect(givenTexts(snapshot, 2)).toBeNull();
  expect(givenText(person, "123")).toBeNull();
  const short = joinContextSections([{ name: "personal", text: textsIn(person)[0]!.line }]);
  expect(holdsAboutYou(short)).toBe(true);
  expect(givenText(short, "123")).toBeNull();
  expect(holdsAboutYou(person)).toBe(false);
});

test("organisation instructions are quoted line by line and stop on expiry", async () => {
  source.managed
    .mockReturnValueOnce({ state: "none" })
    .mockReturnValue({ state: "active", policy: { floor: { person: { textForEveryAi: "one\n# two" } } } });
  expect(organisationContext()).toEqual([]);
  const plugin = organisationContext()[0]!,
    input = { turn: 1, step: 1 };
  expect(await plugin.collect(input)).toContain("\n> one\n> # two");
  source.managed.mockReturnValue({ state: "expired" });
  expect(await plugin.collect(input)).toBe("");
});

test("only the person's chat gets the latest lines and their record never quotes the words", async () => {
  const line = { id: "a".repeat(32), kind: "fact", text: "I teach" };
  const lines = vi.fn().mockReturnValueOnce([line]).mockReturnValue([]);
  const plugin = aboutYouContextPlugin({ person: "pat", sessionId: "chat", lines });
  const input = { sessionId: "chat", turn: 1, step: 1, signal: new AbortController().signal };
  expect(await plugin.collect({ ...input, sessionId: "helper" })).toBe("");
  expect(await plugin.collect({ ...input, step: 2 })).toBe("");
  expect(lines).not.toHaveBeenCalled();
  expect(await plugin.collect(input)).toContain(line.text);
  const record = { kind: "native-composition-provenance", sources: plugin.sources!() };
  expect(JSON.stringify(record)).not.toContain(line.text);
  expect(isMarkedFor(record, "pat", "chat")).toBe(true);
  expect(isMarkedFor(record, "pat", "other")).toBe(false);
  expect(linesNamedIn(record)).toEqual([{ id: line.id, kind: "fact" }]);
  expect(await plugin.collect({ ...input, turn: 2 })).toBe("");
  expect(linesNamedIn({ ...record, sources: plugin.sources!() })).toEqual([]);
});

test("literal instructions keep placeholders and empty context produces no heading", () => {
  const data = [{ name: "file", text: "Example {{name}}", literal: true }];
  const assembly = { sections: data, contexts: data, variables: { name: "private" } };
  expect(renderPrompt(assembly)).toBe("Example {{name}}");
  expect(renderContextSections(assembly)).toEqual(data);
  expect(joinContextSections([])).toBe("");
});
