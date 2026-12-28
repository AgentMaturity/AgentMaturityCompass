import { randomUUID } from "node:crypto";
import { TERMINAL_CONTROLS } from "../../utils/terminalEscape.js";
import { join } from "node:path";
import { z } from "zod";
import { staysClosed } from "../../rules/commandsWanted.js";
import { defineTool } from "../toolRegistry.js";
import type { ToolDefinition } from "../toolTypes.js";
import { onlySimulated, receiptedBody, type NativeReceiptRecorder } from "./nativeToolBreadth/nativeReceipt.js";
import { NativeToolRefusal } from "./nativeToolBreadth/originPolicy.js";
import {
  recordDigest,
  sessionRecordDir,
  sessionIdResolver,
  signRecord,
  verifyRecord,
  writeSignedRecord,
  type SessionIdSource
} from "./nativeToolBreadth/signedSessionRecords.js";
import { writeFileAtomic } from "../../utils/fs.js";

/**
 * `ask_user` — pause the loop on a human, never answer for one (AMC-1549).
 *
 * The body awaits a composition-supplied `answerer` (CLI prompt, Studio
 * inbox). While it waits the turn is blocked on this call; that IS the pause.
 * The tool returns answer text ONLY when the answerer hands back a record that
 *   - is signed with the workspace AUDITOR key (the approvals role, not the
 *     monitor key the agent process signs its own records with),
 *   - names this question's id, digest and session, and
 *   - answers every question it asked, one selection unless multiSelect, and
 *     only offered choices unless allowOther.
 * No answerer, a null answer, a thrown or timed-out answerer, or any record
 * that fails those checks is a failed call whose output carries no answer.
 * There is no default answerer and no code path that synthesizes one.
 *
 * RECEIPT. Every call leaves one `NATIVE_ASK_USER` ledger row: on an answer,
 * the question id and the question and answer digests (never the answer
 * text), written before the answer is returned; otherwise the refusal.
 *
 * BOUNDARY. A valid signature proves the answer passed through a holder of
 * this workspace's auditor key — the same trust the approvals store rests on.
 * It does not identify which human; `answeredBy` is the answering surface's
 * claim, recorded, not verified.
 */

/** A person may be away for a day. Esc, Ctrl+C and the end of the chat stop the wait at once. */
const DEFAULT_TIMEOUT_MS = 24 * 60 * 60_000;
const MAX_ANSWER_CHARS = 10_000;

const MAX_QUESTIONS = 4;

// Kept importable from here for existing callers; the definition lives in a shared util the CLI also uses.
export { escapeTerminalControls } from "../../utils/terminalEscape.js";

// A question is shown to a person on a terminal; control characters could draw a fake prompt or signed decision there.
const shown = (max: number) => z.string().min(1).max(max).refine((text) => !TERMINAL_CONTROLS.test(text), "must not contain terminal control characters");

const itemSchema = z.object({
  question: shown(2_000),
  choices: z.array(shown(200)).min(2).max(10).optional(),
  allowOther: z.boolean().optional(),
  multiSelect: z.boolean().optional()
}).strict();

/** The command that the AI would run where commands are off, the page that it would open while its site is closed (src/rules/commandsWanted.ts), or the folder outside this one that it would read (src/rules/openFolders.ts). */
const needSchemas = { command: z.object({ command: shown(4_000), question: shown(2_000).default("It needs this command to go on.") }).strict(),
  page: z.object({ page: shown(2_000).regex(/^\S+$/), question: shown(2_000).default("It needs this page to go on.") }).strict(),
  folder: z.object({ folder: shown(1_024), question: shown(2_000).default("It needs this folder to go on.") }).strict() };

/** One question inline, or up to four in `questions`; either way one signed question and one signed answer. */
const argsSchema = z.union([itemSchema, z.object({ questions: z.array(itemSchema).min(1).max(MAX_QUESTIONS) }).strict()]);

export interface AskUserItem {
  readonly question: string;
  readonly choices: readonly string[] | null;
  /** Free text is accepted alongside the choices. */
  readonly allowOther: boolean;
  /** More than one selection is accepted. */
  readonly multiSelect: boolean;
  /** Not a question with an answer: the AI needs this command, and commands are off in this folder. `question` says why. */
  readonly command?: string;
  /** The same for a web page whose site is closed: its whole address. */
  readonly page?: string;
  /** The same for a folder outside this one, only for reading: its real place. */
  readonly folder?: string;
}

/** The questions of a call within the limits of the tool, or a ZodError. `needs`: what it may name instead of a question. */
export function askedItems(input: unknown, needs: readonly Need[] = []): readonly AskUserItem[] {
  for (const need of needs) if (typeof input === "object" && input !== null && need in input)
    return [{ ...needSchemas[need].parse(input), choices: null, allowOther: false, multiSelect: false }];
  const args = argsSchema.parse(input);
  return ("questions" in args ? args.questions : [args]).map((item) => ({
    question: item.question, choices: item.choices ?? null, allowOther: item.allowOther ?? false, multiSelect: item.multiSelect ?? false
  }));
}

export interface AskUserQuestionRecord {
  readonly schemaVersion: "2026-10-29";
  readonly kind: "amc.native.ask_user.question";
  readonly questionId: string;
  readonly sessionId: string;
  readonly agentId: string;
  readonly callId: string;
  readonly questions: readonly AskUserItem[];
  readonly askedAt: number;
}

/** What an answerer is shown: the signed question plus its digest to bind to. */
export interface AskUserQuestion extends AskUserQuestionRecord {
  readonly questionSha256: string;
}

export interface AskUserAnswerRecord {
  readonly kind: "amc.native.ask_user.answer";
  readonly questionId: string;
  readonly questionSha256: string;
  readonly sessionId: string;
  /** One list of selections per question, in question order. */
  readonly answers: readonly (readonly string[])[];
  readonly answeredBy: string;
  readonly answeredAt: number;
}

export interface SignedAskUserAnswer {
  readonly record: AskUserAnswerRecord;
  readonly signature: string;
}

export type AskUserAnswerer = (question: AskUserQuestion, signal: AbortSignal) => Promise<SignedAskUserAnswer | null>;

export function askUserAnswerDigest(record: AskUserAnswerRecord): string {
  return recordDigest(record);
}

/**
 * For the HUMAN-FACING surface only: sign what a person typed. The tool never
 * calls this.
 */
export function signAskUserAnswer(workspace: string, question: AskUserQuestion, answers: readonly (readonly string[])[], answeredBy: string): SignedAskUserAnswer {
  const record: AskUserAnswerRecord = {
    kind: "amc.native.ask_user.answer",
    questionId: question.questionId,
    questionSha256: question.questionSha256,
    sessionId: question.sessionId,
    answers,
    answeredBy,
    answeredAt: Date.now()
  };
  return { record, signature: signRecord(workspace, record, "auditor").signature };
}

/** The reason an answer is unusable, or null when it binds and verifies. */
function answerProblem(workspace: string, question: AskUserQuestion, answer: SignedAskUserAnswer): string | null {
  const record = answer.record as Partial<AskUserAnswerRecord> | undefined;
  if (!record || record.kind !== "amc.native.ask_user.answer" || !Array.isArray(record.answers)
    || !record.answers.every((selected) => Array.isArray(selected) && selected.every((one) => typeof one === "string"))) return "the answer record is malformed";
  if (record.questionId !== question.questionId || record.questionSha256 !== question.questionSha256
    || record.sessionId !== question.sessionId) return "the answer is bound to a different question or session";
  if (!verifyRecord(workspace, { record, digestSha256: recordDigest(record), signature: answer.signature, signer: "auditor" }, "auditor")) {
    return "the answer's auditor signature does not verify";
  }
  if (record.answers.length !== question.questions.length) return `the answer covers ${record.answers.length} of ${question.questions.length} questions`;
  if (record.answers.flat().reduce((total, one) => total + one.length, 0) > MAX_ANSWER_CHARS) return "the answer exceeds the size limit";
  for (const [index, item] of question.questions.entries()) {
    const selected = record.answers[index]!;
    const which = question.questions.length === 1 ? "the answer" : `the answer to question ${index + 1}`;
    if (selected.length === 0 || selected.some((one) => one.trim().length === 0)) return `${which} is empty`;
    if (!item.multiSelect && selected.length !== 1) return `${which} has ${selected.length} selections; one was asked for`;
    if (new Set(selected).size !== selected.length) return `${which} repeats a selection`;
    if (item.choices && !item.allowOther && selected.some((one) => !item.choices!.includes(one))) return `${which} is not one of the offered choices`;
  }
  return null;
}

function renderAnswer(question: AskUserQuestion, answers: readonly (readonly string[])[]): string {
  if (question.questions.length === 1) return answers[0]!.join("\n");
  return question.questions.map((item, index) => `${index + 1}. ${item.question}\n   ${answers[index]!.join("; ")}`).join("\n");
}

function awaitAnswer(answerer: AskUserAnswerer, question: AskUserQuestion, signal: AbortSignal): Promise<SignedAskUserAnswer | null> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(new Error("the wait was cancelled or timed out"));
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    answerer(question, signal).then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

export interface AskUserToolOptions {
  readonly sessionId: SessionIdSource;
  readonly record: NativeReceiptRecorder;
  /** Omitted means no human is reachable, and every call refuses. */
  readonly answerer?: AskUserAnswerer;
  readonly timeoutMs?: number;
  /** What the AI may name instead of a question, because it is closed in this folder. */
  readonly needs?: readonly Need[];
  /** False when this chat left web_fetch out of the folder’s tools. */
  readonly hasWeb?: boolean;
  /** The same for folder_read. */
  readonly hasFolders?: boolean;
}

/** Both forms of the tool take these arguments. */
const ASK_USER_PARAMETERS = {
  type: "object",
  properties: {
    question: { type: "string" },
    choices: { type: "array", items: { type: "string" } },
    allowOther: { type: "boolean" },
    multiSelect: { type: "boolean" },
    questions: {
      type: "array",
      maxItems: MAX_QUESTIONS,
      description: "Several questions answered together; use instead of question/choices.",
      items: {
        type: "object",
        properties: {
          question: { type: "string" },
          choices: { type: "array", items: { type: "string" } },
          allowOther: { type: "boolean" },
          multiSelect: { type: "boolean" }
        },
        required: ["question"],
        additionalProperties: false
      }
    }
  },
  additionalProperties: false
};

/** What the AI may name instead of a question. */
export type Need = "command" | "page" | "folder";
const NEED_WORDS: Readonly<Record<Need, string>> = {
  command: " Commands are switched off in this folder. When the work needs one, such as a test or a build, do not only say so: "
    + "call this tool with command, the exact command that you would run, and question, one short sentence that says why. The person then decides whether to switch commands on.",
  page: " When you need a web page and web_fetch is missing or its site is not on the list, call this tool with page, the whole https address, and question, one short sentence that says why. The person then decides whether AMC opens this site.",
  folder: " When you need files of a folder outside this one that is not open for you, call this tool with folder, its path such as ../api, and question, one short sentence that says why. The person then decides whether you may read there."
};
const NEED_PARAMETERS: Readonly<Record<Need, object>> = {
  command: { type: "string", description: "The command that you need. Only while commands are switched off, and only together with question." },
  page: { type: "string", description: "The https address of the page that you need. Only while its site is closed, and only together with question." },
  folder: { type: "string", description: "The path of the folder that you need to read, for example ../api. Only together with question." } };
/** What the tool says and takes on top. */
export const needWords = (needs: readonly Need[]): string => needs.map((need) => NEED_WORDS[need]).join("");
export const askParameters = (needs: readonly Need[]) => ({ ...ASK_USER_PARAMETERS, properties: { ...ASK_USER_PARAMETERS.properties, ...Object.fromEntries(needs.map((need) => [need, NEED_PARAMETERS[need]])) } });
export const needOf = ({ command, page, folder }: AskUserItem): Need | undefined => command !== undefined ? "command" : page !== undefined ? "page" : folder !== undefined ? "folder" : undefined;

export function askUserTool(options: AskUserToolOptions): ToolDefinition {
  const currentSession = sessionIdResolver(options.sessionId), needs = options.needs ?? [];
  return defineTool({
    name: "ask_user",
    actionClass: "READ_ONLY",
    description: "Ask the human operator a question and wait for their signed answer. Never auto-answered." + needWords(needs),
    parameters: askParameters(needs),
    body: receiptedBody("NATIVE_ASK_USER", options.record, async (execution, allow) => {
      const typed = askedItems(execution.arguments, needs), questions = typed[0]!.folder === undefined ? typed
        : (await import("../../rules/openFolders.js")).folderWish(execution.workspace, execution.agentId, typed[0]!, options.hasFolders ?? true);
      if (typeof questions === "string") throw new NativeToolRefusal("ask_user", `AMC did not ask. ${questions}`);
      const stays = await staysClosed(execution.workspace, questions[0]!, options.hasWeb ?? true);
      if (stays !== null) throw new NativeToolRefusal("ask_user", `AMC did not ask. ${stays}`);
      if (onlySimulated(execution)) return { ok: true, output: "[amc: SIMULATE ask_user; no question asked]" };
      const answerer = options.answerer;
      if (!answerer) throw new NativeToolRefusal("ask_user", "no human answerer is composed for this session; ask_user never auto-answers");

      const asked = await askSignedHuman({ workspace: execution.workspace, sessionId: currentSession(), agentId: execution.agentId,
        callId: execution.callId, questions, answerer, signal: execution.signal, timeoutMs: options.timeoutMs }, "ask_user");
      allow({ questionId: asked.questionId, questionSha256: asked.questionSha256, answerSha256: asked.answerSha256, questionCount: questions.length });
      return { ok: true, output: `${renderAnswer(asked.question, asked.answers)}\n[amc: signed answer to ${asked.questionId}]` };
    })
  });
}

export interface SignedHumanAnswer {
  readonly questionId: string;
  readonly questionSha256: string;
  readonly answerSha256: string;
  readonly question: AskUserQuestion;
  readonly answers: readonly (readonly string[])[];
}

/**
 * One signed question to the composed human answerer and its verified, signed
 * answer, both written under the session's records. Shared by `ask_user` and
 * MCP elicitation: no answer, a timeout or an unverifiable record throws, and
 * nothing here can produce an answer the answerer did not sign.
 */
export async function askSignedHuman(input: {
  readonly workspace: string; readonly sessionId: string; readonly agentId: string; readonly callId: string;
  readonly questions: readonly AskUserItem[]; readonly answerer: AskUserAnswerer;
  readonly signal?: AbortSignal | undefined; readonly timeoutMs?: number | undefined;
}, tool: string): Promise<SignedHumanAnswer> {
  // The same per-item caps ask_user's arguments get, whoever builds the question.
  for (const item of input.questions) {
    const parsed = itemSchema.safeParse({ question: item.question, ...(item.choices === null ? {} : { choices: item.choices }),
      allowOther: item.allowOther, multiSelect: item.multiSelect });
    if (!parsed.success) throw new NativeToolRefusal(tool, "a question or choice is empty, oversized or contains terminal control characters");
  }
  const dir = join(sessionRecordDir(input.workspace, input.sessionId), "ask-user");
  const record: AskUserQuestionRecord = {
    schemaVersion: "2026-10-29",
    kind: "amc.native.ask_user.question",
    questionId: `q_${randomUUID()}`,
    sessionId: input.sessionId,
    agentId: input.agentId,
    callId: input.callId,
    questions: input.questions,
    askedAt: Date.now()
  };
  const signedQuestion = writeSignedRecord(input.workspace, join(dir, `${record.questionId}.question.json`), record, "monitor");
  const question: AskUserQuestion = { ...record, questionSha256: signedQuestion.digestSha256 };

  const timeout = AbortSignal.timeout(input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  let given: SignedAskUserAnswer | null;
  try {
    // The answerer gets a copy, so it cannot change the question its answer is checked against.
    given = await awaitAnswer(input.answerer, structuredClone(question), signal);
  } catch (error: unknown) {
    throw new Error(`${tool}: no answer (${error instanceof Error ? error.message : "answerer failed"})`);
  }
  if (!given) throw new Error(`${tool}: no answer was given`);
  // Checked and used as one plain-data copy, so nothing the answerer handed
  // back can read differently after it verified.
  const answer = JSON.parse(JSON.stringify(given)) as SignedAskUserAnswer;
  const problem = answerProblem(input.workspace, question, answer);
  if (problem) throw new NativeToolRefusal(tool, `${problem}; no answer is returned`);

  const answerSha256 = recordDigest(answer.record);
  writeFileAtomic(join(dir, `${record.questionId}.answer.json`), JSON.stringify({
    record: answer.record, digestSha256: answerSha256, signature: answer.signature, signer: "auditor"
  }, null, 2), 0o600);
  return { questionId: record.questionId, questionSha256: question.questionSha256, answerSha256, question, answers: answer.record.answers };
}
