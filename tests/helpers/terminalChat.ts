/**
 * The terminal chat without a terminal and without an AI: a test says what the person types, and reads what each message
 * sent and what AMC said. The two mocks have to stand in the test file itself:
 *
 *   vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
 *   vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));
 */
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { NativeChatOptions, runNativeInteractiveSession } from "../../src/setup/nativeInteractiveSession.js";

export interface EarlyProgram { readonly argv: readonly string[]; killed: boolean; asked: boolean }

const seam = { terminal: null as EventEmitter | null, early: null as EarlyProgram[] | null, prompts: [] as string[], answers: [] as (string | null)[], commands: [] as string[][], questions: [] as string[], prints: (_words: readonly string[]): string | undefined => undefined, ends: (_words: readonly string[]): number | undefined => undefined };

/** What another AMC command prints when the chat starts it; undefined leaves the usual answer. It counts for one test. */
export function amcPrints(prints: (words: readonly string[]) => string | undefined): void { seam.prints = prints; }

/** With which code another AMC command ends; undefined is 0. It counts for one test. */
export function amcEnds(ends: (words: readonly string[]) => number | undefined): void { seam.ends = ends; }

/** From now on the chat may start a program before its question, for one test. The list says what became of each. */
export function earlyPrograms(): readonly EarlyProgram[] { return seam.early = []; }

export const typedLines = (original: typeof import("node:readline")): object => ({ ...original, createInterface: () => {
  const terminal = new EventEmitter();
  seam.terminal = terminal;
  return Object.assign(terminal, { close: () => { terminal.emit("close"); },
    question: (prompt: string, _options: unknown, answer: (line: string) => void) => { queueMicrotask(() => { seam.prompts.push(prompt); const next = seam.answers.shift(); if (next === null) terminal.emit("SIGINT"); else answer(next ?? "/exit"); }); } });
} });

/** Type a line before the stand-in sends the first answer. */
export function duringAnswer(line: string): void {
  amcPrints(argv => {
    if (argv.includes("run") && seam.questions.length === 1) seam.terminal?.emit("line", line);
    return undefined;
  });
}

/** Every AMC command that the chat starts ends well at once. A message to the AI is answered with "OK". */
export const silentAi = (original: typeof import("node:child_process")): object => ({ ...original, spawn: (_executable: string, argv: string[], { stdio, env }: { readonly stdio: readonly string[]; readonly env?: NodeJS.ProcessEnv }) => {
  const early: EarlyProgram | null = env?.AMC_CHAT_NEXT_RUN === "1" ? { argv, killed: false, asked: false } : null;
  if (early !== null) { if (seam.early === null) throw new Error("This chat starts no program before its question."); seam.early.push(early); }
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null,
    kill: () => { if (early !== null) early.killed = true; return true; } });
  let sent = "";
  if (early === null) seam.commands.push(argv);
  const sessionId = argv.includes("--session") ? argv[argv.indexOf("--session") + 1] : `session-${seam.commands.length}`;
  const end = (): void => {
    if (early !== null) { early.asked = true; seam.commands.push(argv); }
    if (argv.includes("run")) seam.questions.push(sent);
    child.stdout.end(seam.prints(argv) ?? JSON.stringify({ sessionId, driverStatus: "idle", assistantText: ["OK"], endings: [{ reason: "complete" }], validation: { status: "not-requested" } }));
    child.stderr.end();
    queueMicrotask(() => { child.emit("close", seam.ends(argv) ?? 0); });
  };
  child.stdin.on("data", (part: Buffer) => { sent += part.toString("utf8"); });
  if (stdio[0] === "ignore") setImmediate(end); else child.stdin.on("finish", end);
  return child;
} });

/** AMC asks questions only when a person sits at both ends. */
export function asTerminal(): void {
  const screen = (["stdin", "stdout"] as const).map(name => [process[name], Object.getOwnPropertyDescriptor(process[name], "isTTY")] as const);
  beforeEach(() => {
    for (const [stream] of screen) Object.defineProperty(stream, "isTTY", { configurable: true, value: true });
    vi.spyOn(process.stdout, "write").mockReturnValue(true); vi.spyOn(process.stderr, "write").mockReturnValue(true);
  });
  afterEach(() => { seam.terminal = null; seam.prints = () => undefined; seam.ends = () => undefined; seam.early = null; for (const [stream, before] of screen) if (before) Object.defineProperty(stream, "isTTY", before); else Reflect.deleteProperty(stream, "isTTY"); });
}

export interface Talk {
  /** The command line of each message to the AI. */
  readonly runs: readonly (readonly string[])[];
  /** What each message said. */
  readonly questions: readonly string[];
  readonly prompts: readonly string[];
  readonly lines: readonly string[];
  readonly said: string;
  readonly problems: readonly string[];
}

/** The person types these lines and leaves. */
export async function talk(run: typeof runNativeInteractiveSession, at: { readonly project: string; readonly home: string }, lines: readonly (string | null)[], more: Partial<NativeChatOptions>): Promise<Talk> {
  const said: string[] = [], problems: string[] = [];
  Object.assign(seam, { prompts: [], answers: [...lines, "/exit"], commands: [], questions: [] });
  await run({ workspace: at.project, agentId: "default", credentialsHome: at.home, credentialsFile: join(at.home, "credentials.yaml"), userEnvPath: join(at.home, "none.env"),
    env: { ANTHROPIC_API_KEY: "a-key-of-this-test", DEEPSEEK_API_KEY: "a-key-of-this-test" }, tools: "none", ...more },
  { log: line => { said.push(line); }, error: line => { problems.push(line); }, fail: () => { problems.push("failed"); } });
  return { prompts: seam.prompts, lines: said, runs: seam.commands.filter(argv => argv.includes("run")), questions: seam.questions, said: said.join(" "), problems };
}

/** The value of a flag in each message; undefined where the flag is absent. */
export function flagIn({ runs, said, problems }: Talk, flag: string): (string | undefined)[] {
  expect(problems, said).toEqual([]);
  return runs.map(argv => argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
}
