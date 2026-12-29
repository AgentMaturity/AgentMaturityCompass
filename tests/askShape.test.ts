import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import YAML from "yaml";
import { budgetsPath, loadBudgetsConfig, signBudgetsConfig } from "../src/budgets/budgets.js";
import { openLedger, verifyLedgerIntegrity } from "../src/ledger/ledger.js";
import { sha256Hex } from "../src/utils/hash.js";
import { openKeptFolder } from "../src/vault/keptFolder.js";
import { asNewProcess, askFolder, lockedAskStore, type Asked, type Reply } from "./helpers/askFolder.js";
import { installLayer, layer, newLayerDir, removeLayer } from "./helpers/managedLayer.js";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const SCHEMA = { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: { number: { type: "string" }, total: { type: "number" } }, required: ["number", "total"], additionalProperties: false };
const RIGHT = { number: "A-17", total: 12.5 };
const filled = (input: Record<string, unknown>): Reply => ({ tool: "amc_output", input });

describe("amc ask --shape", () => {
  const others: string[] = [];
  beforeEach(() => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-shape-person-")));
    others.push(home);
    vi.stubEnv("AMC_HOME", home);
  });
  const here = askFolder();
  afterEach(() => { removeLayer(); for (const folder of others.splice(0)) rmSync(folder, { recursive: true, force: true }); });
  const file = (schema: unknown, name = "invoice.json"): string => { writeFileSync(join(here.folder, name), typeof schema === "string" ? schema : JSON.stringify(schema)); return name; };
  const ask = (replies: Reply[], more: Parameters<typeof here.ask>[1] = {}): Promise<Asked> => {
    here.ai.replies = replies;
    return here.ask("Take out the number and the total", { shape: more.shape ?? file(SCHEMA), pipe: "Invoice A-17, total 12.50", ...more });
  };
  const rows = (): { readonly type: string; readonly session: string; readonly meta: Record<string, unknown> }[] => {
    const ledger = openLedger(here.folder);
    try { return ledger.getAllEvents().map(row => ({ type: row.event_type, session: row.session_id, meta: JSON.parse(row.meta_json) as Record<string, unknown> })); } finally { ledger.close(); }
  };
  const noted = (type: string): Record<string, unknown>[] => rows().filter(row => row.meta.auditType === type).map(row => row.meta);

  it("ask --shape with a locked store can use a key from the environment", async () => {
    const credential = await lockedAskStore(here.folder);
    const stopped = await ask([], { credential });
    expect(stopped.errors).toContain("cannot open the keys");
    expect(here.ai.sent).toEqual([]);
    vi.stubEnv(credential, "this-folder-sentinel");
    const answer = await ask([filled(RIGHT)], { credential });
    expect(JSON.parse(answer.out)).toEqual(RIGHT);
    expect(answer.errors).not.toContain("sentinel");
    expect(here.ai.sent).toHaveLength(1);
  });

  it("prints only the object, and the record holds the fingerprint of the shape and the result", async () => {
    const { out, errors, code, record } = await ask([filled(RIGHT)]);
    expect(errors).toMatch(/^Less than 1 KB came through the pipe\.\nRecord [0-9a-f]{8}, Ollama/);
    expect(JSON.parse(out)).toEqual(RIGHT);
    expect(out.trim().split("\n")).toHaveLength(1);
    expect(code).toBe(0);
    expect(here.ai.sent).toHaveLength(1);
    const [sent] = here.ai.sent;
    expect(sent!.tools).toHaveLength(1);
    expect(JSON.stringify(sent!.tools)).not.toContain("$schema");
    expect(sent!.messages.filter(message => message.role === "user" && message.content.includes("Invoice A-17, total 12.50"))).toHaveLength(1);
    expect(noted("ANSWER_SHAPE")).toEqual([expect.objectContaining({ shape: "invoice.json", shapeSha256: sha256Hex(JSON.stringify(SCHEMA)) })]);
    expect(noted("ANSWER_SHAPE_RESULT")).toEqual([expect.objectContaining({ fits: true, requests: 1, answerSha256: sha256Hex(JSON.stringify(RIGHT)) })]);
    expect(noted("NOBODY_AT_TERMINAL")).toHaveLength(1);
    expect(rows().filter(row => row.session === record).map(row => row.type)).toContain("tool/result");
    expect((await verifyLedgerIntegrity(here.folder)).errors).toEqual([]);
  });

  it("marks a single question from a terminal in its own record", async () => {
    here.person(true);
    const { code, errors, record } = await ask([filled(RIGHT)]);
    expect(code, errors).toBe(0);
    expect(rows().filter(row => row.session === record && row.meta.auditType === "ONE_QUESTION")).toHaveLength(1);
    expect(noted("NOBODY_AT_TERMINAL")).toEqual([]);
  });

  it("asks once more after a wrong shape, and after words instead of an object", async () => {
    for (const first of [filled({ number: 17 }), "The number is A-17."] satisfies Reply[]) {
      here.ai.sent.length = 0;
      const { out, code } = await ask([first, filled(RIGHT)]);
      expect(JSON.parse(out)).toEqual(RIGHT);
      expect(code).toBe(0);
      expect(here.ai.sent).toHaveLength(2);
    }
    expect(noted("ANSWER_SHAPE_RESULT").map(row => row.requests)).toEqual([2, 2]);
    expect((await verifyLedgerIntegrity(here.folder)).errors).toEqual([]);
    expect(noted("automatic-schema-retry")).toHaveLength(1);
  });

  it("prints nothing after two wrong answers, and never asks a third time", async () => {
    for (const replies of [[filled({ number: 1 }), filled({}), filled(RIGHT)], ["One.", "Two.", filled(RIGHT)], ["One.", filled({}), filled(RIGHT)], [filled({}), "Two.", filled(RIGHT)]]) {
      here.ai.sent.length = 0;
      const { out, errors, code } = await ask(replies);
      expect(out).toBe("");
      expect(code).toBe(1);
      expect(errors).toMatch(/The AI answered twice, and both answers had the wrong shape\. AMC printed nothing\. Both are in record [0-9a-f]{8}\./);
      expect(here.ai.sent).toHaveLength(2);
    }
    const { out } = await ask([filled({}), filled({})], { json: true });
    expect(JSON.parse(out)).toMatchObject({ answer: null, exitCode: 1, record: expect.any(String), refusal: expect.stringContaining("wrong shape") });
  });

  it("--json holds the object as the answer", async () => {
    expect(JSON.parse((await ask([filled(RIGHT)], { json: true })).out)).toMatchObject({ answer: RIGHT, ended: "complete", exitCode: 0, usage: expect.any(Object) });
  });

  it("refuses a file that is no shape before it asks anything", async () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "amc-shape-")));
    others.push(outside);
    mkdirSync(join(here.folder, "folder"));
    const WEB = "A shape is read from a file on this computer, not from a web address.";
    for (const [shape, why] of [
      [file({ type: "array" }), "The file invoice.json must describe an object, so it needs \"type\": \"object\"."],
      [file("[]", "list.json"), "The file list.json must describe an object"],
      [file("{", "half.json"), "The file half.json holds no JSON."],
      [file({ type: "object", properties: { a: { type: "bad" } } }, "wrong.json"), "its JSON schema has a mistake"],
      ["https://example.com/invoice.json", WEB],
      [file({ type: "object", properties: { a: { $ref: `${here.ai.url}/part.json` } } }, "web.json"), WEB],
      [file({ type: "object", properties: { a: { $ref: "part.json" } } }, "two.json"), "A shape is one file."],
      ["missing.json", "AMC cannot read the file missing.json."],
      ["folder", "AMC cannot read the file folder."]
    ] as const) {
      const { out, errors, code } = await ask([], { shape });
      expect(errors).toContain(why);
      expect([out, code]).toEqual(["", 1]);
    }
    expect(here.ai.sent).toEqual([]);
    expect(noted("ANSWER_SHAPE")).toEqual([]);
  });

  it("does not record the place of a file outside the folder", async () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "amc-shape-")));
    others.push(outside);
    writeFileSync(join(outside, "private-name.json"), JSON.stringify(SCHEMA));
    expect((await ask([filled(RIGHT)], { shape: join(outside, "private-name.json") })).code).toBe(0);
    expect(noted("ANSWER_SHAPE")[0]).not.toHaveProperty("shape");
    expect(JSON.stringify(rows())).not.toContain("private-name");
  });

  it("keeps the place out of the record when AMC goes from the home folder to its own folder", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-shape-home-")));
    others.push(home); mkdirSync(join(home, "Documents"));
    vi.stubEnv("HOME", home); vi.stubEnv("AMC_HOME", undefined); vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", undefined);
    process.chdir(home); here.person(true);
    writeFileSync(join(home, "private-name.json"), JSON.stringify(SCHEMA));
    const { code } = await ask([filled(RIGHT)], { shape: "private-name.json" });
    expect(code).toBe(0);
    expect(realpathSync(process.cwd())).toBe(join(home, "AMC"));
    const ledger = openLedger(process.cwd());
    try {
      const kept = ledger.getAllEvents().map(row => row.meta_json);
      expect(kept.some(row => row.includes("\"ANSWER_SHAPE\""))).toBe(true);
      expect(kept.join("\n")).not.toContain("private-name");
    } finally { ledger.close(); }
  });

  it("names the switches that do not go along", async () => {
    for (const [more, why] of [
      [{ tools: "read" }, "A question with a shape uses no tools. Leave out --tools."],
      [{ continue: true }, "A question with a shape starts a record of its own. Leave out --continue and --from."],
      [{ from: "1f2e" }, "A question with a shape starts a record of its own. Leave out --continue and --from."],
      [{ events: true }, "A question with a shape prints one object at the end. Leave out --events."],
      [{ stop: ["max-cost-usd:1"] }, "A question with a shape asks the AI at most twice. Leave out --stop."],
      [{ ai: "stub", baseUrl: undefined }, "This AI cannot fill in a shape through AMC. Choose another one with --ai."]
    ] as const) expect((await ask([], { ai: "ollama/small", ...more } as Parameters<typeof here.ask>[1])).errors).toContain(why);
    expect(here.ai.sent).toEqual([]);
  });

  it("stops at a budget that is used up", async () => {
    openKeptFolder(here.folder);
    const config = loadBudgetsConfig(here.folder);
    config.budgets.perAgent.default!.daily.maxLlmRequests = 1;
    writeFileSync(budgetsPath(here.folder), YAML.stringify(config));
    signBudgetsConfig(here.folder);
    asNewProcess(here.folder);
    const { out, errors, code } = await ask([filled({}), filled(RIGHT)]);
    expect([out, code]).toEqual(["", 1]);
    expect(errors).toContain("A limit that was set for this agent is reached");
    expect(here.ai.sent).toHaveLength(1);
  });

  it("does not ask an AI that the organisation did not allow", async () => {
    installLayer({ models: { allow: [{ provider: "anthropic", origins: ["https://api.anthropic.com"], models: ["claude-*"] }] } });
    const { out, errors, code } = await ask([filled(RIGHT)]);
    expect([out, code]).toEqual(["", 1]);
    expect(errors).toContain("Your organisation does not allow this AI, so AMC sent nothing.");
    expect(here.ai.sent).toEqual([]);
  });

  it("directs the person to Hooks when the personal file needs review", async () => {
    const directory = join(process.env.AMC_HOME!, "hooks", ".amc");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "hooks.json"), JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: ["/bin/true"] }] }] } }));
    const { out, errors, code } = await ask([filled(RIGHT)]);
    expect([out, code, here.ai.sent]).toEqual(["", 1, []]);
    expect(errors).toContain("The checks of this folder or yours for all folders are new or changed");
    expect(errors).toContain("page Hooks");
  });

  it("a hook that refuses questions refuses this one too", async () => {
    if (layer.dir === null) newLayerDir();
    const guard = join(dirname(layer.dir!), "guard");
    writeFileSync(guard, "#!/bin/sh\ncat >/dev/null; echo 'no' >&2; exit 2\n");
    chmodSync(guard, 0o755);
    installLayer({ requiredHooks: { UserPromptSubmit: [{ command: guard }] } });
    const { out, errors, code } = await ask([filled(RIGHT)]);
    expect([out, code]).toEqual(["", 1]);
    expect(errors).toContain("A check of this folder, one of yours for all folders or one of your organisation refused this question, so AMC sent nothing.");
    expect(here.ai.sent).toEqual([]);
  });

  it.each(["plain", "fenced", "after a wrong call"])("accepts a complete object in the answer (%s)", async how => {
    const json = JSON.stringify(RIGHT);
    const replies = how === "after a wrong call" ? [filled({ number: 1 }), json] : [how === "plain" ? json : "```json\n" + json + "\n```"];
    const { code, out, errors } = await ask([...replies]);
    expect(code, errors).toBe(0);
    expect(JSON.parse(out)).toEqual(RIGHT);
    expect(here.ai.sent).toHaveLength(replies.length);
    expect(noted("ANSWER_SHAPE_RESULT")).toMatchObject([{ requests: replies.length }]);
  });

  it("a retry with words before its object leaves the output empty", async () => {
    const { code, out } = await ask([filled({}), "Here is the invoice:\n" + JSON.stringify(RIGHT)]);
    expect([code, out]).toEqual([1, ""]);
    expect(here.ai.sent).toHaveLength(2);
    expect(noted("ANSWER_SHAPE_RESULT")).toMatchObject([{ fits: false, requests: 2 }]);
  });

  it("two output calls in one answer leave the output empty", async () => {
    const { code, out } = await ask([{ tool: "amc_output", input: RIGHT, twice: true }]);
    expect([code, out]).toEqual([1, ""]);
    expect(noted("ANSWER_SHAPE_RESULT")).toMatchObject([{ fits: false }]);
  });

  it("a script gets one JSON refusal, a message on the error output and exit code one", async () => {
    const { Command } = await import("commander");
    const { registerAutomationCommands } = await import("../src/cli-automation-commands.js");
    const program = new Command().exitOverride(), setup = vi.fn();
    registerAutomationCommands(program, setup);
    const proxy = vi.spyOn(await import("../src/cli/throughProxy.js"), "ranThroughProxy").mockReturnValue(false);
    const code = process.exitCode, out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await program.parseAsync(["ask", "--json", "--shape", file(SCHEMA), "--tools", "read", "Count"], { from: "user" });
      const refusal = "A question with a shape uses no tools. Leave out --tools.";
      expect(process.exitCode).toBe(1);
      expect(out).toHaveBeenCalledOnce();
      expect(JSON.parse(String(out.mock.calls[0]![0]))).toMatchObject({ answer: null, record: null, exitCode: 1, refusal });
      expect(errors).toHaveBeenCalledExactlyOnceWith(refusal);
      expect(setup).not.toHaveBeenCalled();
      expect(here.ai.sent).toEqual([]);
    } finally {
      out.mockRestore();
      errors.mockRestore();
      proxy.mockRestore();
      process.exitCode = code;
    }
  });
});
