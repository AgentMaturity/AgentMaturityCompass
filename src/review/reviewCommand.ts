/** `amc review`: what an AI finds in the changes of this folder, each remark with its file, its line and a quote. */
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { resolveAgentId } from "../fleet/paths.js";
import { STUB_PROVIDER_ID } from "../agent/stubProvider.js";
import { aiAsTyped, aiInWords, assertWayOut, findAi, type AskAi } from "../cli/ask/askAi.js";
import { splitAi } from "../llm/aiCompanies.js";
import { ownPlace } from "../llm/workspaceAis.js";
import { fileAsTyped } from "../cli/automationFiles.js";
import { goToFolder, openKey } from "../cli/ask/askRun.js";
import { setupDeps } from "../cli/ask/askSetup.js";
import { AskRefusal, FAULT, NEW_FOLDER, SET_UP } from "../cli/ask/askWords.js";
import { MAX_JUDGED_CHARS } from "../eval/judgeGrader.js";
import { refusedPathDetail } from "../prompt/context/instructionImports.js";
import type { SandboxBackend } from "../sandbox/sandboxTypes.js";
import { checkInWords } from "../cli/ask/askAnswer.js";
import { isClosedPath } from "../toolhub/closedPaths.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { rememberOneQuestion } from "../vault/nobodyHere.js";
import { interactiveOperator } from "../vault/operatorContext.js";
import { changeParts, readChange, type ChangedFile } from "./changeParts.js";
import { changeFromFile, changeFromGit, changeFromPipe, MAX_CHANGE_BYTES, ofAmc, type ChangeText } from "./changeText.js";
import { reviewChange, type ChangeReview, type Remark } from "./reviewChange.js";
import * as words from "./reviewWords.js";

export interface ReviewOptions {
  readonly against?: string; readonly diff?: string; readonly ai?: string; readonly baseUrl?: string; readonly credential?: string; readonly json?: boolean;
}

export interface ReviewHost {
  /** The folder where the person typed. The review is about it, also when the AMC of a folder above does the work. */
  readonly typedIn?: string;
  readonly write: (text: string) => void;
  readonly error: (line: string) => void;
  readonly exit: (code: number) => void;
  readonly readPipe: () => Promise<string>;
  readonly setUp: (workspace: string, agentId: string) => unknown;
  /** For tests: the fence that Git runs in. */
  readonly fence?: SandboxBackend;
}

async function readPipe(): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
    bytes += (chunk as Buffer).byteLength;
    if (bytes > MAX_CHANGE_BYTES) throw new words.ReviewRefusal(words.TOO_LARGE_FILE);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export const reviewHost = (setUp: ReviewHost["setUp"]): ReviewHost => ({ setUp, readPipe,
  write: text => { process.stdout.write(text); }, error: line => { console.error(line); }, exit: code => { process.exitCode = code; } });

/** Judged by the name alone, because a removed file and a file of a foreign change are not on the disk. */
const closedName = (name: string): boolean => isClosedPath(name) || refusedPathDetail(name.split("/")) !== null;

/** Git answers in the folder where the person typed, or in the nearest above it that has a Git and holds every name. AMC's own folder is the last one. */
function gitFolder(typedIn: string, workspace: string, names: readonly string[]): string {
  for (let at = typedIn; at !== workspace && dirname(at) !== at; at = dirname(at)) {
    if (existsSync(join(at, ".git")) && names.every(name => !/^\.\.(?:\/|$)/.test(fileAsTyped(typedIn, at, name)))) return at;
  }
  return workspace;
}

interface Readable { readonly files: readonly ChangedFile[]; readonly leftOut: readonly string[]; readonly noLines: readonly string[]; readonly unknown: readonly string[]; readonly change: ChangeText }

/** `below`: the folder where Git answered, as seen from the one where AMC works. What is closed there stays closed here. */
function readable(change: ChangeText, fromGit: boolean, below: string): Readable {
  const staysHere = (name: string): boolean => closedName(name) || (below !== "." && closedName(`${below}/${name}`));
  const all = readChange(change.text).filter(file => !fromGit || !ofAmc(file.path));
  const closed = new Set(all.filter(file => staysHere(file.path) || (file.was !== null && staysHere(file.was))));
  const open = all.filter(file => !closed.has(file));
  return { files: open.filter(file => !file.noLines), leftOut: [...[...closed].map(file => file.path), ...change.unknown.filter(staysHere)], unknown: change.unknown.filter(name => !staysHere(name)), noLines: open.filter(file => file.noLines).map(file => file.path), change };
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const lineOf = ({ file, line, side }: Remark): string => `${oneLine(file)}${line === null ? "" : `:${line}`}${side === "old" ? ", a line that was removed" : ""}`;

function show(review: ChangeReview, files: number, write: (text: string) => void): void {
  for (const remark of review.remarks) write(escapeTerminalControls(`${lineOf(remark)} (${remark.severity})\n  ${oneLine(remark.description)}\n  > ${oneLine(remark.quote)}\n\n`));
  if (files > 0) write(`${words.FOUND(review.remarks.length, files)} `);
  write(`${words.ADVICE}\n`);
}

/** Runs `work` while Ctrl-C asks for an end after the question that is under way. The second one ends the program. */
async function stoppable<T>(say: (line: string) => void, work: (stopped: () => boolean) => Promise<T>): Promise<T> {
  let stopped = false;
  const stop = (): void => { stopped = true; say(words.STOPS_SOON); };
  process.once("SIGINT", stop);
  try { return await work(() => stopped); } finally { process.removeListener("SIGINT", stop); }
}

export async function runReview(paths: readonly string[], opts: ReviewOptions, host: ReviewHost): Promise<void> {
  const say = opts.json ? (): void => undefined : host.error;
  let ai: AskAi | null = null;
  const json = (more: Readonly<Record<string, unknown>>): void => { host.write(`${JSON.stringify({ ai: ai === null ? null : aiAsTyped(ai), advice: words.ADVICE, ...more })}\n`); };
  try {
    const pipe = paths.length === 1 && paths[0] === "-";
    if ([pipe, opts.diff !== undefined, opts.against !== undefined || (paths.length > 0 && !pipe)].filter(Boolean).length > 1) throw new words.ReviewRefusal(words.ONE_WAY);
    if (opts.ai !== undefined && splitAi(opts.ai).provider === STUB_PROVIDER_ID) throw new words.ReviewRefusal(words.NO_STAND_IN);
    const enough = words.MAX_PARTS * MAX_JUDGED_CHARS, fromGit = !pipe && opts.diff === undefined;
    const person = (): boolean => interactiveOperator({ workspace: process.cwd() }).ok;
    const workspace = process.cwd(), typedIn = host.typedIn ?? workspace, place = gitFolder(typedIn, workspace, paths);
    const names = typedIn === workspace ? paths : (paths.length > 0 ? paths : ["."]).map(name => fileAsTyped(typedIn, place, name));
    const { files, leftOut, noLines, unknown, change } = readable(pipe ? changeFromPipe(await host.readPipe()) : opts.diff !== undefined ? changeFromFile(resolve(opts.diff))
      : await changeFromGit(realpathSync(place), { against: opts.against, paths: names, enough, ...(place !== workspace && { readDeny: [join(workspace, ".amc")] }), ...(host.fence === undefined ? {} : { backend: host.fence }) }), fromGit, fromGit ? fileAsTyped(place, workspace, ".") : ".");
    const beside = [...(unknown.length > 0 ? [words.NOT_KNOWN(unknown)] : []), ...(leftOut.length > 0 ? [words.LEFT_OUT(leftOut)] : []),
      ...(noLines.length > 0 ? [words.NO_LINES(noLines)] : []), ...(change.tooLarge.length > 0 ? [words.TOO_LARGE_ALONE(change.tooLarge, opts.against)] : [])];
    const about = { notReviewed: change.tooLarge, leftOut, noLines, unknownToGit: unknown };
    const parts = changeParts(files, MAX_JUDGED_CHARS);
    if (change.more || parts.length > words.MAX_PARTS) throw new words.ReviewRefusal(words.TOO_LONG(change.more ? null : parts.length, fromGit));
    // Git says nothing about a name that it does not know, and a script would take that for a clean review.
    const seen = [...files.flatMap(file => [file.path, file.was ?? file.path]), ...leftOut, ...noLines, ...unknown, ...change.tooLarge];
    const missing = !fromGit ? [] : paths.filter((name, at) => { const plain = posix.normalize(names[at]!).replace(/\/$/, ""); return !existsSync(resolve(typedIn, name)) && !seen.some(one => one === plain || one.startsWith(`${plain}/`)); });
    if (missing.length > 0) throw new words.ReviewRefusal(words.NOT_THERE(missing));
    if (parts.length === 0) {
      const exitCode = change.tooLarge.length > 0 ? 1 : 0;
      if (opts.json) json({ remarks: [], reviewed: [], ...about, unsure: [], droppedRemarks: 0, parts: [], usage: null, exitCode }); else {
        host.write(`${beside.length === 0 ? words.NOTHING_CHANGED : words.NOTHING_REVIEWED}\n`);
        beside.forEach(say);
        const patch = fromGit ? paths.find(name => /\.(?:diff|patch)$/.test(name)) : undefined;
        if (patch !== undefined) say(words.HOLDS_A_CHANGE(patch));
      }
      host.exit(exitCode);
      return;
    }
    goToFolder(person);
    const folder = process.cwd();
    if (!existsSync(join(folder, ".amc"))) {
      if (!person()) throw new words.ReviewRefusal(NEW_FOLDER);
      host.setUp(folder, "default");
      say(SET_UP);
    }
    // The lead's yes for a folder that opens by itself names `amc ask` and `amc acp`, not this command.
    await openKey(folder, person(), () => { throw new words.ReviewRefusal(pipe ? words.LOCKED_PIPE : words.LOCKED_ALONE); });
    rememberOneQuestion(folder);
    const typed = { ...(opts.baseUrl === undefined ? {} : { baseUrl: opts.baseUrl }), ...(opts.credential === undefined ? {} : { credential: opts.credential }) };
    ai = await findAi({ workspace: folder, agentId: resolveAgentId(folder), ...(opts.ai === undefined ? {} : splitAi(opts.ai)), ...typed }, setupDeps(host.error, person()), one => `amc review --ai ${one}`);
    assertWayOut(folder, ai);
    if (ai.provider === STUB_PROVIDER_ID) throw new words.ReviewRefusal(words.NO_STAND_IN);
    const own = ownPlace(folder, ai.provider);
    const baseUrl = typed.baseUrl ?? ai.baseUrl ?? own?.baseUrl, credential = typed.credential ?? own?.keyName;
    const route = { ...(baseUrl === undefined ? {} : { baseUrl }), ...(credential == null ? {} : { credential }) };
    beside.forEach(say);
    say(words.BEGINS(aiInWords(ai), files.length, parts.length));
    const chosen = ai;
    const review = await stoppable(host.error, stopped => reviewChange({ folder, ai: chosen, route, parts, nobody: !person(), stopped,
      before: at => { if (parts.length > 1) say(words.QUESTION_OF(at, parts.length, parts[at - 1]!.files)); } }));
    const of = (verdict: string): string[] => [...new Set(review.parts.filter(part => part.verdict === verdict).flatMap(part => part.files))];
    const unreadable = of("no-verdict"), unsure = of("unsure"), notReviewed = [...new Set([...change.tooLarge, ...unreadable, ...review.notReached])];
    const reviewed = files.map(file => file.path).filter(file => !notReviewed.includes(file)), exitCode = notReviewed.length > 0 || review.problem !== null ? 1 : 0;
    if (opts.json) {
      json({ remarks: review.remarks, reviewed, ...about, notReviewed, unsure, droppedRemarks: review.dropped, parts: review.parts, usage: review.usage, exitCode, ...(review.problem === null ? {} : { problem: review.problem }) });
    } else {
      show(review, reviewed.filter(file => !unsure.includes(file) || review.remarks.some(remark => remark.file === file)).length, host.write);
      for (const line of [...(unsure.length > 0 ? [words.UNSURE(unsure)] : []), ...(review.dropped > 0 ? [words.DROPPED(review.dropped)] : []), ...(unreadable.length > 0 ? [words.UNREADABLE(unreadable)] : []),
        ...(review.problem === null ? [] : [review.problem]), ...(review.notReached.length > 0 ? [words.NOT_REACHED(review.notReached)] : [])]) say(line);
      const records = review.parts.flatMap(part => part.record ?? []);
      if (records.length > 0) say(`${records.length === 1 ? "Record" : "Records"} ${records.map(record => record.slice(0, 8)).join(", ")}, ${aiInWords(ai)}. Check ${records.length === 1 ? "it" : "one"}: ${checkInWords(typedIn, records[0]!)}`);
    }
    host.exit(exitCode);
  } catch (error) {
    const refusal = error instanceof AskRefusal ? error.message : FAULT;
    host.exit(1);
    if (opts.json) json({ remarks: null, exitCode: 1, refusal });
    if (!(error instanceof AskRefusal)) throw error;
    host.error(refusal);
  }
}
