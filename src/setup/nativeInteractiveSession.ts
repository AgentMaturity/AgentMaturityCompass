import type { ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { createChatQuestions } from "./nativeChatQuestion.js";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { readWorkspaceAgentDefinitions } from "../agent/agentDefinitions.js";
import { admitWorkspaceTrust } from "../cli-agent-options.js";
import { sessionDetailLines } from "./nativeChatFailure.js";
import { parseNativeChatResult, type NativeChatChildSummary } from "./nativeChatResult.js";
import { askAboutPlan, planReady } from "./nativeChatPlanReady.js";
import { chatPlanRefusal, initialPlanMode, PLAN_MODE_ON, PLAN_MODE_RESTORED } from "./nativeChatPlanMode.js";
import { inspectNativeFirstUse, renderNativeFirstUseGuide, renderNativeGuideCommand, renderNativeVerifyHint, type NativeFirstUseGuide } from "./nativeFirstUseGuide.js";
import type { NativeChatIo, NativeChatOptions } from "./nativeChatOptions.js";
import { resolveNativeChatProfile, nativeChatProfileArgv, assertNativeChatProfileCurrent, withHelpers } from "./nativeChatProfile.js";
import { createNativeInteractiveApprovals } from "./nativeInteractiveApprovals.js";
import { createNativeInteractiveAskUser } from "./nativeInteractiveAskUser.js";
import { createNativeInteractiveSteering, type ChatSteering } from "./nativeInteractiveSteering.js";
import { renderSessionLists } from "../tools/builtin/todoTool.js";
import { loadNativeExtensions, nativeExtensionRunArgv, type NativeExtensionManager } from "../extensions/nativeExtensionRuntime.js";
import { withItsChange } from "../skills/ready/change.js";
import { copyOfChat, copyToGoOnIn } from "../cli/copyOption.js";
import { copyTop } from "../toolhub/copyPlaces.js";
import { copyStands } from "../toolhub/folderCopy.js";
import { prepareSkillTurn, workspaceSkillRoots } from "../skills/skillTurn.js";
import { governedSkillCatalog } from "../skills/skillTiers.js";
import { openSkillSessionGuard } from "../skills/skillSessionGuard.js";
import { resolveNativeValidationSelection } from "./nativeValidationConfig.js";
import { changedUnchecked, checkEnd, NOT_EVERY_STEP } from "./nativeChatCheckEnd.js";
import { NATIVE_INTERACTIVE_NAMES } from "./nativeInteractiveCommands.js";
import { callHelpers, chatExtras, type TakenExtras } from "./nativeChatExtras.js";
import { MCP_NEEDED_WORDS } from "../mcp/mcpNeeds.js";
import { assertNativeInteractiveSelection, lastWords, type NativeChatRow, type NativeInteractiveSessionSummary } from "./nativeInteractiveNavigation.js";
import type { ChatChange, ChatCommandView } from "./chat-commands/command.js";
import type { ChatAiChange } from "./chat-commands/own.js";
import { chatCopyFor, copyEnd, copyFlags, nothingWasSent, recordBroken, recordGone, refusedInWords, type ChatCopy } from "./nativeChatCopies.js";
import { addressBegun, BROWSER_COPY, chatBegun, openingOf, STEPS_STAY, type ChatOpening } from "./nativeChatOpening.js";
import { readLine, refusedWords, unknownCommand } from "./chat-commands/find.js";
import { CHAT_COMMANDS } from "./chat-commands/index.js";
import { inputSign, mode } from "./chat-commands/mode.js";
import { hasAnswer } from "./chat-commands/copy.js";
import { aiName, companyName } from "../you/aboutYouCompanies.js";
import { runNativeInteractiveCommand } from "./nativeInteractiveCommandAudit.js";
import { createNativeInteractiveMcpView } from "./nativeInteractiveMcp.js";
import { renderNativeInteractiveToolResults } from "./nativeInteractiveResults.js";
import { escapeTerminalControls } from "../tools/builtin/askUserTool.js";
import { nativeUnknownUsageNotice } from "../budgets/nativeBudgetAdmission.js";
import { VAULT_LOCKED_PREFIX } from "../vault/vaultLockedError.js";
import { chatVaultPassphrase } from "./nativeChatVault.js";
import { proxyProblem } from "../studio/firmProxy.js";
import { assertYesHolds } from "../trust/yesEnded.js";
import { unlockVault, vaultStatus } from "../vault/vault.js";
import { chatSetupDeps } from "./nativeChatSetupIo.js";
import { learnLocalModel } from "../llm/companyRequest.js";
import { checkToolsetReadiness, toolsetConfinementNotice, type ToolsetReadiness } from "../agent/agentToolset.js";
import { presetChoices } from "../presets/agentPresets.js";
import { goalParts } from "./nativeChatGoal.js";
import { NO_KEY, NO_MODEL } from "../cli/ask/askWords.js";
import { assertForOneStart } from "../cli/ask/forOneStart.js";
import { readChatRoute, stopsThisMonth, type ChatRoute } from "./nativeChatRoute.js";
import { agentRulesNote } from "../prompt/context/agentRulesContext.js";
import { aboutYouEnvOf, askAllAtStart, leaveUnfit, NOT_ABOUT_ME, startNotes, toldInChat, type ChatTold } from "./nativeChatDefaults.js";
import { resolveChatSetup } from "./nativeChatSetup.js";
import chalk from "chalk";
import { otherAddress } from "./nativeChatScope.js"; import { createChatBox } from "./nativeChatBox.js"; import { inWords, keysFor, readChatKeys } from "./nativeChatKeys.js";
import { createChatDisplay, isSetupLine, RECORD_BROKEN, RUN_LIMIT } from "./nativeChatDisplay.js";
import { createStepsKey, lastThoughts, thoughtLines } from "./nativeChatSteps.js";
import { createChatClipboard } from "./nativeChatClipboard.js";
import { createNextRun } from "./nativeChatNextRun.js";
import { accountAtTerminal, chatProgram, type ChatProgramDisplay } from "./nativeChatProgram.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { createChatEvery } from "./nativeChatEvery.js"; import { chatOffers } from "./nativeChatOffers.js";
import { createChatWaiting, firstWords, notSent, plainMessage, type WaitingMessage } from "./nativeChatWaiting.js";
import { earlierQuestions, searchList, searchQuestions, searchQuestionsInLines } from "./nativeChatHistory.js";
import { editWords } from "./nativeChatEditor.js"; import { commandRows } from "./nativeChatMenu.js";
import { droppedPicture, picturesFor } from "./nativeChatFiles.js";
import { createChatNotice, type ChatNotice } from "./nativeChatNotice.js";
import { receiptOf } from "./nativeChatReceipt.js";
import { chatOwnCommands } from "./nativeChatOwnCommand.js";
import { renderExitSummary, renderTurnFooter, renderStatusLines, toolsetNotes } from "./nativeChatSummary.js";
import { comesBackByItself, shortCommands, shortEnd, shortStatus, stoppedAnswer, type StatusLine } from "./starterStatus.js";
import { costsNothing, factLines, fenceMatters, inCopyWords, keyLines, type ChatFacts } from "./starterWords.js";
import { plainLines, seesAll } from "./terminalChoices.js";
import { attachAllowedFiles, attachMentionedFiles, loadChatSettings, saveChatSettings, withChatSettings, withoutChatSettings } from "./nativeChatInput.js";
import { escapeExceptColour } from "../utils/terminalEscape.js";
import { ownSentence, renderMarkdown, wrapLine } from "../utils/terminalMarkdown.js";
import { isLoopbackHttp } from "../llm/loopbackHttp.js"; import { programHere } from "../llm/programAway.js"; import { usualBase } from "../llm/workspaceAis.js";
export type { NativeChatOptions };

/** What a line of the person brings along beside its words. */
type Sent = Pick<WaitingMessage, "whole" | "pictures" | "back">;

/** A second Ctrl+C within this time leaves the chat. */
const LEAVE_MS = 2000;

/** Interactive input only; every turn runs through the existing CLI boundary. */
export async function runNativeInteractiveSession(options: NativeChatOptions, io: NativeChatIo): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    io.error('Interactive chat requires a terminal. For one answer in a script, type: amc ask "your question"');
    io.fail();
    return;
  }
  if (options.session !== undefined && options.forkFrom !== undefined) {
    io.error("Choose --session or --fork-from, not both."); io.fail(); return;
  }
  const plain = plainLines(options.workspace);
  /** What the person allowed for a chat that has no record yet. It is written down as soon as the program names the chat, before the AI asks for its first step. */
  let smallAhead: ((sessionId: string) => Promise<void>) | null = null, loads = (): string | null => null, goOn = (id: string): string => `amc chat --session ${id}`, freshCopy = goOn;
  const chatDisplay = createChatDisplay({ named: id => { const give = smallAhead; smallAhead = null; if (give !== null) void give(id); },
    write: text => { process.stdout.write(text); }, writeError: text => { process.stderr.write(text); },
    columns: () => process.stdout.columns ?? null, spinner: !plain, loads: () => loads(), helpers: () => helped(), goOn: id => goOn(id), freshCopy: id => freshCopy(id) });
  const plainIo = io;
  // What AMC says stands above the message box, once there is one. The name of a file or of a program can stand in it, so a control character shows and does nothing.
  let above = (write: () => void) => { write(); };
  io = { ...io, log: line => { above(() => { chatDisplay.aside(() => { plainIo.log(escapeExceptColour(line)); }); }); }, error: line => { above(() => { chatDisplay.aside(() => { plainIo.error(escapeExceptColour(line)); }); }); } };
  const trust = admitWorkspaceTrust(io, options, options.workspace);
  if (trust === undefined) return;
  // Only after trust: a resumed session's saved choices fill in what the person did not pass (nativeChatInput.ts). Address,
  // credential and approval settings are never among them; the person's own flags for those go on the resume line.
  let opening: ChatOpening;
  try { assertYesHolds(resolve(options.workspace)); ({ options } = opening = openingOf(options, resolve(options.workspace))); } catch (error) { if (!recordBroken(io, error)) { io.error((error as Error).message); io.fail(); } return; }
  const { saved } = opening, { stop, maxSteps, commandMinutes, commandOutputKb } = options;
  options = saved === null ? askAllAtStart(options) : withChatSettings(options, saved);
  let begun = options;
  let profile: ReturnType<typeof resolveNativeChatProfile>;
  let validation: ReturnType<typeof resolveNativeValidationSelection>;
  // Captured before the preset's values merge in: an explicit --approve-tools/--approve-risk beside a mode is refused, a preset's is replaced.
  const explicitApproval = { tools: options.approveTools, risk: options.approveRisk };
  try {
    profile = resolveNativeChatProfile(options, trust.presetsDigest);
    options = { ...options, ...profile.effectiveOptions, ...presetChoices(options, profile.presetSnapshot) };
    validation = resolveNativeValidationSelection(options);
  } catch (error) {
    io.error(error instanceof Error ? error.message : "AMC could not set up this chat. Type amc chat --help."); io.fail(); return;
  }
  const entry = process.argv[1];
  if (entry === undefined) { io.error("The AMC CLI entrypoint is unavailable."); io.fail(); return; }
  const cwd = resolve(options.workspace);
  let selectedAgentId: string | null = null;
  // HP-29: the skills as the chat started; one written or changed since is held (and marked for review) on every line.
  const chatSkills = openSkillSessionGuard({ workspace: cwd, persist: false, ...(options.credentialsHome === undefined ? {} : { credentialsHome: options.credentialsHome }) });
  const skillNames = () => {
    chatSkills.checkAll(false);
    const catalog = governedSkillCatalog(workspaceSkillRoots(cwd, options.credentialsHome));
    return new Set([...catalog.skills, ...catalog.problems, ...catalog.held].map(skill => skill.name));
  };
  // Asked before the line editor exists: a readline left on stdin would also take the keys of a masked question (the
  // credential, the vault passphrase) into its line and history.
  const vaultPassphrase = await chatVaultPassphrase(cwd);
  const openVault = (): void => { if (vaultPassphrase !== null && !vaultStatus(cwd).unlocked) unlockVault(cwd, vaultPassphrase); }; openVault();
  const setup = await resolveChatSetup({ ...options, workspace: cwd }, chatSetupDeps(io));
  if (setup === null) return;
  if (setup.baseUrl !== undefined) [options, begun] = [{ ...options, baseUrl: setup.baseUrl }, { ...begun, baseUrl: setup.baseUrl }];
  let extensions: NativeExtensionManager;
  try {
    extensions = loadNativeExtensions({ workspace: cwd, manifestPaths: options.extension, expectedDigests: options.extensionPin,
      reservedCommands: [...NATIVE_INTERACTIVE_NAMES, ...skillNames()] });
  } catch (error) {
    io.error(error instanceof Error ? error.message : "Native extensions could not be loaded."); io.fail(); return;
  }
  let mcpNow = (): ChatRoute["mcp"] | null => null, helped = (): boolean => options.delegate === true;
  // A file of the same name goes first.
  const helpers = (): string[] => { try { return helped() ? [...readWorkspaceAgentDefinitions(cwd, options.credentialsHome).definitions.keys()].filter(name => !existsSync(join(cwd, name))) : []; } catch { return []; } };
  /** Where the files of this chat lie: in the folder, or in the copy of it that the chat works in. */
  let filesAt = (): string => cwd;
  const extras = chatExtras({ workspace: cwd, files: () => filesAt(), helpers, home: options.credentialsHome, servers: () => mcpNow()?.kept.map(({ name }) => name) ?? [], say: line => { io.log(line); }, error: line => { io.error(line); },
    question: prompt => question(prompt), names: () => { try { return [...skillNames(), ...extensions.prepareTurn().commands.map(command => command.name)]; } catch { return []; } } });
  const terminal = createInterface({ input: process.stdin, output: process.stdout, terminal: true, historySize: 500, escapeCodeTimeout: 100, completer: extras.complete });
  let asksMessage = false, stopping = false; const stepsKey = createStepsKey();
  let talk: ChatSteering | null = null;
  const waiting = createChatWaiting();
  /** Words that go back into the box, or are named when this terminal has none. */
  let returned: readonly string[] = [];
  const clipboard = createChatClipboard(), box = createChatBox({ terminal, keys: () => readChatKeys(cwd), output: process.stdout, setRaw: on => { process.stdin.setRawMode(on); }, search: plain ? searchQuestionsInLines : searchQuestions, say: line => { chatDisplay.aside(() => { wrapLine(line, process.stdout.columns ?? null).forEach(plainIo.log); }); },
    completes: extras.completes, offers: () => plain ? [] : [...commandRows(CHAT_COMMANDS), ...extras.rows()], picture: droppedPicture, clipboard: clipboard.picture, nextWay: () => { nextWay(); }, thoughts: () => { toggleThoughts(); }, steps: () => { chatDisplay.aside(() => { stepsKey(cwd, (child === null ? null : chatDisplay.record()) ?? chatId()).forEach(line => { plainIo.log(line); }); }); },
    // Ctrl+C belongs to the editor while it is open.
    edit: async words => { const cancelled = cancelActiveCommand; cancelActiveCommand = () => {}; try { return await editWords(words); } finally { cancelActiveCommand = cancelled; } },
    writing: () => !asks.waits() ? "between" : asksMessage ? "message" : null,
    shown: chatDisplay.hold, kept: () => chatDisplay.held() ? chatDisplay.flush : null,
    takeBack: () => waiting.takeBack()?.back(), stop: () => { cancelActiveCommand?.(); },
    earlier: () => {
      try { return earlierQuestions(cwd, selectedAgentId ?? "default", chatId()); }
      catch { io.log("AMC could not check the record of this folder, so only the questions of this chat come back."); return []; }
    } });
  above = box.above;
  const repeats = createChatEvery(terminal, line => { wrapLine(line, process.stdout.columns ?? null).forEach(io.log); }, print => { above(print); });
  const thinkingKey = (): string => inWords(keysFor("thinking", readChatKeys(cwd)));
  const toggleThoughts = (): void => {
    chatDisplay.aside(() => {
      const fresh = chatDisplay.unseenThoughts() !== null, on = chatDisplay.toggleThoughts(), id = child === null ? chatId() : null;
      let kept = "";
      // The answer that stands above, or the last one of an old chat.
      if (on && !fresh && id !== null) try { kept = lastThoughts(cwd, id); } catch { /* the line below is enough */ }
      if (kept !== "") plainIo.log(thoughtLines(kept, process.stdout.columns ?? null).join("\n"));
      wrapLine(on ? `What the AI thinks shows from now on${fresh || kept !== "" ? "" : ", when it writes it down"}. ${thinkingKey()} hides it.` : `What the AI thinks is hidden. ${thinkingKey()} shows it.`, process.stdout.columns ?? null).forEach(line => { plainIo.log(chalk.dim(line)); });
    });
  };
  /** Shift+Tab. A question waits until the change counts. */
  let nextWay = (): void => {}, turning: Promise<void> = Promise.resolve();
  let chatId = (): string | null => null;
  let mcpView = createNativeInteractiveMcpView();
  let closed = false, child: ChildProcess | null = null;
  let cancelActiveCommand: (() => void) | null = null;
  let notice: ChatNotice | null = null;
  const asks = createChatQuestions({ terminal, display: chatDisplay, box: () => box, notice: () => notice, closed: () => closed, forMessage: () => asksMessage });
  const { question, answer } = asks;
  const cancel = () => {
    if (cancelActiveCommand !== null) cancelActiveCommand();
    else terminal.close();
  };
  let leaveUntil = 0;
  // The key alone: a signal from outside ends the chat at once.
  terminal.on("SIGINT", () => {
    if (cancelActiveCommand !== null || Date.now() < leaveUntil) { cancel(); return; }
    // Out of a question of AMC, and back to the box.
    if (asks.waits() && !asksMessage) { process.stdout.write("\n"); asks.drop(); return; }
    leaveUntil = Date.now() + LEAVE_MS;
    wrapLine("Press Ctrl+C again to leave. AMC keeps this chat.", process.stdout.columns ?? null).forEach(io.log);
  });
  terminal.on("close", () => {
    closed = true;
    asks.drop();
    cancelActiveCommand?.();
  });
  process.on("SIGINT", cancel);
  /** This message goes out when the answer is there. */
  const wait = (message: WaitingMessage, why?: string): void => {
    waiting.add(message);
    if (!stopping) wrapLine(`${why === undefined ? "" : `${why} `}It waits until the answer is there.`, process.stdout.columns ?? null).forEach(io.log);
  };
  const programFor = (args: readonly string[], display: ChatProgramDisplay) => chatProgram(args, display, { workspace: cwd, entry, agentId: selectedAgentId, passphrase: vaultPassphrase, about: aboutYouEnvOf(told),
    needs: display.stream === true && mcpNow()?.needs ? JSON.stringify(mcpNow()!.needs) : null });
  const nextRun = createNextRun();
  // `display.stdin` is written to the child's stdin and closed (the turn prompt: `run -` reads it, so the entered text
  // is never an argv word and a bare "-" is a prompt, not a flag); without it the child's stdin is closed from the start.
  const execute = (args: readonly string[], display: ChatProgramDisplay = {}): Promise<{ code: number | null; stdout: string; truncated: boolean; cancelRequested: boolean; vaultLocked: boolean; serverNeeded: boolean }> => new Promise(resolveResult => {
    let vaultLocked = false, serverNeeded = false, truncated = false, cancelRequested = false, stdout = "";
    const interactiveApprovals = display.interactiveApprovals === true, stream = display.stream === true;
    let running: ChildProcess;
    try {
      const { key, start } = programFor(args, display);
      running = (stream ? nextRun.take(key) : null) ?? start();
    } catch { io.error("Could not start the AMC command."); resolveResult({ code: 1, stdout, truncated, cancelRequested, vaultLocked, serverNeeded }); return; }
    child = running;
    if (display.stdin !== undefined) {
      // A child that exits before reading (a refused flag) closes the pipe; that EPIPE is not this turn's outcome.
      running.stdin!.on("error", () => {});
      running.stdin!.end(display.stdin);
    }
    if (display.stream) mcpView = createNativeInteractiveMcpView();
    const currentMcpView = mcpView;
    const onMcpReceipt = (value: unknown) => currentMcpView.accept(value);
    if (display.stream) running.on("message", onMcpReceipt);
    const approvals = interactiveApprovals ? createNativeInteractiveApprovals({
      child: running, workspace: cwd, entry, agentId: selectedAgentId ?? "default", question, answer, ready: box.paused, log: io.log, error: io.error,
      unlockVault: openVault, leave: () => { terminal.close(); }
    }) : null;
    const askUser = display.askUser === true ? createNativeInteractiveAskUser({ child: running, workspace: cwd, question, ready: box.paused, log: io.log, error: io.error, unlockVault: openVault, opened: words => { returned = [...returned, words]; } }) : null;
    stopping = false;
    const steering = stream ? createNativeInteractiveSteering({ child: running, workspace: cwd, log: io.log, error: io.error, missed: wait,
      refused: (message, why) => { wrapLine(`${why} Your words stand in the box when the answer is there.`, process.stdout.columns ?? null).forEach(io.error); returned = [...returned, message.back()]; } }) : null;
    talk = steering;
    const requestCancel = () => {
      if (cancelRequested) return;
      cancelRequested = true; stopping = true;
      if (asks.waits()) process.stdout.write("\n"); // the question ends its line
      io.error("Stopping. A decision that is already recorded stays as it is.");
      // Abort the reviewer question synchronously, rather than waiting for close.
      // Do not force-kill the writer or automatically resubmit this task.
      asks.drop();
      if (approvals !== null) approvals.cancel();
      else running.kill("SIGINT");
    };
    cancelActiveCommand = requestCancel;
    running.stdout!.setEncoding("utf8"); running.stderr!.setEncoding("utf8");
    running.stdout!.on("data", (text: string) => {
      if (truncated) return;
      if (Buffer.byteLength(stdout) + Buffer.byteLength(text) > 8 * 1024 * 1024) {
        truncated = true; requestCancel(); return;
      }
      stdout += text;
    });
    running.stderr!.on("data", (text: string) => {
      if (text.includes(VAULT_LOCKED_PREFIX)) vaultLocked = true;
      if (stream && text.includes(MCP_NEEDED_WORDS)) serverNeeded = true;
      if (stream) chatDisplay.child(text);
      else { const said = text.trimEnd().split("\n").filter(line => !isSetupLine(line)).join("\n"); if (said !== "") io.error(said); }
    });
    running.once("error", () => { io.error("Could not start the AMC command."); });
    running.once("close", code => {
      void (async () => {
        let finalCode = code;
        running.removeListener("message", onMcpReceipt);
        steering?.close();
        if (talk === steering) talk = null;
        if (display.stream) currentMcpView.settled();
        askUser?.close();
        try { await approvals?.close(); }
        catch { io.error("Native approval cleanup did not complete cleanly; inspect the recorded request before continuing."); finalCode = 1; }
        finally {
          if (stream) above(chatDisplay.end);
          if (child === running) child = null;
          if (cancelActiveCommand === requestCancel) cancelActiveCommand = null;
          resolveResult({ code: finalCode, stdout, truncated, cancelRequested, vaultLocked, serverNeeded });
        }
      })();
    });
  });

  let sessionId = options.session ?? null, told: ChatTold = { style: null, aboutMe: true };
  let forkFrom = options.forkFrom ?? null, forkCopy = "whole" as ChatCopy | { readonly note: string };
  let previousSummary: NativeChatChildSummary | null = null, unresolvedOutcome = false, selectedHistory: NativeInteractiveSessionSummary | null = null;
  chatId = () => sessionId ?? forkFrom;
  /** The copy of the folder that the next question works in: the one of its chat, or the one that /worktree chose for a new chat. */
  let newCopy: string | undefined;
  const copyFor = (id: string | null): string | undefined => id === null ? newCopy : copyOfChat(cwd, id), folderCopy = () => copyFor(chatId());
  filesAt = () => { const copy = folderCopy(); return copy === undefined ? cwd : copyTop(cwd, copy); };
  /** Tool programs and helpers would work in the folder itself, so a chat in a copy has none. */
  const inPlace = (choices: NativeChatOptions, copy: string | undefined): NativeChatOptions => copy === undefined ? choices : { ...choices, mcp: false, helpers: "none" };
  const fixedTools = profile.presetSnapshot?.toolNames !== undefined, presetArgs = profile.presetId === null ? [] : nativeChatProfileArgv(profile, "chat");
  try {
    const guide: NativeFirstUseGuide = { ...setup.guide, provider: setup.provider as NativeFirstUseGuide["provider"] };
    if (guide.status !== "ready" || guide.nextAction === null) {
      const why = guide.status === "needs-model" ? NO_MODEL(setup.provider, ai => `amc chat --ai ${ai}`)
        : guide.status === "needs-credential" && guide.credential !== null ? NO_KEY(aiName(setup.provider), guide.credential.ref) : guide.status === "blocked" && guide.nextAction === null ? guide.message : null;
      if (why !== null) wrapLine(why, process.stdout.columns ?? null).forEach(io.log); // the reason alone: a person asked for a chat
      else io.log(renderNativeFirstUseGuide(guide));
      io.fail();
      return;
    }
    selectedAgentId = guide.agentId;
    /** What the person chose, without the defaults: another AI gets its own. */
    const own = { stop, maxSteps: saved?.maxSteps === undefined ? options.maxSteps : maxSteps, commandMinutes, commandOutputKb, helpers: options.helpers === "none" ? "none" : undefined }; // no limit of an old chat follows into the next one
    let typed: NativeChatOptions = { ...options, ...(options.session === undefined ? {} : { stop, maxSteps: own.maxSteps }), provider: guide.provider ?? undefined, ...(guide.provider === "stub" ? {} : { model: guide.model ?? undefined }) };
    let route: ChatRoute;
    // What was typed with --set counts for new chats and for the copy that this start makes.
    const toldOf = (goesOn: string | null): ChatTold => toldInChat(cwd, guide.agentId, goesOn, profile.presetSnapshot?.persona !== undefined, goesOn === null || goesOn === options.forkFrom ? options.set : undefined);
    try {
      told = toldOf(sessionId ?? forkFrom);
      await learnLocalModel(cwd, guide.provider!, guide.model, guide.baseUrl ?? options.baseUrl);
      route = readChatRoute({ workspace: cwd, options: inPlace(typed, folderCopy()), guide, own, savedTools: saved?.tools, explicitApproval, validation, fixedTools, presetArgs, servers: sessionId === null && (!opening.copy || saved === null) ? undefined : saved?.servers ?? null });
      if (opening.copy) forkCopy = chatCopyFor(cwd, forkFrom!, { provider: route.provider, model: route.model, tools: route.tools, ...(opening.written && { written: true }) }, opening.instead ?? "Go on with it in the browser.");
      if (opening.browser && opening.written && forkCopy === "whole") forkCopy = "written";
      const thinking = [options.effort, options.thinking, options.reasoningEffort, options.thinkingBudget].some(given => given !== undefined);
      assertForOneStart(options.set, { ...(options.session === undefined ? {} : { session: options.session }), thinking }, { provider: route.provider, tools: route.tools, model: guide.model, workspace: cwd, agentId: guide.agentId, ownInstruction: told.style === null });
    } catch (error) { io.error(error instanceof Error ? error.message : "Invalid reasoning or route options."); io.fail(); return; }
    for (const note of route.notes) wrapLine(note, process.stdout.columns ?? null).forEach(part => { io.log(part); });
    mcpNow = () => route.mcp; loads = () => programHere(route.provider); goOn = id => shortCommands(cwd, guide.agentId, id, passedFlags()).resume; freshCopy = id => route.freshCopy(id); helped = () => options.delegate === true || route.options.helpers !== undefined;
    // A chat is bound to the programs that it began with.
    if (route.mcp.copy && sessionId !== null) { forkFrom = sessionId; sessionId = null; }
    const planRefusal = () => chatPlanRefusal({ tools: route.tools, delegate: options.delegate === true && options.delegateScope !== "READ_ONLY", validating: validation !== undefined });
    const planStart = initialPlanMode(cwd, options, planRefusal());
    let planMode = planStart.on, leaving = false;
    if (options.plan === true && planRefusal() !== null) { io.error(planRefusal()!); io.fail(); return; }
    const routeArgs = (switches = route.args) => { const copy = route.tools === "workspace" ? folderCopy() : undefined; return [...switches, ...route.mcp.args, ...nativeChatProfileArgv(profile, "run", told.style), ...(copy === undefined ? [] : ["--copy", copy])]; };
    const chatProfileArgs = [...(options.trustWorkspace === true ? ["--trust-workspace"] : []), ...nativeChatProfileArgv(profile, "chat")];
    /** Address, key and way of asking as they count now. What a preset brought in is left to the preset. */
    const passedFlags = (): string[] => {
      const now = (key: "baseUrl" | "credential" | "approvalMode") => typed[key] === options[key] ? begun[key] : typed[key];
      return ([["--base-url", now("baseUrl")], ["--credential", now("credential")], ["--credentials-file", begun.credentialsFile], ["--credentials-home", begun.credentialsHome],
        ["--approval-mode", now("approvalMode")], ["--approve-tools", begun.approveTools], ["--approve-risk", begun.approveRisk]] as const).flatMap(([flag, value]) => value === undefined ? [] : [flag, value]);
    };
    const resumeCommand = (id: string, full = false) => renderNativeGuideCommand({ cwd, argv: ["amc", "agent-loop", "chat",
      ...(full ? [...route.args, ...(loadChatSettings(cwd, id) === null ? route.mcp.args : [])] : ["--agent", guide.agentId, ...passedFlags(), ...(options.unsafeUnconfinedShell === true ? ["--unsafe-unconfined-shell"] : []),
        ...(options.webSearchSearxng === undefined ? [] : ["--web-search-searxng", options.webSearchSearxng]), ...route.mcpArgs, ...route.validationArgs]),
      ...withHelpers(chatProfileArgs, route.options.helpers, "chat"), ...(planMode ? ["--plan"] : []), ...nativeExtensionRunArgv(extensions), "--session", id] });
    /** Short when the next start finds every choice of this one by itself, else with every switch. */
    const commandsFor = (id: string): ReturnType<typeof shortCommands> => {
      const typedNow = [...passedFlags(), ...(planMode ? ["--plan"] : [])], short = shortCommands(cwd, guide.agentId, id, typedNow);
      const comesBack = !options.set?.some(one => one.split("=")[0]!.trim() !== "chat.helpers") && comesBackByItself([...route.args, ...chatProfileArgs, ...nativeExtensionRunArgv(extensions)], typedNow, loadChatSettings(cwd, id));
      return comesBack ? short : { ...short, resume: resumeCommand(id, true) };
    };
    const toolsetNow = () => checkToolsetReadiness(cwd, options.unsafeUnconfinedShell === true ? { unconfinedShell: "cli-flag" } : {});
    let confinementShown = false, endShown = "";
    /** The last question and answer of an old chat, so its answers are not repeated with the next one. */
    const showEnd = (id: string, asCopy: boolean): void => {
      let lines: string[];
      try { lines = lastWords(cwd, id, process.stdout.columns ?? null, asCopy); }
      catch { io.error("AMC could not read the last words of this chat."); return; }
      lines.forEach(io.log);
      if (lines.length > 0) endShown = id;
      const copy = copyOfChat(cwd, id); say(`/inspect shows all of it.${copy === undefined || copyStands(cwd, copy) ? " Your next question goes on from here." : ""}`);
    };
    const say = (line: string) => { for (const part of wrapLine(line, process.stdout.columns ?? null)) io.log(part); };
    const pro = seesAll(cwd);
    const facts = (): ChatFacts => ({ workspace: cwd, route, typedTools: options.tools, preset: profile.presetId, delegate: options.delegate === true, unconfined: options.unsafeUnconfinedShell === true, sessionId, forkFrom, folderCopy: folderCopy(),
      extensions: extensions.list().map(item => item.id), checks: validation?.checks.map(check => check.title) ?? [], plan: !planMode ? null : planStart.restored ? PLAN_MODE_RESTORED : PLAN_MODE_ON });
    factLines(facts(), pro).forEach((line, at) => { say(at === 0 ? chalk.bold(line) : line); });
    route.mcp.says.forEach(say);
    if (opening.words !== null) say(forkCopy === "written" ? `${opening.words} ${STEPS_STAY}` : opening.words);
    else if (forkFrom !== null) say(`This chat goes on here in a copy. The old chat stays as it is.${forkCopy === "written" ? ` ${STEPS_STAY}` : ""}`);
    route.aiNotes.forEach(say);
    let withoutRules = agentRulesNote(cwd, guide.agentId);
    [...withoutRules, ...startNotes(cwd, route.tools, told, options.credentialsHome)].forEach(say);
    const old = options.session ?? options.forkFrom;
    if (old !== undefined) showEnd(old, forkFrom !== null);
    keyLines(pro, process.env.TERM === "dumb" ? null : inWords(keysFor("line", readChatKeys(cwd)))).forEach(line => { say(chalk.dim(line)); });
    interface Place { readonly route: ChatRoute; readonly typed: NativeChatOptions; readonly sessionId: string | null; readonly selectedHistory: NativeInteractiveSessionSummary | null; readonly previousSummary: NativeChatChildSummary | null; readonly planMode: boolean; readonly forkFrom: string | null; readonly forkCopy: typeof forkCopy; readonly told: ChatTold }
    const here = (): Place => ({ route, typed, sessionId, selectedHistory, previousSummary, planMode, forkFrom, forkCopy, told });
    /** The chat before the copy that waits, or before the old chat that was opened. It goes on when nothing comes of that. */
    let before: Place | null = null;
    const copyOf = (id: string, was: Place, copy: typeof forkCopy): void => { if (before === null || forkFrom === null) before = was; forkFrom = id; forkCopy = copy; };
    const back = (): void => {
      const was = chatId(); smallAhead = null;
      if (before === null) forkFrom = null;
      else ({ route, typed, sessionId, selectedHistory, previousSummary, planMode, forkFrom, forkCopy, told } = before);
      before = null; if (chatId() !== was) repeats.otherChat(); // the chat before is another one: a question that comes again stays behind
    };
    const aiNow = () => route.provider === "stub" ? "made-up answers" : `${escapeTerminalControls(route.model)} (${companyName(route.provider)})`;
    /** A new chat passes undefined to read the folder's current tool programs. A change of AI keeps the chat's list. `copy`: the one that the chat works in, undefined for the folder itself. `goesOn`: this chat goes on with these choices. */
    const choose = (choices: NativeChatOptions, ai: NativeFirstUseGuide, savedTools: string, servers: ChatRoute["servers"] | null | undefined, copy: string | undefined, goesOn = false): void => {
      route = readChatRoute({ workspace: cwd, options: inPlace(choices, copy), guide: ai, own, savedTools, explicitApproval, validation, fixedTools, presetArgs, servers, ...(goesOn && { before: { id: chatId(), stops: route.stops } }) }); typed = choices;
    };
    /** The address and the key that the person began with. They count only for that company. */
    const placeOf = (provider: string | null | undefined) => provider === guide.provider ? { baseUrl: options.baseUrl, credential: options.credential } : { baseUrl: undefined, credential: undefined };
    /** The address and the key for these choices. Asks nothing. */
    const guideFor = async (choices: NativeChatOptions, baseUrl?: string): Promise<NativeFirstUseGuide> => {
      const known = [route.guide, guide].find(one => one.provider === choices.provider && (baseUrl === undefined || baseUrl === (one.baseUrl ?? usualBase(choices.provider))));
      if (choices.provider && choices.model) await learnLocalModel(cwd, choices.provider, choices.model, baseUrl ?? known?.baseUrl ?? placeOf(choices.provider).baseUrl);
      if (known !== undefined) return { ...known, model: choices.model ?? known.model };
      const found = await inspectNativeFirstUse({ ...choices, workspace: cwd, agentId: guide.agentId, baseUrl, credential: undefined });
      if (found.status === "needs-credential" && found.credential !== null) throw new Error(`No key for ${companyName(found.provider ?? "")} is saved. This command saves it: amc credentials set ${found.credential.ref}`);
      if (found.status !== "ready") throw new Error(found.message);
      return found;
    };
    const openChat = async ({ chat, address }: NativeChatRow, asked: boolean): Promise<void> => {
      const itsCopy = copyToGoOnIn(cwd, chat.sessionId), { settings: kept, browser, asks } = chatBegun(cwd, chat.sessionId), copy = asked || browser, now = here(), was = forkFrom !== null && before !== null ? before : now;
      if (!copy) assertNativeInteractiveSelection(cwd, guide.agentId, chat);
      if (browser) say(BROWSER_COPY);
      const choices = { ...(kept === null ? typed : withChatSettings({ ...withoutChatSettings(typed), ...own }, kept)), ...(copy ? { session: undefined, forkFrom: chat.sessionId, asBegun: true as const } : { session: chat.sessionId, forkFrom: undefined, approvalMode: options.approvalMode }), ...(options.approvalMode === undefined && options.approveTools === undefined ? asks : {}) };
      const at = addressBegun(cwd, kept?.provider, address), found = await guideFor(choices, at);
      const tools = kept?.tools ?? route.tools, how = copy ? chatCopyFor(cwd, chat.sessionId, { provider: found.provider!, model: found.model, tools }) : null;
      choose({ ...choices, ...(found.provider !== route.provider && placeOf(found.provider)), ...(at !== undefined && { baseUrl: found.baseUrl ?? undefined, credential: found.credential?.ref }) }, found, tools, kept?.servers ?? null, itsCopy);
      let its = how;
      if (its === null && route.mcp.copy) try { its = chatCopyFor(cwd, chat.sessionId, { provider: found.provider!, model: found.model, tools }); } catch (error) { ({ route, typed } = now); throw error; }
      smallAhead = null; if (chat.sessionId !== chatId()) repeats.otherChat(); // the same chat, or a copy of it, keeps its question
      selectedHistory = its === null ? chat : null; sessionId = its === null ? chat.sessionId : null; previousSummary = null; forkFrom = null; told = toldOf(chat.sessionId);
      before = was;
      if (its !== null) { forkFrom = chat.sessionId; forkCopy = its; }
      const planned = initialPlanMode(cwd, { session: chat.sessionId }, planRefusal()).on;
      planMode = planRefusal() === null && (planned || planMode);
      say(`${kept === null ? "AMC does not know which AI this chat was begun with. It" : "This chat"} goes on with ${aiNow()}${route.tools === "workspace" ? ` and the tools for this folder. AMC ${route.approvalMode === "refuse" ? "refuses what needs a yes" : `asks ${route.approvalMode === "untrusted" ? "before everything" : "as usual"}`} here` : ""}.`);
      if (itsCopy !== undefined) say(inCopyWords(cwd, itsCopy));
      if (planMode) say(planned ? PLAN_MODE_RESTORED : PLAN_MODE_ON);
      [...route.mcp.says, ...route.aiNotes].forEach(say);
      if (!told.aboutMe) say(NOT_ABOUT_ME);
      showEnd(chat.sessionId, its !== null);
    };
    const goOnWith = async (next: ChatAiChange, agree?: (stepsStay: boolean) => Promise<boolean>): Promise<boolean> => {
      const was = here(), id = sessionId ?? forkFrom, provider = next.provider ?? route.provider, other = provider !== route.provider;
      // With tools, DeepSeek reads earlier steps only with its own thoughts beside them.
      const fresh = { ...withoutChatSettings(typed), tools: typed.tools, onlyTools: typed.onlyTools, maxSteps: typed.maxSteps, stop: typed.stop, commandMinutes: route.options.commandMinutes, commandOutputKb: route.options.commandOutputKb, helpers: typed.helpers ?? route.options.helpers, ...placeOf(provider), ...(provider === "deepseek" && id !== null && route.tools !== "none" ? { effort: "off" } : {}) };
      const { options: choices, notes }: { readonly options: NativeChatOptions; readonly notes: readonly string[] } = leaveUnfit({ ...(other ? fresh : typed), ...(next.effort === undefined ? {} : { thinking: undefined, reasoningEffort: undefined, thinkingBudget: undefined }), ...next, provider }, provider, next.model ?? route.model, other ? null : { tools: route.tools, workspace: cwd, agentId: guide.agentId });
      const found = await guideFor(choices, next.baseUrl), pageChange = forkFrom !== null && (other || found.model !== route.model) && chatBegun(cwd, forkFrom).browser;
      const copy = id === null ? null : forkFrom !== null && (typeof forkCopy === "object" || forkCopy === "written") ? forkCopy : pageChange ? "written" : chatCopyFor(cwd, id, { provider, model: found.model, tools: route.tools, ...(agree && { written: true }) });
      choose(choices.session === undefined || id === null ? choices : { ...choices, session: undefined, forkFrom: id, asBegun: true, maxSteps: route.maxSteps, stop: route.stops }, found, route.tools, route.servers, folderCopy(), true); const chosen = { route, typed }; ({ route, typed } = was);
      if (agree !== undefined && !await agree(copy === "written")) return false; ({ route, typed } = chosen); // what AMC refuses comes before the question
      // With another way of asking the tool programs can stay out, or come back.
      if (JSON.stringify(was.route.mcp.kept) !== JSON.stringify(route.mcp.kept)) route.mcp.says.filter(line => !line.startsWith("This chat began")).forEach(say);
      notes.forEach(say);
      const address = other ? otherAddress(route) : null;
      if (address !== null) say(address);
      if (id !== null) { copyOf(id, was, copy!); say(`Your next question goes on ${typeof copy === "object" ? "from the short form" : `in a copy${copy === "whole" ? "" : " of the words"} of this chat${copyEnd(cwd, id)}`}. The chat until now stays as it is.`); }
      route.aiNotes.filter(note => next.model !== undefined || !was.route.aiNotes.includes(note)).forEach(say);
      return true;
    };
    /** What counts from the next question on. What a recorded chat was begun with changes only in a copy of it. */
    const change = ({ folderCopy: place, ...next }: ChatChange): readonly string[] => {
      // A refused copy and refused choices leave everything as it was.
      const from = next.chat === null ? folderCopy() : undefined, to = place !== true ? place : from !== undefined && copyStands(cwd, from) ? from : undefined, left = to === undefined ? from : undefined, was = here(), copy = sessionId !== null && forkFrom === null && (next.servers !== undefined || next.copy) ? chatCopyFor(cwd, sessionId, { provider: route.provider, tools: route.tools, ...(next.copy === "written" && { written: true }) }) : null;
      const goOnInCopy = () => { if (sessionId !== null && copy !== null && forkFrom === null) copyOf(sessionId, was, copy); };
      if (next.servers !== undefined) {
        choose({ ...typed, mcp: typed.mcp === false ? undefined : typed.mcp }, route.guide, route.tools, next.servers, folderCopy(), true);
        if (JSON.stringify(was.route.mcp.kept) !== JSON.stringify(route.mcp.kept)) goOnInCopy();
      }
      if (next.plan !== undefined) planMode = next.plan;
      if (next.style !== undefined) told = { ...told, style: next.style };
      if (next.chat !== undefined) {
        smallAhead = null;
        choose({ ...typed, ...own, session: next.chat?.sessionId, ...(next.chat === null ? { forkFrom: undefined } : {}) }, route.guide, route.tools, next.chat === null ? undefined : loadChatSettings(cwd, next.chat.sessionId)?.servers ?? null, next.chat === null ? to : copyFor(next.chat.sessionId));
        newCopy = to;
        repeats.otherChat(); selectedHistory = next.chat; sessionId = next.chat?.sessionId ?? null; forkFrom = null; before = null; previousSummary = null; told = toldOf(sessionId);
      }
      if (next.copy) goOnInCopy();
      if (next.copy === false && forkFrom !== null) back();
      return [...(place === true && to !== undefined ? [inCopyWords(cwd, to)] : left === undefined ? [] : [`The new chat works in your folder itself, not in ${left}. This starts one there again: /worktree ${left}`]), ...(next.servers === undefined && next.chat === undefined ? [] : route.mcp.says), ...route.aiNotes.filter(note => !was.route.aiNotes.includes(note))];
    };
    const statusLines = (all: boolean): StatusLine[] => {
      const toolset = route.tools === "workspace" && folderCopy() === undefined ? toolsetNow() : null;
      if (!all && !pro) return shortStatus({ facts: facts(), toolset, summary: previousSummary, context: chatDisplay.context(), commands: sessionId === null ? null : commandsFor(sessionId) });
      const shell = toolset === null ? null : `Shell: ${toolset.shell.offered ? `offered, ${toolset.shell.boundary ?? "UNCONFINED"}` : "not offered"}${toolset.shell.reason ? ` (${toolset.shell.reason})` : ""}. File tools: limited by policy; process confinement: ${toolset.sandboxReason ?? "unknown"}.`;
      const known = sessionId ?? forkFrom;
      return renderStatusLines({ scope: factLines(facts(), true), notes: toolset === null ? [] : toolsetNotes(toolset), shell, summary: previousSummary,
        resume: sessionId === null ? null : resumeCommand(sessionId, true), verify: known === null ? null : renderNativeVerifyHint(cwd, known) }).map(line => /^(Continue in this folder|Check the record):/.test(line) ? { copy: line } : { say: line });
    };
    const commandView: ChatCommandView = { workspace: cwd, agentId: guide.agentId,
      get provider() { return route.provider; }, get tools() { return route.tools; }, get style() { return told.style; }, get aboutMe() { return told.aboutMe; }, get model() { return route.model; }, get sessionId() { return sessionId ?? forkFrom; }, get copyWaits() { return forkFrom !== null; }, get summary() { return previousSummary; },
      say, log: io.log, error: io.error, question, switches: () => withHelpers(routeArgs(), route.options.helpers, "chat"), change,
      servers: { home: options.credentialsHome, get now() { return route.mcp.kept; }, get named() { return route.namedMcp; }, last: () => mcpView.render() },
      ...goalParts({ workspace: cwd, validation, verifyOnStop: options.verifyOnStop, current: () => { assertNativeChatProfileCurrent(profile); }, asks: () => asksHere(), switches: () => [...routeArgs(route.argsWith(stopsThisMonth(cwd, route, null))), ...nativeExtensionRunArgv(extensions)], execute }),
      amc: async (words, input) => {
        if (child !== null) throw new Error("This has to wait until the answer is there.");
        if (!plain) chatDisplay.busy("Working");
        return execute(words, input === undefined ? {} : { stdin: input }).finally(chatDisplay.clear);
      },
      pick: async (message, rows) => {
        chatDisplay.clear();
        const chosen = plain ? null : box.choose(signal => searchList(message, rows.map(row => row.name), signal));
        if (chosen !== null) return rows[await chosen ?? -1]?.value ?? null;
        rows.slice(0, 20).forEach((row, at) => { say(`${at + 1}. ${escapeTerminalControls(row.name)}`); });
        if (rows.length > 20) io.log(`The list has ${rows.length - 20} more. Their numbers count too.`);
        const taken = (await question(`${message} Type a number (Enter cancels): `))?.trim();
        if (!taken) return null;
        const row = /^[1-9][0-9]*$/.test(taken) ? rows[Number(taken) - 1] : undefined;
        if (row === undefined) throw new Error("This number is not in the list.");
        return row.value;
      },
      send: async (words, extra) => {
        if (closed || leaving) throw new Error("This chat has ended.");
        await ask(words, false, extra);
      },
      later: words => { waiting.add(plainMessage(words)); },
      own: { commands: CHAT_COMMANDS, extensions, get plan() { return { on: planMode, refusal: planRefusal() }; },
        scope: () => factLines(facts(), pro), status: statusLines, free: () => costsNothing(cwd, route), waiting: waiting.show, every: repeats, wish: () => offers.wish(), record: () => (child === null ? null : chatDisplay.record()) ?? sessionId ?? forkFrom, open: openChat, openVault, small: { get waits() { return smallAhead !== null; }, wait: give => { smallAhead = give; } }, credentialsHome: options.credentialsHome, credentialsFile: options.credentialsFile, goOnWith, firstChoice: () => box.choose(() => chatSetupDeps(io).choose!({ workspace: cwd, agentId: guide.agentId, credentialsHome: options.credentialsHome, credentialsFile: options.credentialsFile }, true)),
        until: async (label, work) => {
          const held = cancelActiveCommand;
          if (plain) say(`${label}.`); else chatDisplay.busy(label);
          try { return await Promise.race([work, new Promise<null>(stop => { cancelActiveCommand = () => { stop(null); }; })]); }
          finally { cancelActiveCommand = held; chatDisplay.clear(); }
        },
        fill: chatDisplay.context, goOnFrom: note => { const id = sessionId ?? forkFrom; if (id !== null) copyOf(id, here(), { note }); },
        get asking() { return { mode: route.approvalMode, refusal: explicitApproval.tools !== undefined || explicitApproval.risk !== undefined ? "This chat was started with --approve-tools, so what asks first stays as it is. Start a new chat to change it."
          : profile.presetId !== null ? "This chat follows a signed preset, so what asks first stays as it is. Start a new chat to change it." : null }; },
        write: async words => { if (process.env.TERM === "dumb") throw new Error("This terminal cannot put the words back into the box, so AMC opens no editor here."); returned = [await box.write(words)]; },
        makeAccount: () => box.choose(() => accountAtTerminal(entry, cwd)), leave: () => { leaving = true; } } };
    const asksHere = () => route.approvalClass !== undefined || route.modeGated, offers = chatOffers({ folder: () => route.tools === "workspace" && folderCopy() === undefined, helpers: () => helped(), aboutMe: () => told.aboutMe });
    const runDisplay = (): ChatProgramDisplay => ({ interactiveApprovals: asksHere(), askUser: route.tools === "workspace", stream: true });
    const runArgs = (extra: readonly string[] = []): string[] => ["agent-loop", "run", ...withHelpers(routeArgs(route.argsWith(stopsThisMonth(cwd, route, forkFrom === null ? sessionId : null))), route.options.helpers), ...(planMode ? ["--plan"] : []), ...nativeExtensionRunArgv(extensions),
      ...(asksHere() ? ["--interactive-approvals"] : []), ...(route.tools === "workspace" ? ["--interactive-ask-user"] : []),
      "--keep-open", "--json", "--stream", ...extra,
      ...(forkFrom !== null ? typeof forkCopy === "object" ? ["--continue-from", forkFrom, "--note", forkCopy.note] : ["--fork-from", forkFrom, ...copyFlags(forkCopy)] : sessionId === null ? [] : ["--session", sessionId]), "--", "-"];
    /**
     * One question to the AI and its answer. `named`: the words begin with the /name of a skill or of an add-on. `sent`
     * puts pasted text in place of its marks, after the files that the person named are attached.
     */
    const ask = async (words: string, named: boolean, extra: readonly string[] = [], sent: Sent = plainMessage(words), taken?: TakenExtras): Promise<void> => {
      const called = named ? [] : helpers();
      let prompt = sent.whole(callHelpers(words, called)), pictures = sent.pictures ?? [], notes: readonly string[] = [];
      if (!named) {
        // The program that answers would take these words for the /name of a skill.
        if (sent.whole(words) !== words && /^\s*\//.test(prompt)) prompt = `Pasted text:\n${prompt}`;
        const attached = await attachAllowedFiles(cwd, filesAt(), words, [], new Set([...taken?.pages ?? [], ...called]), guide.agentId);
        prompt = [prompt + attached.prompt.slice(words.length), ...(taken?.texts ?? [])].join("\n\n");
        pictures = [...pictures, ...attached.pictures]; ({ notes } = attached);
      }
      const along = await picturesFor(pictures, route.sees, route.provider);
      if (along.refusal !== null) { wrapLine(along.refusal, process.stdout.columns ?? null).forEach(io.error); returned = [...returned, sent.back()]; return; }
      [...notes, ...along.notes].forEach(say); prompt = [prompt, ...along.texts].join("\n\n"); pictures = along.files;
      try {
        assertNativeChatProfileCurrent(profile);
        const extensionTurn = extensions.prepareTurn();
        const skills = skillNames();
        if (extensionTurn.commands.some(command => skills.has(command.name))) { io.error("An extension command now conflicts with an installed skill. Unload the conflicting extension before continuing."); return; }
        if (named) {
          const expanded = extensions.expandCommand(prompt.trim());
          if (expanded === null) {
            const skill = await withItsChange(prepareSkillTurn({ workspace: cwd, prompt: prompt.trim(), amcHome: options.credentialsHome, acceptedBy: "cli", guard: chatSkills }), { workspace: cwd, chat: sessionId ?? forkFrom ?? undefined, folder: route.tools === "workspace", folderCopy: folderCopy() });
            if (!skill.ok) {
              const name = words.trim().slice(1).split(/\s/, 1)[0]!;
              // "*" stands for skills that could not be looked up, so then the reason of the skills counts.
              io.error(skills.has(name) || [...skills].some(one => one.startsWith("*")) ? skill.reason
                : unknownCommand(name, [...NATIVE_INTERACTIVE_NAMES, ...skills, ...extensionTurn.commands.map(one => one.name)]));
              return;
            }
            // Preserve the slash command: the child resolves and records its own
            // skill context alongside workspace instructions and extensions.
          } else {
            prompt = expanded.prompt;
            io.log(`Using signed command ${expanded.extensionId}/${expanded.command}; manifest ${expanded.manifestDigest}.`);
          }
        }
      } catch (error) { io.error(error instanceof Error ? error.message : "The selected native composition changed."); io.fail(); return; }
      if (selectedHistory !== null) {
        try { assertNativeInteractiveSelection(cwd, guide.agentId, selectedHistory); }
        catch (error) { io.error(escapeTerminalControls(error instanceof Error ? error.message : "Session selection changed; use /resume again.")); return; }
      }
      const around = proxyProblem(cwd, process.env, route.provider);
      if (around !== null) { io.error(around); return; }
      let args: string[];
      try { args = runArgs([...extra, ...pictures.flatMap(path => ["--image", path])]); }
      catch (error) { wrapLine((error as Error).message, process.stdout.columns ?? null).forEach(io.error); returned = [...returned, sent.back()]; return; } // the month is used up
      // Each message reads the rules of the agent anew, so an open chat that loses them says it too, once.
      const had = withoutRules.length === 0; withoutRules = agentRulesNote(cwd, guide.agentId); if (had) withoutRules.forEach(say);
      chatDisplay.beginTurn();
      // Once per chat, from this process's own readiness check (never from the child's output); not on a resumed session.
      if (!confinementShown && route.tools === "workspace" && options.session === undefined) {
        confinementShown = true;
        const toolset = toolsetNow(), notice = fenceMatters(pro, toolset) ? toolsetConfinementNotice(toolset) : null;
        // A notice, not an error: written to the terminal's error stream as the child's own notice used to be.
        if (notice !== null) above(() => { for (const part of wrapLine(notice, process.stdout.columns ?? null)) process.stderr.write(`${chalk.dim(part)}\n`); });
      }
      if (plain) io.log(`Working (${route.provider}/${route.model}); Ctrl+C cancels.`);
      else chatDisplay.busy(`Working · ${route.provider}/${route.model}`);
      const priorSession = sessionId, pendingFork = forkFrom, asked = Date.now();
      notice?.works();
      const outcome = await execute(args, { ...runDisplay(), stdin: named ? prompt : typedCommands.goAlong(prompt) }).finally(() => { notice?.ends(); });
      if (outcome.code !== 0 && !outcome.vaultLocked && (before !== null || outcome.stdout.trim() === "" || chatDisplay.failure() === RECORD_BROKEN) && nothingWasSent(cwd, asked, pendingFork === null ? priorSession : null, chatDisplay.failure())) {
        if (!outcome.cancelRequested) {
          const other = before !== null, why = refusedInWords(cwd, pendingFork ?? priorSession, chatDisplay.failure(), other || pendingFork !== null);
          if (other) back();
          io.error(ownSentence(other ? `${why} ${sessionId === null && forkFrom === null ? "Your next question starts a new chat" : "The chat before it goes on"} with ${aiNow()}.` : why));
          if (!other) io.fail();
          else if (pendingFork === null) { say("A copy of the old chat can go on:"); io.log(`  ${renderNativeGuideCommand({ cwd, argv: ["amc", "agent-loop", "chat", "--fork-from", priorSession!] })}`); }
        }
        returned = [...returned, sent.back()]; return;
      }
      const result = parseNativeChatResult({ stdout: outcome.stdout, truncated: outcome.truncated,
        requestedSessionId: priorSession, forkFrom: pendingFork, previousSummary, childVaultLocked: outcome.vaultLocked });
      if (!result.ok) {
        const old = pendingFork ?? priorSession, gone = old !== null && outcome.code !== 0 && outcome.stdout.trim() === "" && result.code === "RESULT_INVALID" ? recordGone(cwd, old) : null;
        // The program could not begin: there is nothing to guess about, and the words are not lost.
        if (gone !== null) { if (before !== null) back(); io.error(ownSentence(gone)); returned = [...returned, sent.back()]; return; }
        unresolvedOutcome = true; leaving = true; io.fail();
        if (!outcome.serverNeeded) io.error(result.code === "VAULT_LOCKED" ? result.message : ownSentence(`${result.message} This chat stops here, and AMC asks nothing again by itself. What AMC recorded: amc sessions list (${result.code})`));
        return; // For a tool program that is needed, the line above names it and the way on.
      }
      const summary = result.summary;
      const previous = pendingFork === null && previousSummary?.sessionId === summary.sessionId ? previousSummary : null;
      const freshEndings = summary.endings.slice(previous?.endings.length ?? 0);
      sessionId = summary.sessionId;
      selectedHistory = null; forkFrom = null; before = null;
      saveChatSettings(cwd, sessionId, { ...route.settings, ...(told.style === null ? {} : { style: told.style }), ...(told.aboutMe ? {} : { aboutMe: "off" }) });
      for (const line of renderNativeInteractiveToolResults(cwd, sessionId, chatDisplay.steps())) io.log(line);
      // The live text already shown is the reply when it matches the recorded one; otherwise the recorded reply is shown.
      const fresh = summary.assistantText.slice(previous?.assistantText.length ?? 0);
      const flat = (value: string) => value.replace(/\s+/g, " ").trim();
      const live = flat(chatDisplay.liveText()), halted = outcome.cancelRequested || freshEndings.at(-1)?.reason === "cancelled";
      // A resumed session's first summary also carries its earlier replies, ahead of what streamed now. A stopped answer can end at another word on the screen than in the record.
      const split = live === "" ? -1 : fresh.findIndex((_, at) => { const text = flat(fresh.slice(at).join(" ")); return text === live || (halted && text !== "" && (text.startsWith(live) || live.startsWith(text))); });
      const shownLive = split >= 0;
      // A copy and an old chat hold older answers. They are no answer to this question.
      const found = shownLive || previous !== null || (pendingFork ?? priorSession) === null || hasAnswer(cwd, sessionId), limited = chatDisplay.failure() === RUN_LIMIT, noAnswer = found !== true || (limited && live === "");
      if (found === null) say("AMC could not read the record of this chat, so it cannot show which answer belongs to this question.");
      // Earlier replies of a session this chat already showed (a /model fork) are not repeated.
      const unshown = noAnswer ? [] : shownLive ? ((pendingFork !== null && previousSummary !== null) || endShown === (pendingFork ?? priorSession) ? [] : fresh.slice(0, split)) : fresh;
      if (unshown.length > 0) {
        io.log(shownLive ? "Earlier replies in this session:" : live === "" ? "Recorded reply:" : "Recorded reply (it differs from the live text above, which was only a preview):");
        for (const block of unshown) for (const line of renderMarkdown(block, process.stdout.columns ?? null)) io.log(line);
      }
      previousSummary = summary;
      const ending = freshEndings.at(-1), cancelled = outcome.cancelRequested || ending?.reason === "cancelled", plan = planMode && !cancelled ? planReady(cwd, sessionId, ending) : null;
      // Also when a question for a yes ended the answer: after a stop nothing goes out by itself.
      if (cancelled) stopping = true;
      repeats.answered(ending?.reason === "complete" && !outcome.truncated && !noAnswer);
      const check = checkEnd(summary, ending, outcome);
      check.lines.forEach(say);
      if (!limited || ending !== undefined) say(`${route.provider === "stub" ? "Made-up answers" : route.model} · ` + renderTurnFooter({ recorded: plan?.text !== undefined || shownLive || (!noAnswer && fresh.length > 0), turn: ending?.turn, ending: plan !== null ? "ended with a plan" : ending?.reason, usage: summary.usage, context: chatDisplay.context(), free: costsNothing(cwd, route), unchecked: changedUnchecked(cwd, summary, ending?.turn) }));
      const thought = chatDisplay.unseenThoughts();
      if (thought !== null) say(chalk.dim(`The AI thought for ${thought} second${thought === 1 ? "" : "s"}. ${process.env.TERM === "dumb" ? "/show thinking" : thinkingKey()} shows it.`));
      // The usage, diagnostics and validation blocks print for a turn that did not finish cleanly; otherwise /status has them.
      const stopped = (limited || ending?.reason === "cancelled") && !outcome.truncated && summary.driverStatus !== "failed";
      // Exit code 6 with every step on the screen: each line said what was refused, so one more line comes only when an end is not known.
      const seen = outcome.code === 6 && ending?.reason === "complete" && !outcome.cancelRequested && !outcome.truncated && summary.driverStatus !== "failed" && chatDisplay.record() !== null;
      // An AI that did not answer has a reason in the record, and that is one sentence.
      const noReply = ending?.reason === "error" && !outcome.cancelRequested && !outcome.truncated ? stoppedAnswer(summary, ending.turn, chatDisplay.failure(), pendingFork !== null) : null;
      if (!stopped && !seen && !check.alone && noReply === null && !((plan !== null || (outcome.code === 0 && ending?.reason === "complete")) && summary.driverStatus !== "failed")) for (const line of sessionDetailLines(summary)) io.log(line);
      if (route.tools === "workspace" && chatDisplay.record() === null) for (const line of renderSessionLists(cwd, sessionId)) io.log(line);
      // Exit codes 3-6 (cancelled, bounded, blocked, side effects unsettled; src/cli/agentLoopOutputOptions.ts) are recorded outcomes, not failed
      // turns. 3-5 show in the recorded ending below; 6 is a `complete` ending whose session side effects did not settle, so the code itself names it.
      const sideEffectsUnsettled = outcome.code === 6;
      if (noReply !== null) {
        say(chalk.yellow(noReply)); say(chalk.dim("The up arrow brings your question back. /status shows the details.")); io.fail();
      } else if (check.alone) {
        // The answer is whole, and the lines above say what the check did. Only the code for scripts repeats it.
        if (check.unsettled) { say(chalk.yellow(NOT_EVERY_STEP)); } io.fail();
      } else if ((outcome.code !== 0 && !(outcome.code !== null && outcome.code >= 3 && outcome.code <= 6)) || outcome.truncated || summary.driverStatus === "failed") {
        io.error("AMC could not finish. Type /inspect or /verify to check what AMC recorded.");
        io.fail();
      } else if (stopped && !sideEffectsUnsettled) {
        say("Stopped. What was done until here is recorded. /inspect shows it.");
      } else if (seen) {
        if (!summary.everyEndKnown) say(chalk.yellow(NOT_EVERY_STEP));
      } else if (outcome.cancelRequested || (plan === null && ending?.reason !== "complete") || sideEffectsUnsettled) {
        const why = sideEffectsUnsettled && ending?.reason === "complete" ? "the session's side effects did not all settle (a refused, unknown or still-open receipt; exit code 6)" : ending?.reason ?? "no recorded turn ending";
        io.log(`Task completion is not established: ${why}${outcome.cancelRequested ? "; cancellation was requested" : ""}. Driver idle only means it can accept another explicit task; no retry was sent.`);
      }
      // A request cancelled mid-flight leaves unknown token usage, which the signed default policy blocks (smoke H-2).
      const usageNotice = cancelled ? nativeUnknownUsageNotice(cwd, guide.agentId) : null;
      if (usageNotice !== null) io.error(`The next model request may be refused: ${usageNotice}`);
      if (plan !== null) { const reply = await askAboutPlan(plan, ending?.reason === "blocked", { log: io.log, question, columns: process.stdout.columns ?? null }); planMode = reply.planMode; if (reply.next !== undefined) await hear(reply.next, plainMessage(reply.next)); }
    };
    const typedCommands = chatOwnCommands({ workspace: cwd, agentId: guide.agentId }, { say, log: io.log, error: io.error }, stop => { cancelActiveCommand = stop; });
    const refuse = (error: unknown): void => io.error(refusedWords(error));
    /** One line of the person: a command, or words for the AI. */
    const hear = async (line: string, sent: Sent): Promise<void> => {
      if (line.trim() === "") return; try { openVault(); } catch (error) { refuse(error); } // it closes by itself 30 minutes after it was opened
      if (typedCommands.is(line)) { await typedCommands.run(sent.whole(line)); return; }
      if (extras.named(line)) {
        const taken = await extras.take(line, sent.whole);
        if (taken !== null) await ask(taken.words, false, [], sent, taken);
        return;
      }
      const typedLine = readLine(line, CHAT_COMMANDS);
      if (typedLine.kind === "message") { await ask(line, false, [], sent); if (!stopping && !leaving) offers.under(line).forEach(one => say(chalk.dim(one))); return; }
      if (typedLine.kind === "refused") { io.error(typedLine.why); return; }
      const { command } = typedLine, words = sent.whole(typedLine.words);
      if (command !== undefined && command.name !== "edit" && (sent.pictures ?? []).length > 0) {
        say("A picture goes along with a question, not with a command. Nothing was sent."); returned = [...returned, sent.back()]; return;
      }
      if (command === undefined) { await ask(line, true, [], sent); return; }
      if (command.needsChat === true && commandView.sessionId === null) { io.error("There is no chat yet. Ask something first."); return; }
      let written: string | void;
      try { written = await runNativeInteractiveCommand({ workspace: cwd, command: command.name, sessionId }, () => command.run(words, commandView)); }
      catch (error) { refuse(error); io.fail(); return; }
      // The command wrote the question.
      if (!leaving && typeof written === "string" && written.trim() !== "") await ask(written, readLine(written, CHAT_COMMANDS).kind === "command");
    };
    /** A line that the person sent while something was running. */
    const between = (line: string): void => {
      const sent = { line, ...box.read(line) };
      if (closed || leaving || asks.waits() || sent.typed.trim() === "") return;
      if (typedCommands.is(sent.typed)) { wait(sent, "A command of your own cannot run while the AI works."); return; }
      if (extras.named(sent.typed)) { wait(sent, "What a tool program offers goes along with a question of its own."); return; }
      const read = readLine(sent.typed, CHAT_COMMANDS);
      if (read.kind === "refused") { io.error(read.why); return; }
      if (read.kind === "command" && read.command?.name !== "steer") {
        const { name, command, words } = read;
        if (command?.whileWorking !== true) { wait(sent, `/${escapeTerminalControls(name)} cannot run while the AI works.`); return; }
        runNativeInteractiveCommand({ workspace: cwd, command: command.name, sessionId }, () => command.run(sent.whole(words), commandView)).catch(refuse);
        return;
      }
      const said = (text: string) => read.kind === "command" ? text.replace(/^\/steer\s*/, "") : text;
      if (said(sent.typed) === "") return;
      const message: WaitingMessage = { line: said(line), typed: said(sent.typed), whole: sent.whole, pictures: sent.pictures, back: () => said(sent.back()) };
      const named = attachMentionedFiles(filesAt(), message.typed, [], undefined, guide.agentId);
      if (sent.wait || stopping || talk === null) wait(message);
      else if (read.kind === "message" && (sent.pictures.length + named.pictures.length > 0 || named.prompt !== message.typed)) wait(message, "A file or a picture goes along with a question of its own.");
      else talk.say(message);
    };
    nextWay = () => { turning = turning.then(() => runNativeInteractiveCommand({ workspace: cwd, command: mode.name, sessionId }, () => mode.run("next", commandView))).then(() => { if (asksMessage) above(() => { terminal.setPrompt(inputSign(commandView)); }); }, refuse); };
    terminal.on("line", between);
    // Back from Ctrl+Z: the shell took the keys and the codes for pasting.
    terminal.on("SIGCONT", () => { terminal.resume(); box.listen(); });
    notice = createChatNotice(cwd);
    if (options.question?.trim()) waiting.add(plainMessage(options.question.trim()));
    while (!closed && !leaving) {
      // After a stop nothing goes out by itself.
      if (stopping) {
        stopping = false;
        const all = waiting.takeAll(), isCommand = (message: WaitingMessage) => { const read = readLine(message.typed, CHAT_COMMANDS); return read.kind === "command" && read.command !== undefined; };
        returned = [...returned, ...all.filter(message => !isCommand(message)).map(message => message.back())];
        for (const line of notSent(all.filter(isCommand).map(firstWords))) io.log(line);
      }
      if (!plain) io.log("");
      const next = waiting.next();
      if (next !== undefined) { io.log(`you> ${escapeTerminalControls(next.line)}`); await hear(next.typed, next); continue; }
      const again = repeats.due();
      if (again !== null) { io.log(`you> ${escapeTerminalControls(again)}`); 
        try { appendOpsAuditEvent({ workspace: cwd, auditType: "CHAT_MESSAGE_WENT_BY_ITSELF", agentId: guide.agentId, ...(sessionId === null ? {} : { subjectId: sessionId }), payload: { chat: sessionId, byItself: true } }); }
        catch (error) { repeats.stop(); refuse(error); continue; } // without the row the question does not go out
        await ask(again, false); continue;
      }
      const comes = repeats.line(), bell = repeats.bell();
      if (comes !== null) say(chalk.dim(comes));
      try { const { key, start } = programFor(runArgs(), runDisplay()); nextRun.prepare(key, () => start(true)); } catch { /* the question says why */ }
      asksMessage = true;
      const asked = question(inputSign(commandView), bell.signal);
      if (!box.open(returned)) for (const line of notSent(returned.map(words => firstWords(plainMessage(words))))) io.log(line);
      returned = [];
      const line = await asked;
      asksMessage = false;
      if (bell.shut()) { io.log(""); continue; }
      if (line === null) break;
      await turning;
      const sent = box.read(line);
      await hear(sent.typed, sent);
    }
    for (const line of notSent(waiting.show())) io.log(line);
    if (forkFrom !== null) {
      if (unresolvedOutcome) io.error("AMC does not know whether the copy of this chat was begun. /resume shows the chats of this folder. Look there before you make another one.");
      else if (typeof forkCopy === "object") say(`No question went out after the short form. It stays in ${escapeTerminalControls(forkCopy.note)}.`);
      else {
        io.log("The copy of this chat was not begun. This command begins it later, in this folder:\n  " + renderNativeGuideCommand({ cwd, argv: ["amc", "agent-loop", "chat", ...route.args, ...withHelpers(chatProfileArgs, route.options.helpers, "chat"), ...nativeExtensionRunArgv(extensions), "--fork-from", forkFrom, ...(typed.forkFrom === forkFrom && !typed.asBegun ? [] : ["--as-begun"])] }));
      }
    }
    if (sessionId !== null) {
      const done = route.tools === "none" ? null : receiptOf(cwd, sessionId, true);
      if (!pro) for (const line of shortEnd(previousSummary, done, commandsFor(sessionId), costsNothing(cwd, route))) if ("copy" in line) io.log(line.copy); else say(line.say);
      // A resume with no saved settings (an older session) needs every flag.
      if (pro) for (const line of renderExitSummary({ sessionId, summary: previousSummary, resume: resumeCommand(sessionId, loadChatSettings(cwd, sessionId) === null), verify: renderNativeVerifyHint(cwd, sessionId),
        receipt: done === null ? null : wrapLine(done, process.stdout.columns ?? null).join("\n") })) io.log(line);
    }
  } finally {
    nextRun.stop();
    extensions.unloadAll();
    box.close(); clipboard.close(); notice?.close();
    process.removeListener("SIGINT", cancel);
    terminal.close();
  }
}
