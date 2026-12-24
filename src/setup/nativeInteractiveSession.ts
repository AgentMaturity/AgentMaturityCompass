import { spawn, type ChildProcess } from "node:child_process";
import { runtimeChildEnv } from "../utils/providerKeys.js";
import { createInterface } from "node:readline";
import { readApprovalAnswer } from "./nativeApprovalAnswer.js";
import { resolve } from "node:path";
import { admitWorkspaceTrust } from "../cli-agent-options.js";
import { TRUST_WORKSPACE_ENV } from "../security/workspaceTrust.js";
import { renderNativeRunUsage } from "../agent/nativeRunUsage.js";
import { renderNativeRunDiagnostics } from "../agent/nativeFailureGuidance.js";
import { parseNativeChatResult, type NativeChatChildSummary } from "./nativeChatResult.js";
import { isActionClass } from "../governor/actionCatalog.js";
import { approvalModeGatedClasses, parseApprovalMode } from "../approvals/approvalModes.js";
import { chatPlanRefusal, initialPlanMode, PLAN_MODE_ON, PLAN_MODE_RESTORED } from "./nativeChatPlanMode.js";
import { reviewNativeMcpConfigurations, NativeMcpConfigError } from "./nativeMcpConfig.js";
import { mergeScopedMcpSelection } from "../mcp/mcpScopes.js";
import { renderNativeFirstUseGuide, renderNativeGuideCommand, renderNativeVerifyHint } from "./nativeFirstUseGuide.js";
import { resolveNativeChatProfile, nativeChatProfileArgv, assertNativeChatProfileCurrent, type NativeChatProfileOptions } from "./nativeChatProfile.js";
import { createNativeInteractiveApprovals } from "./nativeInteractiveApprovals.js";
import { createNativeInteractiveAskUser } from "./nativeInteractiveAskUser.js";
import { createNativeInteractiveSteering, type ChatSteering } from "./nativeInteractiveSteering.js";
import { interactiveOperator } from "../vault/operatorContext.js";
import { renderSessionLists } from "../tools/builtin/todoTool.js";
import { loadNativeExtensions, nativeExtensionRunArgv, type NativeExtensionManager } from "../extensions/nativeExtensionRuntime.js";
import { prepareSkillTurn, workspaceSkillRoots } from "../skills/skillTurn.js";
import { governedSkillCatalog } from "../skills/skillTiers.js";
import { openSkillSessionGuard } from "../skills/skillSessionGuard.js";
import { resolveNativeValidationSelection } from "./nativeValidationConfig.js";
import { describeTurnCheck, needsCheckWarning } from "../agent/turnVerification.js";
import { nativeRouteFor, paramsFor } from "../cli-agent-options.js";
import { NATIVE_INTERACTIVE_NAMES, nativeInteractiveCompleter } from "./nativeInteractiveCommands.js";
import { assertNativeInteractiveSelection, type NativeInteractiveSessionSummary } from "./nativeInteractiveNavigation.js";
import type { ChatChange, ChatCommandView } from "./chat-commands/command.js";
import { readLine, unknownCommand } from "./chat-commands/find.js";
import { CHAT_COMMANDS } from "./chat-commands/index.js";
import { runNativeInteractiveCommand } from "./nativeInteractiveCommandAudit.js";
import { createNativeInteractiveMcpView } from "./nativeInteractiveMcp.js";
import { renderNativeInteractiveToolResults } from "./nativeInteractiveResults.js";
import { escapeTerminalControls } from "../tools/builtin/askUserTool.js";
import { nativeUnknownUsageNotice } from "../budgets/nativeBudgetAdmission.js";
import { VAULT_LOCKED_PREFIX } from "../vault/vaultLockedError.js";
import { chatVaultPassphrase } from "./nativeChatVault.js";
import { unlockVault, vaultStatus } from "../vault/vault.js";
import { chatSetupDeps } from "./nativeChatSetupIo.js";
import { checkToolsetReadiness, toolsetConfinementNotice, type ToolsetReadiness } from "../agent/agentToolset.js";
import { LIVE_FRAME_ENV } from "../llm/adapter/liveTextPreview.js";
import { chatApprovalMode, chatDefaults, usualThinking } from "./nativeChatDefaults.js";
import { resolveChatSetup } from "./nativeChatSetup.js";
import chalk from "chalk";
import { createChatBox } from "./nativeChatBox.js";
import { createChatDisplay } from "./nativeChatDisplay.js";
import { CHAT_NEXT_RUN_ENV, createNextRun } from "./nativeChatNextRun.js";
import { createChatWaiting, firstWords, notSent, plainMessage, type WaitingMessage } from "./nativeChatWaiting.js";
import { earlierQuestions, searchQuestions } from "./nativeChatHistory.js";
import { renderExitSummary, renderTurnFooter, renderStatusLines } from "./nativeChatSummary.js";
import { attachMentionedFiles, loadChatSettings, saveChatSettings, withChatSettings, type ChatSettings } from "./nativeChatInput.js";
import { renderMarkdown, wrapLine } from "../utils/terminalMarkdown.js";

export interface NativeChatOptions extends NativeChatProfileOptions {
  readonly validationConfig?: string;
  readonly validationConfigSha256?: string;
  readonly validationRepair?: string;
  readonly validate?: readonly string[];
  readonly verifyOnStop?: boolean;
  readonly extension?: readonly string[];
  readonly extensionPin?: readonly string[];
  /** One reviewed config per server; each grant keeps its signed action class. */
  readonly mcpConfig?: readonly string[];
  readonly mcpConfigSha256?: readonly string[];
  /** Scoped server ids (SH-EXT-02), resolved to paths and pins before the review. */
  readonly mcp?: readonly string[];
  readonly approveTools?: string;
  readonly approveRisk?: string;
  /** SH-SANDBOX-04: forwarded verbatim to every turn's child run, which validates and composes it. */
  readonly approvalMode?: string;
  readonly tools?: string;
  readonly unsafeUnconfinedShell?: boolean;
  readonly trustWorkspace?: boolean;
  readonly webSearchSearxng?: string;
  readonly maxTokens?: string;
  readonly thinking?: string;
  readonly reasoningEffort?: string;
  readonly thinkingBudget?: string;
  readonly effort?: string;
  readonly cacheRetention?: string;
  readonly maxRetries?: string;
  readonly retryMaxDelay?: string;
  readonly retryMaxProviderDelay?: string;
  readonly maxSteps?: string;
  readonly contextWindow?: string;
  readonly compactThreshold?: string;
  readonly autoSummary?: boolean;
  readonly autoCompact?: boolean;
  readonly session?: string;
  readonly forkFrom?: string;
  /** HP-08: start in plan mode; /plan turns it on or off for the next task. */
  readonly plan?: boolean;
}
export interface NativeChatIo {
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
  readonly fail: () => void;
}

/** /status lines about the workspace tools, from this process's own readiness check. */
function toolsetNotes(readiness: ToolsetReadiness): string[] {
  const confinement = toolsetConfinementNotice(readiness);
  return [`Tool writes are scoped to: ${readiness.writeScope.length > 0 ? readiness.writeScope.join(", ") : "(nothing)"}.`,
    `Action policy: ${readiness.actionPolicy}.`, ...(confinement === null ? [] : [confinement])];
}

/** The per-session detail blocks: usage and cost, diagnostics, and the public validation status. */
function sessionDetailLines(summary: NativeChatChildSummary): string[] {
  return [renderNativeRunUsage(summary.usage, { requestWindow: "latest" }), renderNativeRunDiagnostics(summary.diagnostics),
    `Public task validation: ${summary.validation?.status ?? "unavailable"}. Passing the selected checks does not show the work is correct.`];
}

/** Interactive input only; every turn runs through the existing CLI boundary. */
export async function runNativeInteractiveSession(options: NativeChatOptions, io: NativeChatIo): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    io.error("Interactive chat requires a terminal. Use amc agent-loop guide --json for setup or amc agent-loop run for a scripted turn.");
    io.fail();
    return;
  }
  if (options.session !== undefined && options.forkFrom !== undefined) {
    io.error("Choose --session or --fork-from, not both."); io.fail(); return;
  }
  const chatDisplay = createChatDisplay({ write: text => { process.stdout.write(text); }, writeError: text => { process.stderr.write(text); },
    columns: () => process.stdout.columns ?? null, spinner: process.env.TERM !== "dumb" });
  const plainIo = io;
  // What AMC says stands above the message box, once there is one.
  let above = (write: () => void) => { write(); };
  io = { ...io, log: line => { above(() => { chatDisplay.clear(); plainIo.log(line); }); }, error: line => { above(() => { chatDisplay.clear(); plainIo.error(line); }); } };
  const trust = admitWorkspaceTrust(io, options, options.workspace);
  if (trust === undefined) return;
  // Only after trust: a resumed session's saved choices fill in what the person did not pass (nativeChatInput.ts). Address,
  // credential and approval settings are never among them; the person's own flags for those go on the resume line.
  const saved = options.session === undefined ? null : loadChatSettings(resolve(options.workspace), options.session);
  if (saved !== null) options = withChatSettings(options, saved);
  const passedFlags = ([["--base-url", options.baseUrl], ["--credential", options.credential], ["--credentials-file", options.credentialsFile],
    ["--credentials-home", options.credentialsHome], ["--approval-mode", options.approvalMode], ["--approve-tools", options.approveTools],
    ["--approve-risk", options.approveRisk]] as const).flatMap(([flag, value]) => value === undefined ? [] : [flag, value]);
  let profile: ReturnType<typeof resolveNativeChatProfile>;
  let validation: ReturnType<typeof resolveNativeValidationSelection>;
  // Captured before the preset's values merge in: an explicit --approve-tools/--approve-risk beside a mode is refused, a preset's is replaced.
  const explicitApproval = { tools: options.approveTools, risk: options.approveRisk };
  try {
    profile = resolveNativeChatProfile(options, trust.presetsDigest);
    options = { ...options, ...profile.effectiveOptions };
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
  if (vaultPassphrase !== null && !vaultStatus(cwd).unlocked) unlockVault(cwd, vaultPassphrase);
  const setup = await resolveChatSetup({ ...options, workspace: cwd }, chatSetupDeps(io));
  if (setup === null) return;
  let extensions: NativeExtensionManager;
  try {
    extensions = loadNativeExtensions({ workspace: cwd, manifestPaths: options.extension, expectedDigests: options.extensionPin,
      reservedCommands: [...NATIVE_INTERACTIVE_NAMES, ...skillNames()] });
  } catch (error) {
    io.error(error instanceof Error ? error.message : "Native extensions could not be loaded."); io.fail(); return;
  }
  const terminal = createInterface({ input: process.stdin, output: process.stdout, terminal: true, historySize: 500, escapeCodeTimeout: 100,
    completer: (line: string) => {
      try { return nativeInteractiveCompleter(line, [...skillNames(), ...extensions.prepareTurn().commands.map(command => command.name)]); }
      catch { return nativeInteractiveCompleter(line); }
    } });
  let asksMessage = false;
  let stopping = false;
  let talk: ChatSteering | null = null;
  const waiting = createChatWaiting();
  const box = createChatBox({ terminal, output: process.stdout, setRaw: () => { process.stdin.setRawMode(true); }, search: searchQuestions, say: plainIo.log,
    writing: () => pendingAnswer === null ? "between" : asksMessage ? "message" : null,
    shown: chatDisplay.hold, kept: () => chatDisplay.held() ? chatDisplay.flush : null,
    takeBack: () => waiting.takeBack()?.back(), stop: () => { cancelActiveCommand?.(); },
    earlier: () => {
      try { return earlierQuestions(cwd, selectedAgentId ?? "default", chatId()); }
      catch { io.log("AMC could not check the record of this folder, so only the questions of this chat come back."); return []; }
    } });
  above = box.above;
  let chatId = (): string | null => null;
  let mcpView = createNativeInteractiveMcpView();
  let closed = false;
  let child: ChildProcess | null = null;
  let cancelActiveCommand: (() => void) | null = null;
  let pendingAnswer: ((answer: string | null) => void) | null = null;
  const question = (prompt: string, signal?: AbortSignal): Promise<string | null> => {
    if (closed || signal?.aborted || pendingAnswer !== null) return Promise.resolve(null);
    // Words that the person had begun are no answer to this question.
    const restore = asksMessage ? () => {} : box.stash();
    if (!asksMessage) chatDisplay.hold(true, "question");
    return new Promise(resolveAnswer => {
      const controller = new AbortController();
      let settled = false;
      const finish = (answer: string | null) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", aborted);
        if (pendingAnswer === finish) pendingAnswer = null;
        controller.abort();
        chatDisplay.hold(false, "question");
        if (!closed) restore();
        resolveAnswer(answer);
      };
      const aborted = () => finish(null);
      pendingAnswer = finish;
      chatDisplay.clear();
      signal?.addEventListener("abort", aborted, { once: true });
      try { terminal.question(prompt, { signal: controller.signal }, finish); }
      catch { finish(null); }
    });
  };
  // An approval's y or n, typed after the prompt and then Enter; typed-ahead and pasted text never answer (nativeApprovalAnswer.ts).
  const answer = (prompt: string, signal: AbortSignal): Promise<string | null> => {
    if (closed || signal.aborted || pendingAnswer !== null) return Promise.resolve(null);
    const restore = box.stash();
    chatDisplay.hold(true, "question");
    return readApprovalAnswer({ terminal, input: process.stdin, output: process.stdout, question }, prompt, signal)
      .finally(() => { box.listen(); chatDisplay.hold(false, "question"); if (!closed) restore(); }); // the answer switched the codes for pasting off
  };
  const cancel = () => {
    if (cancelActiveCommand !== null) cancelActiveCommand();
    else terminal.close();
  };
  terminal.on("SIGINT", cancel);
  terminal.on("close", () => {
    closed = true;
    pendingAnswer?.(null); pendingAnswer = null;
    cancelActiveCommand?.();
  });
  process.on("SIGINT", cancel);

  /** This message goes out when the answer is there. */
  const wait = (message: WaitingMessage, why?: string): void => {
    waiting.add(message);
    if (!stopping) io.log(`${why === undefined ? "" : `${why} `}It waits until the answer is there.`);
  };

  interface Display { readonly interactiveApprovals?: boolean; readonly askUser?: boolean; readonly stream?: boolean; readonly stdin?: string }
  // The child sees exactly the same installed/source CLI, environment and cwd.
  // No shell, alternate runner, approval bypass, or background session writer.
  const programFor = (args: readonly string[], display: Display): { readonly command: readonly string[]; readonly start: (early?: boolean) => ChildProcess } => {
    const stream = display.stream === true;
    const steer = stream && interactiveOperator({ workspace: cwd }).ok;
    const ipc = display.interactiveApprovals === true || display.askUser === true || steer;
    const command = [...process.execArgv, resolve(entry), ...(selectedAgentId === null ? [] : ["--agent", selectedAgentId]), ...(steer ? [...args.slice(0, 2), "--interactive-steer", ...args.slice(2)] : args)];
    return { command, start: (early = false) => {
      // Consent is recorded at chat admission. Later turns must never approve a changed workspace themselves.
      // The piped child follows this terminal's colour decision (chalk honours NO_COLOR, --no-color, TERM=dumb).
      const env: NodeJS.ProcessEnv = { ...runtimeChildEnv(process.env, true), ...(vaultPassphrase === null ? {} : { AMC_VAULT_PASSPHRASE: vaultPassphrase }),
        ...(chalk.level > 0 ? { FORCE_COLOR: String(chalk.level) } : {}), ...(stream ? { [LIVE_FRAME_ENV]: "1" } : {}), ...(early ? { [CHAT_NEXT_RUN_ENV]: "1" } : {}) };
      if (args[0] === "agent-loop" && args[1] === "run") delete env[TRUST_WORKSPACE_ENV];
      return spawn(process.execPath, command, { cwd, env, shell: false,
        stdio: [early || display.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe", ...(ipc ? ["ipc" as const] : [])] });
    } };
  };
  const nextRun = createNextRun();
  // `display.stdin` is written to the child's stdin and closed (the turn prompt: `run -` reads it, so the entered text
  // is never an argv word and a bare "-" is a prompt, not a flag); without it the child's stdin is closed from the start.
  const execute = (args: readonly string[], display: Display = {}): Promise<{ code: number | null; stdout: string; truncated: boolean; cancelRequested: boolean; vaultLocked: boolean }> => new Promise(resolveResult => {
    let vaultLocked = false;
    let stdout = "";
    let truncated = false;
    let cancelRequested = false;
    const interactiveApprovals = display.interactiveApprovals === true;
    const stream = display.stream === true;
    let running: ChildProcess;
    try {
      const { command, start } = programFor(args, display);
      running = (stream ? nextRun.take(command) : null) ?? start();
    } catch { io.error("Could not start the AMC command."); resolveResult({ code: 1, stdout, truncated, cancelRequested, vaultLocked }); return; }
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
      child: running, workspace: cwd, entry, agentId: selectedAgentId ?? "default", question, answer, log: io.log, error: io.error,
      unlockVault: () => { if (vaultPassphrase !== null && !vaultStatus(cwd).unlocked) unlockVault(cwd, vaultPassphrase); }
    }) : null;
    const askUser = display.askUser === true ? createNativeInteractiveAskUser({ child: running, workspace: cwd, question, log: io.log, error: io.error }) : null;
    stopping = false;
    const steering = stream ? createNativeInteractiveSteering({ child: running, workspace: cwd, log: io.log, error: io.error, missed: wait }) : null;
    talk = steering;
    const requestCancel = () => {
      if (cancelRequested) return;
      cancelRequested = true; stopping = true;
      io.error("Stopping. A decision that is already recorded stays as it is.");
      // Abort the reviewer question synchronously, rather than waiting for close.
      // Do not force-kill the writer or automatically resubmit this task.
      pendingAnswer?.(null);
      if (approvals !== null) approvals.cancel();
      else running.kill("SIGINT");
    };
    cancelActiveCommand = requestCancel;
    running.stdout!.setEncoding("utf8");
    running.stderr!.setEncoding("utf8");
    running.stdout!.on("data", (text: string) => {
      if (truncated) return;
      if (Buffer.byteLength(stdout) + Buffer.byteLength(text) > 8 * 1024 * 1024) {
        truncated = true; requestCancel(); return;
      }
      stdout += text;
    });
    running.stderr!.on("data", (text: string) => {
      if (text.includes(VAULT_LOCKED_PREFIX)) vaultLocked = true;
      if (stream) chatDisplay.child(text);
      else io.error(text.trimEnd());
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
          resolveResult({ code: finalCode, stdout, truncated, cancelRequested, vaultLocked });
        }
      })();
    });
  });

  let sessionId = options.session ?? null;
  let forkFrom = options.forkFrom ?? null;
  let previousSummary: NativeChatChildSummary | null = null;
  let unresolvedOutcome = false;
  let selectedHistory: NativeInteractiveSessionSummary | null = null;
  chatId = () => sessionId ?? forkFrom;
  try {
    const { provider, guide } = setup;
    if (guide.status !== "ready" || guide.nextAction === null) {
      io.log(renderNativeFirstUseGuide(guide));
      io.fail();
      return;
    }
    selectedAgentId = guide.agentId;
    const computed = chatDefaults(cwd, provider!, guide.model);
    // A saved tool level stands in for the default, never for the person's choice, so chatApprovalMode still gates it.
    const defaults = saved?.tools === undefined ? computed : { ...computed, tools: saved.tools };
    const tools = options.tools ?? defaults.tools;
    if (!["none", "echo", "workspace"].includes(tools)) {
      io.error("Choose --tools none, echo, or workspace."); io.fail(); return;
    }
    const planRefusal = chatPlanRefusal({ tools, delegate: options.delegate === true, validating: validation !== undefined });
    const planStart = initialPlanMode(cwd, options, planRefusal);
    let planMode = planStart.on;
    if (options.plan === true && planRefusal !== null) { io.error(planRefusal); io.fail(); return; }
    let maxTokens = options.maxTokens ?? defaults.maxTokens;
    let model = guide.model!;
    const typed = options, usual = usualThinking(cwd, typed, { provider: provider!, model: guide.model, tools });
    options = { ...options, ...usual.flags };
    const defaultedMode = chatApprovalMode(options, defaults);
    if (defaultedMode !== undefined) options = { ...options, approvalMode: defaultedMode };
    const maxSteps = options.maxSteps ?? (provider === "stub" ? "2" : "8");
    if (![maxTokens, maxSteps].every(value => /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value)))) {
      io.error("--max-tokens and --max-steps must be positive integers."); io.fail(); return;
    }
    try {
      // Each turn's run child applies the same rules; checked here so a refusal comes before the first turn, not during it.
      paramsFor(provider, Number(maxTokens), { ...options, tools });
      nativeRouteFor(provider, { ...options, ...(guide.baseUrl === null ? {} : { baseUrl: guide.baseUrl }),
        ...(guide.credential === null ? {} : { credential: guide.credential.ref }) }, guide.model ?? undefined);
      if (provider === "deepseek" && tools === "none" && options.thinking !== "disabled" && options.effort !== "off") {
        throw new Error("Tools-free DeepSeek chat requires --thinking disabled from its first turn. Signed reasoning is never discarded; select tools explicitly for thinking replay.");
      }
    } catch (error) { io.error(error instanceof Error ? error.message : "Invalid reasoning or route options."); io.fail(); return; }
    const approvalMode = options.approvalMode === undefined ? undefined : parseApprovalMode(options.approvalMode);
    if (approvalMode !== undefined && !approvalMode.ok) { io.error(approvalMode.reason); io.fail(); return; }
    if (approvalMode !== undefined && (explicitApproval.tools !== undefined || explicitApproval.risk !== undefined)) {
      io.error("--approval-mode composes its own gate; it cannot be combined with --approve-tools or --approve-risk."); io.fail(); return;
    }
    // As `agent-loop run`: an explicit mode replaces a preset's approveTools gate (docs/APPROVALS.md precedence).
    const approvalClass = approvalMode === undefined ? options.approveTools?.trim().toUpperCase() : undefined;
    const approvalRisk = (approvalMode === undefined ? options.approveRisk ?? "high" : "high").trim().toLowerCase();
    if (approvalMode !== undefined && options.approveTools !== undefined) io.log(`Approval mode ${approvalMode.ok ? approvalMode.mode : ""} replaces the preset's approveTools ${options.approveTools}.`);
    // A mode other than plan composes a gate in the child run, so this terminal reviews its requests too.
    const modeGated = approvalMode !== undefined && approvalMode.ok && approvalModeGatedClasses(approvalMode.mode) !== null;
    // plan simulates every call outside READ_ONLY; a mode or class gate asks a person first.
    const gateActive = modeGated || approvalClass !== undefined || (approvalMode !== undefined && approvalMode.ok && approvalMode.mode === "plan");
    if ((approvalClass !== undefined && !isActionClass(approvalClass)) ||
        !["low", "medium", "high", "critical"].includes(approvalRisk) ||
        (options.approveRisk !== undefined && approvalClass === undefined)) {
      io.error("Choose a valid --approve-tools action class and --approve-risk low, medium, high, or critical."); io.fail(); return;
    }
    try { options = mergeScopedMcpSelection(options, cwd); }
    catch (error) { io.error(error instanceof Error ? error.message : "MCP scope resolution refused."); io.fail(); return; }
    if (options.mcpConfigSha256 !== undefined && options.mcpConfig === undefined) {
      io.error("--mcp-config-sha256 requires --mcp-config."); io.fail(); return;
    }
    /** The switches for these tool servers. The run child repeats the review against the forwarded pins before any server starts. */
    const serverSwitches = (paths: readonly string[], pins: readonly string[] | undefined): string[] => {
      if (tools !== "workspace" || approvalClass === undefined || !isActionClass(approvalClass)) {
        throw new NativeMcpConfigError("MCP chat requires explicit --tools workspace and --approve-tools. Catalog discovery and grant review are separate explicit steps.");
      }
      return reviewNativeMcpConfigurations(paths, pins, cwd, approvalClass).flatMap(({ config }) => ["--mcp-config", config.path, "--mcp-config-sha256", config.sha256]);
    };
    let mcpArgs: string[] = [];
    try { if (options.mcpConfig !== undefined) mcpArgs = serverSwitches(options.mcpConfig, options.mcpConfigSha256); }
    catch (error) { io.error(error instanceof NativeMcpConfigError ? error.message : "MCP chat preflight refused before server startup."); io.fail(); return; }
    // Checked before the first task: each turn's run refuses a workspace that is not ready, and chat would stop there. MCP and
    // delegation add tools only the run knows, so those chats are left to the run's own check.
    const readiness = tools === "workspace" && mcpArgs.length === 0 && options.delegate !== true ? checkToolsetReadiness(cwd) : null;
    if (readiness !== null && !readiness.ready) {
      io.error(["Workspace tools are not ready in this folder, so chat did not start:", ...readiness.blockers.map(line => `  - ${line}`),
        "Run the command on each line above, then start chat again (a new folder set up with `amc init --coding` has all of these). To chat without tools, start again with --tools none."].join("\n"));
      io.fail(); return;
    }
    const credentialFile = guide.nextAction.argv[guide.nextAction.argv.indexOf("--credentials-file") + 1]!;
    // The file pin preserves credential lookup, not the independently selected
    // shared skill root. Keep both on every child and on the printed resume.
    const validationArgs = validation === undefined ? [] : ["--validation-config", resolve(options.validationConfig!), "--validation-config-sha256", validation.configSha256,
      ...validation.checks.flatMap(check => ["--validate", check.id]), ...(validation.repair === undefined ? [] : ["--validation-repair", JSON.stringify(validation.repair)])];
    const routeBaseArgs = () => ["--agent", guide.agentId, "--provider", provider!, ...(guide.baseUrl === null ? [] : ["--base-url", guide.baseUrl]), "--model", model,
      ...(options.credentialsHome === undefined ? [] : ["--credentials-home", options.credentialsHome]), "--credentials-file", credentialFile,
      ...(guide.credential === null ? [] : ["--credential", guide.credential.ref]),
      "--tools", tools, "--max-steps", maxSteps, "--max-tokens", maxTokens, ...(options.unsafeUnconfinedShell === true ? ["--unsafe-unconfined-shell"] : []),
      ...(options.webSearchSearxng === undefined ? [] : ["--web-search-searxng", options.webSearchSearxng]),
      ...([["--effort", options.effort], ["--thinking", options.thinking], ["--reasoning-effort", options.reasoningEffort], ["--thinking-budget", options.thinkingBudget],
        ["--cache-retention", options.cacheRetention], ["--max-retries", options.maxRetries], ["--retry-max-delay", options.retryMaxDelay],
        ["--retry-max-provider-delay", options.retryMaxProviderDelay]] as const).flatMap(([flag, value]) => value === undefined ? [] : [flag, value]),
      // Each turn's child run validates these; they are forwarded verbatim, never defaulted here.
      ...(options.contextWindow === undefined ? [] : ["--context-window", options.contextWindow]),
      ...(options.compactThreshold === undefined ? [] : ["--compact-threshold", options.compactThreshold]),
      ...(options.autoSummary === false ? ["--no-auto-summary"] : []), ...(options.autoCompact === false ? ["--no-auto-compact"] : []),
      ...(approvalClass === undefined ? [] : ["--approve-tools", approvalClass, "--approve-risk", approvalRisk]),
      ...(approvalMode === undefined || !approvalMode.ok ? [] : ["--approval-mode", approvalMode.mode]), ...mcpArgs, ...validationArgs,
      ...(options.verifyOnStop === false ? ["--no-verify-on-stop"] : [])];
    const routeArgs = () => [...routeBaseArgs(), ...nativeChatProfileArgv(profile)];
    const chatProfileArgs = [...(options.trustWorkspace === true ? ["--trust-workspace"] : []), ...nativeChatProfileArgv(profile, "chat")];
    // What `--session`/`--continue` restores from the saved settings (nativeChatInput.ts); the rest stays on the resume line.
    // The stand-in model takes no --model, --base-url or --credential (its guide refuses them).
    const chatSettings = (): ChatSettings => Object.fromEntries(Object.entries({ provider, ...(provider === "stub" ? {} : { model }), tools, maxSteps, maxTokens,
      effort: options.effort, thinking: options.thinking, reasoningEffort: options.reasoningEffort, thinkingBudget: options.thinkingBudget, cacheRetention: options.cacheRetention,
      maxRetries: options.maxRetries, retryMaxDelay: options.retryMaxDelay, retryMaxProviderDelay: options.retryMaxProviderDelay,
      contextWindow: options.contextWindow, compactThreshold: options.compactThreshold,
      autoSummary: options.autoSummary === false ? false : undefined, autoCompact: options.autoCompact === false ? false : undefined
    }).filter(([, value]) => value !== undefined)) as ChatSettings;
    const resumeCommand = (id: string, full = false) => renderNativeGuideCommand({ cwd, argv: ["amc", "agent-loop", "chat",
      ...(full ? routeBaseArgs() : ["--agent", guide.agentId, ...passedFlags, ...(options.unsafeUnconfinedShell === true ? ["--unsafe-unconfined-shell"] : []),
        ...(options.webSearchSearxng === undefined ? [] : ["--web-search-searxng", options.webSearchSearxng]), ...mcpArgs, ...validationArgs]),
      ...chatProfileArgs, ...(planMode ? ["--plan"] : []), ...nativeExtensionRunArgv(extensions), "--session", id] });
    const toolsetNow = () => checkToolsetReadiness(cwd, options.unsafeUnconfinedShell === true ? { unconfinedShell: "cli-flag" } : {});
    let confinementShown = false;
    const say = (line: string) => { for (const part of wrapLine(line, process.stdout.columns ?? null)) io.log(part); };
    const scopeLines = (): string[] => {
      const lines: string[] = [], say = (line: string) => { lines.push(line); };
      say(`Chat with ${provider === "stub" ? "made-up answers" : model + " (" + provider + ")"} · agent ${guide.agentId}`);
      if (guide.baseUrl !== null) say(`AI address: ${guide.baseUrl}`);
      if (guide.credential !== null) say(`Key name: ${guide.credential.ref}. Source: ${guide.credential.source ?? "unavailable"}. AMC has not checked access yet.`);
      if (profile.presetId !== null) say(`Signed native preset: ${profile.presetId}; changes require a new reviewed chat.`);
      if (options.delegate) say("Native in-process delegation enabled under the signed tool grant, configured scope and depth bound.");
      say(provider === "stub" ? "No AI runs. AMC repeats your words so you can check the record." : "Your words go to the selected AI. The AI company may charge you.");
      say(tools === "workspace"
        ? `Tools for this folder are on${options.tools === undefined ? " (use --tools none to turn them off)" : ""}. Signed rules decide what can run. ${gateActive ? "Some actions need approval." : "Allowed actions run without asking anyone."}`
        : tools === "echo" ? "The agent can repeat text. It cannot edit files here."
          : "No tools. The AI cannot edit files through this chat.");
      const asks = "When a rule asks first, read the request here. If you can decide alone, type y or n and press Enter. Otherwise a signed-in reviewer decides.";
      if (approvalMode !== undefined && approvalMode.ok) say(`Approval mode: ${approvalMode.mode}${modeGated ? `. ${asks}` : " (nothing executes: every call outside READ_ONLY is simulated)."}`);
      if (approvalClass !== undefined) say(`Approval required: ${approvalClass}, risk ${approvalRisk}. ${asks}`);
      if (mcpArgs.length > 0) say("MCP tools use each reviewed catalog and pinned config. Each turn starts and disposes its own configured servers; a changed catalog or config refuses the run. /mcp shows each mount.");
      if (extensions.list().length > 0) say(`Signed native extensions: ${extensions.list().map(item => item.id).join(", ")}. /extensions lists their commands and reviewed digests.`);
      if (validation) say(`Public task checks: ${validation.checks.map(check => check.title).join(", ")}. Existing shell permissions and approvals still apply.`);
      say(`Limits per question: ${maxSteps} steps. Each AI answer can use up to ${maxTokens} tokens.`);
      if (planMode) say(planStart.restored ? PLAN_MODE_RESTORED : PLAN_MODE_ON);
      if (sessionId || forkFrom) say(`Chat: ${sessionId ?? "new"}${forkFrom === null ? "" : `. Continues from ${forkFrom}.`}`);
      return lines;
    };
    scopeLines().forEach(say);
    if (forkFrom !== null) io.log("AMC copies the checked chat into a new one. If it cannot read the history, it refuses the copy.");
    say(process.env.TERM === "dumb"
      ? "Type /help for commands. Ctrl-C asks AMC to cancel or leaves an idle chat."
      : "Type /help for commands. Tab completes them. Ctrl+J starts a new line. The up arrow brings earlier questions. Ctrl-C stops the AI, empties the box or leaves.");
    say("Use @path to attach a file. Check the line under each answer to see whether AMC recorded it.");
    if (usual.note !== undefined) say(usual.note);
    if (saved !== null) say(`Continuing chat ${sessionId} with its original settings.`);
    if (options.session !== undefined) io.log("The first answer includes earlier answers from this chat.");
    say("Ask a question, or type /exit to leave. Try: What is missing from a meeting invite with no time?");
    let leaving = false;
    /** What counts from the next question on. What a recorded chat was begun with changes only in a copy of it. */
    const change = (next: ChatChange): void => {
      const goOnInCopy = () => { if (sessionId !== null && forkFrom === null) forkFrom = sessionId; };
      if (next.model !== undefined) {
        nativeRouteFor(provider!, { ...options, ...(guide.baseUrl === null ? {} : { baseUrl: guide.baseUrl }) }, next.model);
        model = next.model;
        const fitting = usualThinking(cwd, typed, { provider: provider!, model, tools });
        options = { ...options, effort: typed.effort, ...fitting.flags };
        if (options.maxTokens === undefined) maxTokens = chatDefaults(cwd, provider!, model).maxTokens;
        goOnInCopy();
        say(`Model set to ${escapeTerminalControls(model)}.${forkFrom === null ? "" : ` Your next task continues this conversation in a new session that uses it; session ${forkFrom} is kept as it is.`}`);
        if (fitting.note !== undefined) say(fitting.note);
      }
      if (next.servers !== undefined) {
        mcpArgs = next.servers.length === 0 ? [] : serverSwitches(next.servers.map(one => one.path), next.servers.map(one => one.sha256));
        goOnInCopy();
      }
      if (next.plan !== undefined) planMode = next.plan;
      if (next.chat !== undefined) {
        selectedHistory = next.chat; sessionId = next.chat?.sessionId ?? null; forkFrom = null; previousSummary = null;
        options = { ...options, effort: typed.effort, ...usualThinking(cwd, { ...typed, session: sessionId ?? undefined, ...(sessionId === null ? { forkFrom: undefined } : {}) }, { provider: provider!, model, tools }).flags };
      }
      if (next.copy !== undefined) forkFrom = next.copy ? sessionId ?? forkFrom : null;
    };
    const statusLines = (): string[] => {
      const toolset = tools === "workspace" ? toolsetNow() : null;
      const shell = toolset === null ? null : `Shell: ${toolset.shell.offered ? `offered, ${toolset.shell.boundary ?? "UNCONFINED"}` : "not offered"}${toolset.shell.reason ? ` (${toolset.shell.reason})` : ""}. File tools: limited by policy; process confinement: ${toolset.sandboxReason ?? "unknown"}.`;
      const known = sessionId ?? forkFrom;
      return renderStatusLines({ scope: scopeLines(), notes: toolset === null ? [] : toolsetNotes(toolset), shell, summary: previousSummary,
        resume: sessionId === null ? null : resumeCommand(sessionId, true), verify: known === null ? null : renderNativeVerifyHint(cwd, known) });
    };
    const commandView: ChatCommandView = { workspace: cwd, agentId: guide.agentId, provider: provider!, tools,
      get model() { return model; }, get sessionId() { return sessionId ?? forkFrom; }, get copyWaits() { return forkFrom !== null; }, get summary() { return previousSummary; },
      say, log: io.log, error: io.error, question, switches: routeArgs, change,
      amc: async words => {
        if (child !== null) throw new Error("This has to wait until the answer is there.");
        return execute(words);
      },
      pick: async (message, rows) => {
        rows.forEach((row, at) => { io.log(`${at + 1}. ${escapeTerminalControls(row.name)}`); });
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
      own: { commands: CHAT_COMMANDS, skills: () => [...skillNames()], extensions, get plan() { return { on: planMode, refusal: planRefusal }; },
        scope: scopeLines, status: statusLines, servers: () => mcpView.render(), waiting: waiting.show, record: () => (child === null ? null : chatDisplay.record()) ?? sessionId ?? forkFrom, leave: () => { leaving = true; } } };
    const runDisplay: Display = { interactiveApprovals: approvalClass !== undefined || modeGated, askUser: tools === "workspace", stream: true };
    const runArgs = (extra: readonly string[] = []): string[] => ["agent-loop", "run", ...routeArgs(), ...(planMode ? ["--plan"] : []), ...nativeExtensionRunArgv(extensions),
      ...(approvalClass === undefined && !modeGated ? [] : ["--interactive-approvals"]), ...(tools === "workspace" ? ["--interactive-ask-user"] : []),
      "--keep-open", "--json", "--stream", ...extra,
      ...(forkFrom !== null ? ["--fork-from", forkFrom] : sessionId === null ? [] : ["--session", sessionId]), "--", "-"];
    /**
     * One question to the AI and its answer. `named`: the words begin with the /name of a skill or of an add-on. `whole`
     * puts pasted text in place of its marks, after the files that the person named are attached.
     */
    const ask = async (words: string, named: boolean, extra: readonly string[] = [], whole = (text: string) => text): Promise<void> => {
      let prompt = whole(words);
      if (!named) {
        // The program that answers would take these words for the /name of a skill.
        if (prompt !== words && /^\s*\//.test(prompt)) prompt = `Pasted text:\n${prompt}`;
        const attached = attachMentionedFiles(cwd, words);
        for (const note of attached.notes) say(note);
        prompt += attached.prompt.slice(words.length);
      }
      try {
        assertNativeChatProfileCurrent(profile);
        const extensionTurn = extensions.prepareTurn();
        const skills = skillNames();
        if (extensionTurn.commands.some(command => skills.has(command.name))) {
          io.error("An extension command now conflicts with an installed skill. Unload the conflicting extension before continuing."); return;
        }
        if (named) {
          const expanded = extensions.expandCommand(prompt.trim());
          if (expanded === null) {
            const skill = prepareSkillTurn({ workspace: cwd, prompt: prompt.trim(), amcHome: options.credentialsHome, acceptedBy: "cli", guard: chatSkills });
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
      chatDisplay.beginTurn();
      // Once per chat, from this process's own readiness check (never from the child's output); not on a resumed session.
      if (!confinementShown && tools === "workspace" && options.session === undefined) {
        confinementShown = true;
        const notice = toolsetConfinementNotice(toolsetNow());
        // A notice, not an error: written to the terminal's error stream as the child's own notice used to be.
        if (notice !== null) above(() => { for (const part of wrapLine(notice, process.stdout.columns ?? null)) process.stderr.write(`${chalk.dim(part)}\n`); });
      }
      if (process.env.TERM === "dumb") io.log(`Working (${provider}/${model}); Ctrl-C cancels.`);
      else chatDisplay.busy(`Working · ${provider}/${model}`);
      const priorSession = sessionId;
      const pendingFork = forkFrom;
      const outcome = await execute(runArgs(extra), { ...runDisplay, stdin: prompt });
      const result = parseNativeChatResult({ stdout: outcome.stdout, truncated: outcome.truncated,
        requestedSessionId: priorSession, forkFrom: pendingFork, previousSummary, childVaultLocked: outcome.vaultLocked });
      if (!result.ok) {
        unresolvedOutcome = true;
        if (result.code === "VAULT_LOCKED") { io.error(result.message); io.fail(); leaving = true; return; }
        io.error(`${result.code}: ${result.message} Chat has stopped without guessing a session ID or retrying the task. Inspect AMC's session evidence before continuing.`);
        io.fail(); leaving = true; return;
      }
      const summary = result.summary;
      const previous = pendingFork === null && previousSummary?.sessionId === summary.sessionId ? previousSummary : null;
      const freshEndings = summary.endings.slice(previous?.endings.length ?? 0);
      sessionId = summary.sessionId;
      selectedHistory = null;
      forkFrom = null;
      saveChatSettings(cwd, sessionId, chatSettings());
      for (const line of renderNativeInteractiveToolResults(cwd, sessionId, chatDisplay.steps())) io.log(line);
      // The live text already shown is the reply when it matches the recorded one; otherwise the recorded reply is shown.
      const fresh = summary.assistantText.slice(previous?.assistantText.length ?? 0);
      const flat = (value: string) => value.replace(/\s+/g, " ").trim();
      const live = flat(chatDisplay.liveText());
      // A resumed session's first summary also carries its earlier replies, ahead of what streamed now.
      const split = live === "" ? -1 : fresh.findIndex((_, at) => flat(fresh.slice(at).join(" ")) === live);
      const shownLive = split >= 0;
      // Earlier replies of a session this chat already showed (a /model fork) are not repeated.
      const unshown = shownLive ? (pendingFork !== null && previousSummary !== null ? [] : fresh.slice(0, split)) : fresh;
      if (unshown.length > 0) {
        io.log(shownLive ? "Earlier replies in this session:" : live === "" ? "Recorded reply:" : "Recorded reply (it differs from the live text above, which was only a preview):");
        for (const block of unshown) for (const line of renderMarkdown(block, process.stdout.columns ?? null)) io.log(line);
      }
      previousSummary = summary;
      const ending = freshEndings.at(-1);
      // HP-04: an unchecked or failed-check turn's status sits right under the reply, in plain words.
      for (const row of summary.turnChecks ?? []) if (row.turn === ending?.turn && needsCheckWarning(row)) io.log(chalk.yellow(describeTurnCheck(row)));
      say(`${provider === "stub" ? "Made-up answers" : model} · ` + renderTurnFooter({ recorded: shownLive || fresh.length > 0, turn: ending?.turn, ending: ending?.reason, usage: summary.usage, context: chatDisplay.context() }));
      // The usage, diagnostics and validation blocks print for a turn that did not finish cleanly; otherwise /status has them.
      const stopped = outcome.cancelRequested && ending?.reason === "cancelled" && !outcome.truncated && summary.driverStatus !== "failed";
      // Exit code 6 with every step on the screen: the person saw what did not run, so one line is enough.
      const seen = outcome.code === 6 && ending?.reason === "complete" && !outcome.cancelRequested && !outcome.truncated && summary.driverStatus !== "failed" && chatDisplay.record() !== null;
      if (!stopped && !seen && !(outcome.code === 0 && ending?.reason === "complete" && summary.driverStatus !== "failed")) for (const line of sessionDetailLines(summary)) io.log(line);
      if (tools === "workspace" && chatDisplay.record() === null) for (const line of renderSessionLists(cwd, sessionId)) io.log(line);
      // Exit codes 3-6 (cancelled, bounded, blocked, side effects unsettled; src/cli/agentLoopOutputOptions.ts) are
      // recorded outcomes, not failed turns. 3-5 show in the recorded ending below; 6 is a `complete` ending whose
      // session side effects did not settle, so it is named here from the code itself.
      const sideEffectsUnsettled = outcome.code === 6;
      if ((outcome.code !== 0 && !(outcome.code !== null && outcome.code >= 3 && outcome.code <= 6)) || outcome.truncated || summary.driverStatus === "failed") {
        io.error("AMC could not finish. Type /inspect or /verify to check what AMC recorded.");
        io.fail();
      } else if (stopped && !sideEffectsUnsettled) {
        say("Stopped. What was done until here is recorded. /inspect shows it.");
      } else if (seen) {
        io.log(chalk.yellow("Not every step ran, or AMC does not know how it ended. /show all lists the steps, /inspect shows the record."));
      } else if (outcome.cancelRequested || ending?.reason !== "complete" || sideEffectsUnsettled) {
        const why = sideEffectsUnsettled && ending?.reason === "complete" ? "the session's side effects did not all settle (a refused, unknown or still-open receipt; exit code 6)" : ending?.reason ?? "no recorded turn ending";
        io.log(`Task completion is not established: ${why}${outcome.cancelRequested ? "; cancellation was requested" : ""}. Driver idle only means it can accept another explicit task; no retry was sent.`);
      }
      // A request cancelled mid-flight leaves unknown token usage, which the signed default policy blocks (smoke H-2).
      const usageNotice = outcome.cancelRequested ? nativeUnknownUsageNotice(cwd, guide.agentId) : null;
      if (usageNotice !== null) io.error(`The next model request may be refused: ${usageNotice}`);
    };
    /** One line of the person: a command, or words for the AI. */
    const hear = async (line: string, whole = (text: string) => text): Promise<void> => {
      if (line.trim() === "") return;
      const typedLine = readLine(line, CHAT_COMMANDS);
      if (typedLine.kind === "message") { await ask(line, false, [], whole); return; }
      if (typedLine.kind === "refused") { io.error(typedLine.why); return; }
      const { command } = typedLine, words = whole(typedLine.words);
      if (command === undefined) { await ask(line, true, [], whole); return; }
      if (command.needsChat === true && commandView.sessionId === null) { io.error("There is no chat yet. Ask something first."); return; }
      let written: string | void;
      try { written = await runNativeInteractiveCommand({ workspace: cwd, command: command.name, sessionId }, () => command.run(words, commandView)); }
      catch (error) { io.error(escapeTerminalControls(error instanceof Error ? error.message : "Native command refused.")); io.fail(); return; }
      // The command wrote the question.
      if (!leaving && typeof written === "string" && written.trim() !== "") await ask(written, readLine(written, CHAT_COMMANDS).kind === "command");
    };
    /** A line that the person sent while something was running. */
    const between = (line: string): void => {
      const sent = { line, ...box.read(line) };
      if (closed || leaving || pendingAnswer !== null || sent.typed.trim() === "") return;
      const read = readLine(sent.typed, CHAT_COMMANDS);
      if (read.kind === "refused") { io.error(read.why); return; }
      if (read.kind === "command" && read.command?.name !== "steer") {
        const { name, command, words } = read;
        if (command?.whileWorking !== true) { wait(sent, `/${escapeTerminalControls(name)} cannot run while the AI works.`); return; }
        command.run(sent.whole(words), commandView).catch((error: unknown) => { io.error(escapeTerminalControls(error instanceof Error ? error.message : "Native command refused.")); });
        return;
      }
      const said = (text: string) => read.kind === "command" ? text.replace(/^\/steer\s*/, "") : text;
      if (said(sent.typed) === "") return;
      const message: WaitingMessage = { line: said(line), typed: said(sent.typed), whole: sent.whole, back: () => said(sent.back()) };
      if (sent.wait || stopping || talk === null) wait(message); else talk.say(message);
    };
    terminal.on("line", between);
    let returned: readonly string[] = [];
    while (!closed && !leaving) {
      // After a stop nothing goes out by itself.
      if (stopping) { stopping = false; returned = waiting.takeAll().map(message => message.back()); }
      const next = waiting.next();
      if (next !== undefined) { io.log(`you> ${escapeTerminalControls(next.line)}`); await hear(next.typed, next.whole); continue; }
      const { command, start } = programFor(runArgs(), runDisplay);
      nextRun.prepare(command, () => start(true));
      asksMessage = true;
      const asked = question("you> ");
      if (!box.open(returned)) for (const line of notSent(returned.map(words => firstWords(plainMessage(words))))) io.log(line);
      returned = [];
      const line = await asked;
      asksMessage = false;
      if (line === null) break;
      const { typed, whole } = box.read(line);
      await hear(typed, whole);
    }
    for (const line of notSent(waiting.show())) io.log(line);
    if (forkFrom !== null) {
      if (unresolvedOutcome) io.error("The attempted fork has no admitted child result. Do not repeat it blindly; inspect the parent's recorded lineage before choosing a continuation.");
      else {
        io.log("The fork remains queued, not created. To continue that selection in this workspace:\n  " + renderNativeGuideCommand({ cwd, argv: ["amc", "agent-loop", "chat", ...routeBaseArgs(), ...chatProfileArgs, ...nativeExtensionRunArgv(extensions), "--fork-from", forkFrom] }));
      }
    }
    if (sessionId !== null) {
      // A resume with no saved settings (an older session) needs every flag.
      const resume = resumeCommand(sessionId, loadChatSettings(cwd, sessionId) === null);
      for (const line of renderExitSummary({ sessionId, summary: previousSummary, resume, verify: renderNativeVerifyHint(cwd, sessionId) })) io.log(line);
    }
  } finally {
    nextRun.stop();
    extensions.unloadAll();
    box.close();
    process.removeListener("SIGINT", cancel);
    terminal.close();
  }
}
