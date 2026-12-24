/** `ask()`: one question from a program, answered by `amc ask` of the same installation, with the same rules and the same signed record. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeChildEnv, STARTED_BY_AI } from "../utils/providerKeys.js";
import { agentMarker } from "../vault/operatorContext.js";
import { AMCNativeInputError, AMCNativeProtocolError, AMCNativeRefusedError } from "./nativeAgentErrors.js";
import { runPinnedCli } from "./nativeCli.js";
import { object, type JsonObject } from "./nativeWire.js";

export interface AskQuestionOptions {
  /** The folder where AMC works. It keeps the record. Usually the folder of this process. */
  readonly workspace?: string;
  /** Company and model, for example `ollama/llama3.2`. */
  readonly ai?: string;
  /** A JSON schema that describes an object, or the name of a file with one. `value` holds the answer then. */
  readonly shape?: string | Readonly<Record<string, unknown>>;
  /** Text files and pictures of the folder that go along. */
  readonly files?: readonly string[];
  readonly images?: readonly string[];
  /** `read` lets the AI read the files of the folder. A program cannot say yes, so nothing is changed. */
  readonly tools?: "none" | "read";
  /** Limits, for example `max-cost-usd:0.50`. */
  readonly stop?: readonly string[];
  /** The record whose words the AI gets as well. AMC goes on in a copy. */
  readonly from?: string;
  /** The address of your own AI server. */
  readonly baseUrl?: string;
  /** The name of the key, never the key. */
  readonly credential?: string;
  /** After this time AMC is stopped at once. Usually ten minutes. */
  readonly timeoutMs?: number;
  /** Set in the program that AMC runs in, beside AMC's own settings. */
  readonly env?: NodeJS.ProcessEnv;
  /** `true` hands on the whole environment of this process, also keys that stand in it. */
  readonly inheritEnv?: boolean;
  /** Another AMC than the one of this package. */
  readonly command?: readonly [string, ...string[]];
}

export interface AskQuestionResult {
  /** The words of the AI. With a shape, the object as JSON. */
  readonly answer: string;
  /** With a shape: the object, which AMC checked against it. */
  readonly value?: Readonly<Record<string, unknown>>;
  readonly ai: string | null;
  /** The signed record of this answer, for `amc agent-loop verify`. */
  readonly record: string | null;
  readonly ended: string | null;
  /** Why the answer is not whole, in one sentence. null when it is. */
  readonly problem: string | null;
  readonly usage: unknown;
}

const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "" && !value.includes("\0");
const lastLine = (said: string): string | undefined => said.trim().split("\n").at(-1)?.trim() || undefined;
/** The end codes with an answer: whole, cut at a limit, and whole with a step that was refused. */
const ANSWERED = [0, 4, 6];

function flags(options: AskQuestionOptions, shape: string | undefined): string[] {
  const list = (flag: string, values: readonly string[] | undefined): [string, unknown][] => (values ?? []).map(value => [flag, value]);
  const given: [string, unknown][] = [["--ai", options.ai], ["--shape", shape], ...list("--file", options.files), ...list("--image", options.images), ["--tools", options.tools],
    ...list("--stop", options.stop), ["--from", options.from], ["--base-url", options.baseUrl], ["--credential", options.credential]];
  return given.filter(([, value]) => value !== undefined).map(([flag, value]) => {
    if (!text(value)) throw new AMCNativeInputError(`Give ${flag.slice(2)} as text.`);
    return `${flag}=${value}`; // So a value can never be read as another option.
  });
}

/** Asks one question and gives back the answer. Throws `AMCNativeRefusedError` with AMC's own sentence when there is none. */
export async function ask(question: string, options: AskQuestionOptions = {}): Promise<AskQuestionResult> {
  if (!text(question)) throw new AMCNativeInputError("Give the question as text.");
  if (options.tools !== undefined && options.tools !== "none" && options.tools !== "read") throw new AMCNativeInputError("Choose none or read for tools. A program cannot say yes.");
  const timeoutMs = options.timeoutMs ?? 600_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) throw new AMCNativeInputError("Give timeoutMs as a whole number of milliseconds.");
  const { shape } = options;
  const own = shape !== undefined && typeof shape !== "string" ? mkdtempSync(join(tmpdir(), "amc-shape-")) : null;
  try {
    const file = own === null ? shape as string | undefined : join(own, "shape.json");
    if (own !== null) writeFileSync(file!, JSON.stringify(shape), { mode: 0o600 });
    const env = { ...runtimeChildEnv(process.env, options.inheritEnv === true), ...options.env };
    // The marks of another assistant do not go along by themselves, and AMC keeps the key of the folder closed for one.
    if (agentMarker() !== null) env[STARTED_BY_AI] = "1";
    const run = await runPinnedCli({ command: options.command ?? [process.execPath, fileURLToPath(new URL("../cli.js", import.meta.url))], cwd: resolve(options.workspace ?? "."), env, timeoutMs },
      ["ask", "--json", ...flags(options, file), "--", "-"], "amc ask", true, question);
    return answerOf(run);
  } finally { if (own !== null) rmSync(own, { recursive: true, force: true }); }
}

function answerOf({ code, stdout, stderr }: { readonly code: number | null; readonly stdout: string; readonly stderr: string }): AskQuestionResult {
  let said: JsonObject | null = null;
  try { const read: unknown = JSON.parse(stdout); if (object(read)) said = read; } catch { /* The next line says it. */ }
  if (said === null) throw new AMCNativeProtocolError("AMC ended without an answer.");
  const name = (value: unknown): string | null => typeof value === "string" ? value : null;
  const record = name(said.record), { answer } = said;
  if (typeof said.refusal === "string" || !ANSWERED.includes(code ?? -1) || !(typeof answer === "string" || object(answer))) {
    throw new AMCNativeRefusedError(code ?? -1, name(said.refusal) ?? lastLine(stderr) ?? "AMC ended without an answer.", { record });
  }
  return { answer: typeof answer === "string" ? answer : JSON.stringify(answer), ...(object(answer) ? { value: answer } : {}), ai: name(said.ai), record, ended: name(said.ended),
    problem: code === 0 ? null : lastLine(stderr) ?? null, usage: said.usage ?? null };
}
