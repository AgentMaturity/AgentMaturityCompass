/**
 * `amc ask`: one question, and only the answer. It runs `agent-loop run` in this process with an output of its own, so
 * every check of a run in a script stays in force. It opens the key of the folder, finds the AI and gives the tools.
 */
import { existsSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { Command } from "commander";
import inquirer from "inquirer";
import { planTools } from "../../a4/planTools.js";
import { keptAwayByHooks } from "../../extensions/keptAway.js";
import { resolveAgentId } from "../../fleet/paths.js";
import { busyWords, RECORDS_BUSY, recordsBusy } from "../../ledger/recordsBusy.js";
import { beginSignatureChecks } from "../../ledger/signaturesAhead.js";
import { chatCommandLimits, chatDefaults, chatRoom, usualLimits, usualSteps, usualThinking } from "../../setup/nativeChatDefaults.js";
import { saysRecordBroken } from "../../setup/nativeChatDisplay.js";
import { loadNativeImageFiles } from "../../attachments/nativeImageFiles.js";
import { fileTypeForFilename, PDF_MEDIA_TYPE } from "../../attachments/nativeImageInput.js";
import { oneLineText } from "../../utils/terminalEscape.js";
import { filesForAi, type FilesForAi } from "../../documents/pdfsAtTerminal.js";
import { attachAsTyped } from "../automationFiles.js";
import { chatVaultPassphrase, defaultChatVaultDeps } from "../../setup/nativeChatVault.js";
import { styleWords } from "../../prompt/answerStyles.js";
import { agentRulesNote } from "../../prompt/context/agentRulesContext.js";
import { keepsOwnInstruction } from "../../prompt/ownInstruction.js";
import { OWN_WAY } from "../../you/ownWay.js";
import { homeFolder } from "../../setup/homeFolder.js";
import { WHOLE_CHAT } from "../../studio/nativeTaskNames.js";
import { monthStop, withMonth } from "../../studio/personMonth.js";
import { terminalPerson } from "../../you/aboutYouPerson.js";
import { openKeptFolder } from "../../vault/keptFolder.js";
import { rememberNobodyHere, rememberOneQuestion } from "../../vault/nobodyHere.js";
import { agentMarker, interactiveOperator } from "../../vault/operatorContext.js";
import { unlockWithPassphraseFile } from "../../vault/passphraseFile.js";
import { learnLocalModel } from "../../llm/companyRequest.js";
import { unlockVault, vaultExists, vaultStatus } from "../../vault/vault.js";
import { registerAgentCommands } from "../../cli-agent-commands.js";
import { nativeAdapterFor, type AgentLoopCliIo } from "../../cli-agent-options.js";
import { fencedText, readHeadlessPrompt, readProcessStdin, RUN_EXIT_CODES } from "../agentLoopOutputOptions.js";
import { AskAnswer, askJson, plainLine, recordLines, type AskOutput, type AskResult } from "./askAnswer.js";
import { assertWayOut, earlierRecord, findAi, type AskAi } from "./askAi.js";
import { splitAi } from "../../llm/aiCompanies.js";
import { askForShape, NO_PICTURES } from "./askShape.js";
import { setupDeps } from "./askSetup.js";
import { askedLines } from "./fileLines.js";
import { RECORD_DOES_NOT_CHECK_OUT } from "../../session/recordFaults.js";
import { SessionHistoryRefused } from "../../session/sessionHistoryReader.js";
import { SessionResumeRefused } from "../../session/sessionResume.js";
import { SettingsError } from "../../settings/settingsStore.js";
import { assertYesHolds } from "../../trust/yesEnded.js";
import { assertForOneStart, asSwitches, forOneStart } from "./forOneStart.js";
import { AskRefusal, FAULT, LOCKED, MOVED, NEW_FOLDER, NEW_FOLDER_ASK, NO_COPY, NO_QUESTION, NO_TOOL_RULES, NOBODY_FOR_A_YES, SET_UP, STAYED_LOCKED, waitsForYes, WRONG_FILE } from "./askWords.js";
import { readShape } from "./shapeFile.js";
import { tellOrQuestion, tellReady } from "./tellReady.js";

const ASK_TOOLS = ["none", "read", "ask"] as const;

export interface AskOptions {
  readonly ai?: string; readonly provider?: string; readonly model?: string; readonly baseUrl?: string; readonly credential?: string;
  readonly file?: readonly string[]; readonly image?: readonly string[];
  readonly tools?: typeof ASK_TOOLS[number]; readonly stop?: readonly string[];
  readonly continue?: boolean; readonly from?: string;
  readonly shape?: string;
  /** What holds for the answer beside the question. It stands behind the question, as in a chat on the page. */
  readonly instructions?: string;
  /** Set the folder up on the way, also without a person: for a fresh server or a CI job. */
  readonly setUp?: boolean;
  /** `name=value`: chat settings for this question only. */
  readonly set?: readonly string[];
  /** A message when the question has ended: in the channels for this moment, or in one that is named. */
  readonly tell?: string | true;
  readonly json?: boolean; readonly events?: boolean; readonly quiet?: boolean;
}

export interface AskHost {
  readonly typedIn?: string;
  readonly write: (text: string) => void;
  readonly error: (line: string) => void;
  readonly exit: (code: number) => void;
  readonly readStdin: NonNullable<AgentLoopCliIo["readStdin"]>;
  /** What `amc chat` does for a person in a new folder. */
  readonly setUp: (workspace: string, agentId: string) => unknown;
  /** Hears which AI it is, before the question goes out. */
  readonly chosen?: (ai: AskAi) => void;
}

export const askHost = (setUp: AskHost["setUp"], typedIn = process.cwd()): AskHost => ({ setUp, typedIn, readStdin: readProcessStdin,
  write: text => { process.stdout.write(text); }, error: line => { console.error(line); }, exit: code => { process.exitCode = code; } });

function conflict(opts: AskOptions): string | null {
  if (opts.shape !== undefined) {
    if (opts.tools !== undefined && opts.tools !== "none") return "A question with a shape uses no tools. Leave out --tools.";
    if (opts.continue || opts.from !== undefined) return "A question with a shape starts a record of its own. Leave out --continue and --from.";
    if (opts.events) return "A question with a shape prints one object at the end. Leave out --events.";
    if (opts.stop?.length) return "A question with a shape asks the AI at most twice. Leave out --stop.";
  }
  if (opts.json && opts.events) return "Choose one of --json and --events.";
  if (opts.continue && opts.from !== undefined) return "Choose one of --continue and --from.";
  if (opts.ai !== undefined && (opts.provider !== undefined || opts.model !== undefined)) return "Name the AI once: --ai <company>/<model>, or --provider with --model.";
  return null;
}

/** The home folder itself never becomes a workspace: AMC goes to its own folder there, and makes it only for a person. */
export function goToFolder(person: () => boolean): void {
  let own: string | null;
  try { own = homeFolder(person() ? "chat" : "status"); } catch (error) { throw new AskRefusal(error instanceof Error ? error.message : NEW_FOLDER); }
  if (own !== null) process.chdir(own);
  assertYesHolds(process.cwd(), AskRefusal);
}

/** The typed question with its files, then the text from the pipe. A name with an @ counts only where a person typed it. */
async function questionOf(words: readonly string[], opts: AskOptions, host: AskHost, typedIn: string, moved: boolean, setUp: () => void): Promise<{ readonly question: string; readonly pictures: readonly string[]; readonly notes: readonly string[] }> {
  const typed = words.join(" ").trim(), fromPipe = typed === "" || typed === "-", home = process.cwd(), agentId = resolveAgentId(home);
  const attached = await attachAsTyped(typedIn, home, fromPipe ? "" : typed, opts.file, agentId);
  const away = [...await keptAwayByHooks(home, agentId, (opts.image ?? []).filter(file => existsSync(file)))].map(file => `Not attached: ${plainLine(relative(home, file))}. Your hook keeps this file away from the AI.`);
  const missing = moved && attached.outside.length > 0 ? [MOVED(basename(home), attached.outside.map(name => [plainLine(askedLines(typedIn, name)?.file ?? name), plainLine(name)]))] : [], refused = [...attached.refused, ...away];
  if (refused.length > 0) {
    if (missing.length > 0) setUp(); // A folder that holds a file but no AMC would not be AMC's own the next time.
    throw new AskRefusal([...refused, ...missing].join("\n"));
  }
  const said: string[] = [];
  const read = await readHeadlessPrompt({ log: host.error, error: line => { said.push(plainLine(line)); }, fail: () => undefined, readStdin: host.readStdin },
    { promptParts: fromPipe ? (typed === "-" ? ["-"] : []) : [attached.prompt] });
  if (read === null || read === "") throw new AskRefusal(read === null && said.length > 0 ? said.join("\n") : NO_QUESTION);
  // `/name` at the beginning loads a skill or a command, and only a person who types it decides about that.
  return { question: fromPipe ? (read.startsWith("/") ? `Text from the pipe:\n${fencedText(read)}` : read) + attached.prompt : read, pictures: attached.pictures,
    notes: [...attached.notes, ...missing, ...said] }; // `said`: how much came through the pipe
}

/** The pictures and PDFs as this AI gets them. A file that cannot go along is refused before AMC says that it is attached. */
async function filesForAsk(paths: readonly string[], provider: string): Promise<FilesForAi> {
  const sees = nativeAdapterFor(provider).capabilities?.features["image-input"] === "supported", along = await filesForAi(paths, provider, sees, process.cwd());
  if (along.refusal !== null || (along.files.length > 0 && !sees)) throw new AskRefusal(along.refusal ?? NO_PICTURES);
  try { loadNativeImageFiles(along.files, provider); } catch (error) { throw new AskRefusal(plainLine((error as Error).message)); }
  return along;
}

/** The key of the folder: from the environment, from a named file, or from a person at the terminal. `nobody` decides when there is no person. */
export async function openKey(folder: string, person: boolean, nobody: () => void): Promise<void> {
  if (!vaultExists(folder) || (process.env.AMC_VAULT_PASSPHRASE ?? "") !== "" || vaultStatus(folder).unlocked) return;
  if ((process.env.AMC_VAULT_PASSPHRASE_FILE ?? "").trim() !== "") {
    unlockWithPassphraseFile(folder);
    if (vaultStatus(folder).unlocked) return;
    // One file can be named for every folder of a program, and this folder may open without it.
    try { if (person) throw new AskRefusal(WRONG_FILE); nobody(); } catch { throw new AskRefusal(WRONG_FILE); }
    return;
  }
  if (!person) { nobody(); return; }
  const deps = defaultChatVaultDeps();
  const passphrase = await chatVaultPassphrase(folder, { ...deps, ask: async (_folder, opens) => {
    // The question goes to the error output: the output holds only the answer, and it may be a file.
    try {
      return (await inquirer.createPromptModule({ input: process.stdin, output: process.stderr })<{ passphrase: string }>([{ type: "password", name: "passphrase", mask: "*",
        message: "Passphrase of this folder:", validate: (value: string) => opens(value) || "That passphrase does not open this folder." }])).passphrase;
    } catch { return null; }
  } });
  if (passphrase === null) throw new AskRefusal(STAYED_LOCKED);
  unlockVault(folder, passphrase);
}

function toolArgs(folder: string, agentId: string, opts: AskOptions, tools: string): string[] {
  const wanted = opts.tools ?? (tools === "workspace" && planTools(folder, agentId)?.length !== 0 ? "read" : "none"); // an agent that only advises has no tools
  if (wanted === "none") return ["--tools", "none"];
  if (tools !== "workspace") throw new AskRefusal(NO_TOOL_RULES);
  return ["--tools", "workspace", "--approval-mode", wanted === "read" ? "plan" : "default"];
}

/** The words of the way of answering that was typed with --set. A script gets nothing of the person who runs it. */
function wayFor(opts: AskOptions): string | null {
  const asked = forOneStart(opts.set), style = asked["chat.style"];
  if (style === OWN_WAY || asked["chat.about-me"] === true) throw new AskRefusal("amc ask sends nothing that AMC knows about you. A ready way of answering works, for example: --set chat.style=short");
  const way = styleWords(style);
  if (way !== null && opts.shape !== undefined) throw new AskRefusal("An answer in a shape has no way of answering. Leave out --shape or --set chat.style.");
  return way;
}

async function runQuestion(argv: readonly string[], question: string, opts: AskOptions, host: AskHost, answer: AskAnswer, agentId: string): Promise<number> {
  const held: string[] = [];
  let failed = false, code: number | null = null;
  const io: AgentLoopCliIo = {
    log: line => { if (opts.events) host.write(`${line}\n`); answer.line(line); },
    // A question for a yes has to be read while it waits. Everything else is shown only when no answer comes.
    error: line => {
      const plain = plainLine(line), waits = answer.started ? waitsForYes(plain, agentId) : null;
      if (waits !== null) host.error(waits); else held.push(plain);
    },
    fail: () => { failed = true; }, exit: one => { code ??= one; }, readStdin: async () => question
  };
  const program = new Command().exitOverride();
  registerAgentCommands(program, io);
  await program.parseAsync(["agent-loop", "run", ...argv, "--output-format", "stream-json", "--", "-"], { from: "user" });
  if (answer.refused !== null) {
    if (held.some(saysRecordBroken)) throw new AskRefusal(RECORD_DOES_NOT_CHECK_OUT);
    const why = held.filter(line => !/^(approval mode|workspace trusted)/i.test(line));
    throw new AskRefusal(why.join("\n") || answer.refused || FAULT);
  }
  return failed ? RUN_EXIT_CODES.failed : code ?? RUN_EXIT_CODES.ok;
}

export async function runAsk(typed: readonly string[], given: AskOptions, host: AskHost): Promise<void> {
  const start = process.cwd(), typedIn = host.typedIn ?? start;
  const opts: AskOptions = given.image === undefined ? given : { ...given, image: given.image.map(file => resolve(typedIn, file)) };
  const { words, tell } = tellOrQuestion(opts.tell, typed);
  let ai: AskAi | null = null, result: AskResult | null = null, copies = false, told: ReturnType<typeof tellReady> | null = null;
  const person = (): boolean => interactiveOperator({ workspace: process.cwd() }).ok;
  const out: AskOutput = { error: host.error, live: !opts.json && !opts.events && process.stdout.isTTY === true, write: opts.json || opts.events ? () => undefined : host.write };
  const answer = new AskAnswer(out);
  try {
    const wrong = conflict(opts);
    if (wrong !== null) throw new AskRefusal(wrong);
    const way = wayFor(opts); // A mistyped name is refused before a new folder is set up.
    const shape = opts.shape === undefined ? null : readShape(opts.shape, typedIn);
    goToFolder(person);
    if (opts.tools === "ask" && !person()) throw new AskRefusal(NOBODY_FOR_A_YES);
    const folder = process.cwd(), setUp = (): void => {
      if (existsSync(join(folder, ".amc"))) return;
      if (!person() && opts.setUp !== true) throw new AskRefusal(NEW_FOLDER_ASK);
      // Another assistant could not open this folder afterwards, so it does not get it by setting it up.
      if (agentMarker() !== null) throw new AskRefusal(LOCKED["agent-marker"]);
      host.setUp(folder, "default");
      host.error(SET_UP);
    };
    const { question: asked, pictures, notes } = await questionOf(words, opts, host, typedIn, folder !== start, setUp);
    setUp();
    // Start while the person enters the passphrase. A continuation may read the whole history immediately after it.
    const signatures = beginSignatureChecks(folder, true);
    await openKey(folder, person(), () => {
      const kept = openKeptFolder(folder, host.error);
      if (!kept.opened) throw new AskRefusal(LOCKED[kept.reason]);
    });
    await signatures;
    if (person()) rememberOneQuestion(folder);
    else rememberNobodyHere(folder, host.error); // Also where a named file or the environment opened it.
    const agentId = resolveAgentId(folder);
    told = tell === undefined ? null : tellReady(folder, agentId, tell, host.error);
    const earlier = opts.continue || opts.from !== undefined ? earlierRecord(folder, agentId, opts.from) : null;
    copies = earlier !== null;
    const named = opts.ai !== undefined ? splitAi(opts.ai) : opts.provider !== undefined || opts.model !== undefined ? { provider: opts.provider, model: opts.model }
      : { provider: earlier?.ai?.provider, model: earlier?.ai?.model ?? undefined };
    const wanted = { ...(opts.baseUrl === undefined ? {} : { baseUrl: opts.baseUrl }), ...(opts.credential === undefined ? {} : { credential: opts.credential }) };
    ai = await findAi({ workspace: folder, agentId, ...(named.provider ? { provider: named.provider } : {}), ...(named.model ? { model: named.model } : {}), ...wanted }, setupDeps(host.error, person()));
    const address: { readonly baseUrl?: string; readonly credential?: string } = { ...wanted, ...(ai.baseUrl === undefined ? {} : { baseUrl: ai.baseUrl }) };
    assertWayOut(folder, ai);
    host.chosen?.(ai);
    const { files: images, ...along } = await filesForAsk([...(opts.image ?? []), ...pictures], ai.provider);
    const extra = opts.instructions?.trim() ?? "", question = [asked, ...along.texts].join("\n\n") + (extra === "" ? "" : WHOLE_CHAT + extra);
    for (const file of opts.image ?? []) if (fileTypeForFilename(file) !== PDF_MEDIA_TYPE) host.error(`Attached the picture ${oneLineText(relative(folder, file))}.`);
    for (const note of [...notes, ...along.notes, ...agentRulesNote(folder, agentId)]) host.error(note);
    await learnLocalModel(folder, ai.provider, ai.model, address.baseUrl);
    const { tools } = chatDefaults(folder, ai.provider, ai.model), which = { ...ai, tools, workspace: folder, agentId, ownInstruction: keepsOwnInstruction(folder, { agentId }), noHelpers: "amc ask works without helpers. The AI of amc chat can send them out." };
    assertForOneStart(opts.set, { thinking: false }, which);
    const chosen = { ...(earlier === null ? {} : { forkFrom: earlier.id }), ...(opts.set === undefined ? {} : { set: opts.set }), ...(opts.stop === undefined ? {} : { stop: opts.stop }) };
    const { flags } = usualThinking(folder, chosen, which), limits = usualLimits(folder, chosen, which), maxTokens = chatRoom(folder, agentId, ai, { ...flags, ...chosen });
    if (shape !== null) {
      const { value, problem, result: end } = await askForShape({ folder, agentId, ai, question, shape, route: address, maxTokens: Number(maxTokens),
        flags: { ...flags, ...limits }, ...(images.length === 0 ? {} : { images }) });
      result = end;
      if (opts.json) host.write(askJson(typedIn, ai, end, problem ?? undefined)); else if (value !== null) host.write(`${JSON.stringify(value)}\n`);
      if (problem !== null) host.error(problem);
      if (!opts.quiet && !opts.json && end.record !== null) host.error(recordLines(ai, end.record, typedIn));
      await told?.(end, opts.quiet);
      host.exit(end.exitCode);
      return;
    }
    answer.waitsFor(ai.provider);
    const exitCode = await runQuestion(["--provider", ai.provider, ...(ai.model === null ? [] : ["--model", ai.model]),
      ...(address.baseUrl === undefined ? [] : ["--base-url", address.baseUrl]), ...(address.credential === undefined ? [] : ["--credential", address.credential]),
      "--max-tokens", maxTokens, ...toolArgs(folder, agentId, opts, tools), ...asSwitches({ ...flags, ...chatCommandLimits(folder, chosen), ...limits, maxSteps: usualSteps(folder, opts.set === undefined ? {} : { set: opts.set }, ai.provider), stop: withMonth(limits.stop, monthStop(folder, terminalPerson(folder), ai, null)) }), ...(way === null ? [] : [`--persona=${way}`]),
      ...(earlier === null ? [] : ["--fork-from", earlier.id]), ...images.flatMap(file => ["--image", file])],
      question, opts, host, answer, agentId);
    result = answer.result(exitCode);
    if (opts.json) host.write(askJson(typedIn, ai, result, undefined, answer.notes(exitCode).join(" ") || null));
    answer.finish(result);
    if (!opts.quiet && !opts.json && !opts.events && result.record !== null) host.error(recordLines(ai, result.record, typedIn));
    await told?.(result, opts.quiet);
    host.exit(exitCode);
  } catch (error) {
    const refusal = recordsBusy(error) ? busyWords(RECORDS_BUSY) : error instanceof AskRefusal || error instanceof SettingsError ? error.message
      : error instanceof SessionHistoryRefused && error.code === "TAMPERED" ? RECORD_DOES_NOT_CHECK_OUT
      : copies && error instanceof SessionResumeRefused && error.code === "UNSUPPORTED_FORMAT" ? NO_COPY : FAULT;
    // The question may have gone out, so whoever went away meanwhile hears that it ended.
    if (answer.started && result === null) await told?.(answer.result(RUN_EXIT_CODES.failed), opts.quiet);
    if (opts.json && result === null) host.write(askJson(typedIn, ai, null, refusal));
    else if (opts.events && answer.refused === "") host.write(`${JSON.stringify({ type: "error", message: refusal, exitCode: 1, sessionId: null })}\n`);
    host.exit(1);
    if (refusal === FAULT) throw error;
    host.error(refusal);
  }
}
