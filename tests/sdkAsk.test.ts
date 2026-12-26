import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ask, AMCNativeProtocolError, AMCNativeRefusedError, type AskQuestionOptions } from "../src/sdk/index.js";
import { STARTED_BY_AI } from "../src/utils/providerKeys.js";
import { askFolder, type Asked } from "./helpers/askFolder.js";

/**
 * `ask()` starts a program. Here a small one stands in its place: it notes how it was started and says what the real
 * command (`runAsk`, in this process, with an AI on 127.0.0.1) said before.
 */
const at = askFolder();
const PROGRAM = `import { readFileSync, writeFileSync } from "node:fs";
  const [file, ...args] = process.argv.slice(2), said = JSON.parse(readFileSync(file, "utf8"));
  const question = said.deaf ? "" : readFileSync(0, "utf8"), shape = args.find(one => one.startsWith("--shape="))?.slice(8);
  writeFileSync(file + ".asked", JSON.stringify({ args, question: question.length > 99 ? question.length : question, cwd: process.cwd(), shapeFile: shape, shape: shape && JSON.parse(readFileSync(shape, "utf8")), env: process.env }));
  process.stderr.write(said.errors); process.stdout.write(said.out); process.exitCode = said.code;`;
const program = (said: Pick<Asked, "out" | "errors" | "code"> & { readonly deaf?: boolean }): AskQuestionOptions => {
  const file = join(at.folder, "said.json"), cli = join(at.folder, "program.mjs");
  writeFileSync(file, JSON.stringify(said)); writeFileSync(cli, PROGRAM);
  return { workspace: at.folder, command: [process.execPath, cli, file] };
};
const asked = () => JSON.parse(readFileSync(join(at.folder, "said.json.asked"), "utf8")) as { args: string[]; question: string | number; cwd: string; shapeFile?: string; shape?: unknown; env: Record<string, string> };

describe("ask() in a program", () => {
  it("gives the answer, the AI and the record of the real command", async () => {
    at.ai.replies = ["Because the disk is full."];
    const said = await at.ask("Why did this fail?", { json: true });
    const got = await ask("Why did this fail?\n--json", { ...program(said), ai: "ollama/small", files: ["error.log"], stop: ["max-steps:2"] });
    expect(got).toMatchObject({ answer: "Because the disk is full.", ai: "ollama/small", ended: "complete", problem: null });
    expect(got.record).toMatch(/^[\w-]{36}$/);
    expect(got).not.toHaveProperty("value");
    expect(asked()).toMatchObject({ args: ["ask", "--json", "--ai=ollama/small", "--file=error.log", "--stop=max-steps:2", "--", "-"], question: "Why did this fail?\n--json", cwd: at.folder });
  });

  it("takes a shape as an object, and leaves no file of it behind", async () => {
    const shape = { type: "object", properties: { total: { type: "number" } }, required: ["total"], additionalProperties: false };
    writeFileSync(join(at.folder, "shape.json"), JSON.stringify(shape));
    at.ai.replies = [{ tool: "amc_output", input: { total: 3 } }];
    const got = await ask("How much?", { ...program(await at.ask("How much?", { json: true, shape: "shape.json" })), shape });
    expect(got.value).toEqual({ total: 3 });
    expect(JSON.parse(got.answer)).toEqual({ total: 3 });
    expect(asked().shape).toEqual(shape);
    expect(existsSync(asked().shapeFile!)).toBe(false);
  });

  it("throws the sentence of AMC when there is no answer", async () => {
    const nothing = await at.ask("What?", { json: true, ai: "" });
    await expect(ask("What?", program(nothing))).rejects.toThrow(/^AMC does not know which AI to ask\. See the ones you can use with: amc models list\. Then name one, for example: amc ask --ai /);
    at.ai.replies = [{ status: 401 }];
    const failed = await ask("What?", program(await at.ask("What?", { json: true }))).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(AMCNativeRefusedError);
    expect((failed as Error).message).toContain("did not accept your key");
    expect((failed as AMCNativeRefusedError).data).toEqual({ record: expect.stringMatching(/^[\w-]{36}$/) });
    await expect(ask("What?", program({ out: "words", errors: "secret words", code: 0 }))).rejects.toThrow(new AMCNativeProtocolError("AMC ended without an answer."));
  });

  it("gives what there is when a limit ends the answer, and says so", async () => {
    at.ai.replies = [{ cut: "One, two" }];
    const got = await ask("Count", program(await at.ask("Count", { json: true })));
    expect(got.answer).toBe("One, two");
    expect(got.problem).toMatch(/^The answer reached a limit and stops there\./);
  });

  it("sends 5 MB, and hears a refusal of a program that does not read them", async () => {
    const long = "x".repeat(5_000_000), answer = { out: JSON.stringify({ answer: "OK", record: null }), errors: "", code: 0 };
    expect((await ask(long, program(answer))).answer).toBe("OK");
    expect(asked().question).toBe(5_000_000);
    await expect(ask(long, program({ out: JSON.stringify({ answer: null, refusal: "This is too long." }), errors: "", code: 1, deaf: true }))).rejects.toThrow("This is too long.");
  });

  it("tells AMC that another assistant started it, and hands on no key unless it is asked to", async () => {
    const answer = program({ out: JSON.stringify({ answer: "OK" }), errors: "", code: 0 });
    vi.stubEnv("OPENAI_API_KEY", "made-up"); vi.stubEnv("SOME_OTHER_TOKEN", "made-up");
    await ask("What?", answer);
    expect(asked().env[STARTED_BY_AI] ?? "").toBe("");
    expect(Object.values(asked().env)).not.toContain("made-up");
    vi.stubEnv("CLAUDECODE", "1");
    await ask("What?", { ...answer, env: { [STARTED_BY_AI]: "" } });
    expect(asked().env[STARTED_BY_AI]).toBe("1");
    expect(asked().env).not.toHaveProperty("CLAUDECODE");
    await ask("What?", { ...answer, inheritEnv: true });
    expect(asked().env.OPENAI_API_KEY).toBe("made-up");
  });

  it("starts nothing for a wrong call", async () => {
    const options = program({ out: "", errors: "", code: 0 });
    for (const [question, more] of [[" ", {}], ["What?", { tools: "ask" }], ["What?", { ai: "" }], ["What?", { files: ["a\0b"] }], ["What?", { timeoutMs: 0 }]] as const) {
      await expect(ask(question, { ...options, ...more } as AskQuestionOptions)).rejects.toThrow(TypeError);
    }
    expect(existsSync(join(at.folder, "said.json.asked"))).toBe(false);
  });
});
