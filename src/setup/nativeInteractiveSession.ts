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
import { chatPlanRefusal, initialPlanMode, PLAN_MODE_ON, PLAN_MODE_RESTORED, togglePlanMode } from "./nativeChatPlanMode.js";
import { reviewNativeMcpConfigurations, NativeMcpConfigError } from "./nativeMcpConfig.js";
import { mergeScopedMcpSelection } from "../mcp/mcpScopes.js";
import { renderNativeFirstUseGuide, renderNativeGuideCommand, renderNativeVerifyHint } from "./nativeFirstUseGuide.js";
import { resolveNativeChatProfile, nativeChatProfileArgv, assertNativeChatProfileCurrent, type NativeChatProfileOptions } from "./nativeChatProfile.js";
import { createNativeInteractiveApprovals } from "./nativeInteractiveApprovals.js";
import { createNativeInteractiveAskUser } from "./nativeInteractiveAskUser.js";
import { createNativeInteractiveSteering } from "./nativeInteractiveSteering.js";
import { interactiveOperator } from "../vault/operatorContext.js";
import { renderSessionLists } from "../tools/builtin/todoTool.js";
import { loadNativeExtensions, nativeExtensionRunArgv, type NativeExtensionManager } from "../extensions/nativeExtensionRuntime.js";
import { prepareSkillTurn, workspaceSkillRoots } from "../skills/skillTurn.js";
import { governedSkillCatalog } from "../skills/skillTiers.js";
import { openSkillSessionGuard } from "../skills/skillSessionGuard.js";
import { resolveNativeValidationSelection } from "./nativeValidationConfig.js";
import { describeTurnCheck, needsCheckWarning } from "../agent/turnVerification.js";
import { nativeRouteFor, paramsFor } from "../cli-agent-options.js";
import { NATIVE_INTERACTIVE_COMMANDS } from "./nativeInteractiveCommands.js";
import { chatExtras } from "./nativeChatExtras.js";
import { listNativeInteractiveSessions, renderNativeInteractiveSession, assertNativeInteractiveSelection, type NativeInteractiveSessionSummary } from "./nativeInteractiveNavigation.js";
import type { ChatCommandView } from "./chat-commands/command.js";
import { CHAT_COMMANDS } from "./chat-commands/index.js";
import { runNativeInteractiveCommand } from "./nativeInteractiveCommandAudit.js";
import { chatWithoutMcp, mcpForChat, NO_MCP_FOR_CHAT, type ChatServers, type McpForChat } from "../mcp/mcpForChat.js";
import { MCP_NEEDED_WORDS, MCP_NEEDS_ENV } from "../mcp/mcpNeeds.js";
import { createNativeInteractiveMcpView } from "./nativeInteractiveMcp.js";
import { renderNativeInteractiveToolResults } from "./nativeInteractiveResults.js";
import { escapeTerminalControls } from "../tools/builtin/askUserTool.js";
import { nativeUnknownUsageNotice } from "../budgets/nativeBudgetAdmission.js";
import { VAULT_LOCKED_PREFIX } from "../vault/vaultLockedError.js";
import { chatVaultPassphrase } from "./nativeChatVault.js";
import { unlockVault, vaultStatus } from "../vault/vault.js";
import { chatSetupDeps } from "./nativeChatSetupIo.js";
import { checkToolsetReadiness, toolsetConfinementNotice } from "../agent/agentToolset.js";
import { LIVE_FRAME_ENV } from "../llm/adapter/liveTextPreview.js";
import { assertForOneStart } from "../cli/ask/forOneStart.js";
import { chatApprovalMode, chatDefaults, usualThinking } from "./nativeChatDefaults.js";
import { resolveChatSetup } from "./nativeChatSetup.js";
import chalk from "chalk";
import { createChatDisplay } from "./nativeChatDisplay.js";
import { renderExitSummary, renderTurnFooter, renderStatusLines, toolsetNotes } from "./nativeChatSummary.js";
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
  /** Scoped server ids (SH-EXT-02), resolved to paths and pins before the review. `false` is `--no-mcp`. */
  readonly mcp?: readonly string[] | false;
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
  /** `--set name=value`: chat settings for this start only (docs/SETTINGS.md). */
  readonly set?: readonly string[];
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
  io = { ...io, log: line => { chatDisplay.clear(); plainIo.log(line); }, error: line => { chatDisplay.clear(); plainIo.error(line); } };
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
      reservedCommands: [...NATIVE_INTERACTIVE_COMMANDS.map(command => command.name), ...skillNames()] });
  } catch (error) {
    io.error(error instanceof Error ? error.message : "Native extensions could not be loaded."); io.fail(); return;
  }
  const terminal = createInterface({ input: process.stdin, output: process.stdout, terminal: true, historySize: 50,
    completer: (line: string, done: (error: null, result: [string[], string]) => void) => { extras.complete(line, done); } });
  let mcpView = createNativeInteractiveMcpView();
  let closed = false;
  let child: ChildProcess | null = null;
  let cancelActiveCommand: (() => void) | null = null;
  let pendingAnswer: ((answer: string | null) => void) | null = null;
  const question = (prompt: string, signal?: AbortSignal): Promise<string | null> => {
    if (closed || signal?.aborted || pendingAnswer !== null) return Promise.resolve(null);
    return new Promise(resolveAnswer => {
      const controller = new AbortController();
      let settled = false;
      const finish = (answer: string | null) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", aborted);
        if (pendingAnswer === finish) pendingAnswer = null;
        controller.abort();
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
    return readApprovalAnswer({ terminal, input: process.stdin, output: process.stdout, question }, prompt, signal);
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

  // The child sees exactly the same installed/source CLI, environment and cwd.
  // No shell, alternate runner, approval bypass, or background session writer.
  // `display.stdin` is written to the child's stdin and closed (the turn prompt: `run -` reads it, so the entered text
  // is never an argv word and a bare "-" is a prompt, not a flag); without it the child's stdin is closed from the start.
  let mcp: McpForChat = NO_MCP_FOR_CHAT, serverNeeded = false;
  const extras = chatExtras({ workspace: cwd, home: options.credentialsHome, servers: () => mcp.kept.map(({ name }) => name), say: line => { io.log(line); }, error: line => { io.error(line); }, question,
    names: () => { try { return [...skillNames(), ...extensions.prepareTurn().commands.map(command => command.name)]; } catch { return []; } } });
  const execute = (args: readonly string[], display: { interactiveApprovals?: boolean; askUser?: boolean; stream?: boolean; stdin?: string } = {}): Promise<{ code: number | null; stdout: string; truncated: boolean; cancelRequested: boolean; vaultLocked: boolean }> => new Promise(resolveResult => {
    let vaultLocked = false;
    let stdout = "";
    let truncated = false;
    let cancelRequested = false;
    const interactiveApprovals = display.interactiveApprovals === true;
    const stream = display.stream === true;
    const steer = stream && interactiveOperator({ workspace: cwd }).ok;
    const ipc = interactiveApprovals || display.askUser === true || steer;
    let running: ChildProcess;
    try {
      // Consent is recorded at chat admission. Later turns must never approve a changed workspace themselves.
      // The piped child follows this terminal's colour decision (chalk honours NO_COLOR, --no-color, TERM=dumb).
      const env: NodeJS.ProcessEnv = { ...runtimeChildEnv(process.env, true), ...(vaultPassphrase === null ? {} : { AMC_VAULT_PASSPHRASE: vaultPassphrase }),
        ...(chalk.level > 0 ? { FORCE_COLOR: String(chalk.level) } : {}), ...(stream ? { [LIVE_FRAME_ENV]: "1" } : {}) };
      delete env[MCP_NEEDS_ENV];
      if (stream && mcp.needs !== null) env[MCP_NEEDS_ENV] = JSON.stringify(mcp.needs);
      if (args[0] === "agent-loop" && args[1] === "run") delete env[TRUST_WORKSPACE_ENV];
      const command = steer ? [...args.slice(0, 2), "--interactive-steer", ...args.slice(2)] : args;
      running = spawn(process.execPath, [...process.execArgv, resolve(entry), ...(selectedAgentId === null ? [] : ["--agent", selectedAgentId]), ...command], {
        cwd, env, shell: false,
        stdio: [display.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe", ...(ipc ? ["ipc" as const] : [])]
      });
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
    const closeSteering = stream ? createNativeInteractiveSteering({
      child: running, terminal, workspace: cwd, answeringQuestion: () => pendingAnswer !== null, cancelling: () => cancelRequested, log: io.log, error: io.error
    }) : null;
    const requestCancel = () => {
      if (cancelRequested) return;
      cancelRequested = true;
      io.error("Cancelling the active command; waiting for its recorded outcome… Approval input is stopped; any already-recorded decision is not revoked.");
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
      if (stream && text.includes(MCP_NEEDED_WORDS)) serverNeeded = true;
      if (stream) chatDisplay.child(text);
      else io.error(text.trimEnd());
    });
    running.once("error", () => { io.error("Could not start the AMC command."); });
    running.once("close", code => {
      void (async () => {
        let finalCode = code;
        running.removeListener("message", onMcpReceipt);
        closeSteering?.();
        if (display.stream) currentMcpView.settled();
        askUser?.close();
        try { await approvals?.close(); }
        catch { io.error("Native approval cleanup did not complete cleanly; inspect the recorded request before continuing."); finalCode = 1; }
        finally {
          if (stream) chatDisplay.end();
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
    try {
      assertForOneStart(options.set, { ...(options.session === undefined ? {} : { session: options.session }), thinking: [options.effort, options.thinking, options.reasoningEffort, options.thinkingBudget].some(given => given !== undefined) },
        { provider: provider!, model: guide.model, tools });
    } catch (error) { io.error(error instanceof Error ? error.message : "AMC cannot use this setting."); io.fail(); return; }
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
    try { options = { ...options, ...mergeScopedMcpSelection({ ...options, mcp: options.mcp === false ? undefined : options.mcp }, cwd), mcp: options.mcp }; }
    catch (error) { io.error(error instanceof Error ? error.message : "MCP scope resolution refused."); io.fail(); return; }
    if (options.mcpConfigSha256 !== undefined && options.mcpConfig === undefined) {
      io.error("--mcp-config-sha256 requires --mcp-config."); io.fail(); return;
    }
    let mcpArgs: string[] = [], namedMcp: string[] = [], mcpBefore: { readonly chat: string; readonly mcp: McpForChat } | null = null;
    const asksPerson = modeGated || approvalClass !== undefined, reviewClass = approvalClass !== undefined && isActionClass(approvalClass) ? approvalClass : "WRITE_HIGH";
    if (options.mcpConfig !== undefined) {
      if (tools !== "workspace" || !asksPerson) {
        io.error("MCP chat needs the tools of this folder (--tools workspace) and a way of asking (--approval-mode default, or --approve-tools). Catalog discovery and grant review are separate explicit steps."); io.fail(); return;
      }
      try {
        // The run child repeats this review against the forwarded pins before any server starts.
        const named = reviewNativeMcpConfigurations(options.mcpConfig, options.mcpConfigSha256, cwd, reviewClass);
        namedMcp = named.map(({ config }) => config.config.server.id);
        mcpArgs = named.flatMap(({ config }) => ["--mcp-config", config.path, "--mcp-config-sha256", config.sha256]);
      } catch (error) {
        io.error(error instanceof NativeMcpConfigError ? error.message : "MCP chat preflight refused before server startup."); io.fail(); return;
      }
    }
    // The servers that are switched on in this folder, or the ones that a chat began with (src/mcp/mcpForChat.ts).
    const chosenMcp = (began: ChatServers | null | undefined, none = options.mcp === false): McpForChat => mcpForChat({ workspace: cwd, credentialsHome: options.credentialsHome, began, approvalClass: reviewClass,
      without: none ? "" : chatWithoutMcp({ tools, toolsTyped: options.tools !== undefined, fixedTools: profile.presetSnapshot?.toolNames !== undefined, onlyPlans: approvalMode?.ok === true && approvalMode.mode === "plan", asks: asksPerson }),
      typed: { paths: options.mcpConfig ?? [], pins: options.mcpConfigSha256 } });
    mcp = chosenMcp(sessionId === null ? undefined : saved === null ? null : saved.servers ?? null);
    if (mcp.stop !== null) { io.error(mcp.stop); io.fail(); return; }
    if (mcp.copy && sessionId !== null) { forkFrom = sessionId; sessionId = null; }
    // Checked before the first task: each turn's run refuses a workspace that is not ready, and chat would stop there.
    // Servers named by hand and delegation add tools only the run knows, so those chats are left to the run's own check.
    const readiness = tools === "workspace" && mcpArgs.length === 0 && options.delegate !== true ? checkToolsetReadiness(cwd, { additionalCapabilities: mcp.reviewed.flatMap(({ review }) => review.capabilities) }) : null;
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
    const routeArgs = () => [...routeBaseArgs(), ...mcp.args, ...nativeChatProfileArgv(profile)];
    const chatProfileArgs = [...(options.trustWorkspace === true ? ["--trust-workspace"] : []), ...nativeChatProfileArgv(profile, "chat")];
    // What `--session`/`--continue` restores from the saved settings (nativeChatInput.ts); the rest stays on the resume line.
    // The stand-in model takes no --model, --base-url or --credential (its guide refuses them).
    const chatSettings = (): ChatSettings => Object.fromEntries(Object.entries({ provider, ...(provider === "stub" ? {} : { model }), tools, maxSteps, maxTokens,
      effort: options.effort, thinking: options.thinking, reasoningEffort: options.reasoningEffort, thinkingBudget: options.thinkingBudget, cacheRetention: options.cacheRetention,
      maxRetries: options.maxRetries, retryMaxDelay: options.retryMaxDelay, retryMaxProviderDelay: options.retryMaxProviderDelay,
      contextWindow: options.contextWindow, compactThreshold: options.compactThreshold,
      autoSummary: options.autoSummary === false ? false : undefined, autoCompact: options.autoCompact === false ? false : undefined,
      servers: mcp.kept.length === 0 ? undefined : mcp.kept
    }).filter(([, value]) => value !== undefined)) as ChatSettings;
    const resumeCommand = (id: string, full = false) => renderNativeGuideCommand({ cwd, argv: ["amc", "agent-loop", "chat",
      ...(full ? [...routeBaseArgs(), ...(loadChatSettings(cwd, id) === null ? mcp.args : [])] : ["--agent", guide.agentId, ...passedFlags, ...(options.unsafeUnconfinedShell === true ? ["--unsafe-unconfined-shell"] : []),
        ...(options.webSearchSearxng === undefined ? [] : ["--web-search-searxng", options.webSearchSearxng]), ...mcpArgs, ...validationArgs]),
      ...chatProfileArgs, ...(planMode ? ["--plan"] : []), ...nativeExtensionRunArgv(extensions), "--session", id] });
    const toolsetNow = () => checkToolsetReadiness(cwd, options.unsafeUnconfinedShell === true ? { unconfinedShell: "cli-flag" } : {});
    let confinementShown = false;
    const say = (line: string) => { for (const part of wrapLine(line, process.stdout.columns ?? null)) io.log(part); };
    const showScope = () => {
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
      if (mcpArgs.length > 0) say("MCP tools use each reviewed catalog and pinned config. Each turn starts and disposes its own configured servers; a changed catalog or config refuses the run. /mcp details shows each mount.");
      if (mcp.kept.length > 0) say(`Tool programs in this chat: ${mcp.kept.map(({ name }) => name.slice(name.indexOf(":") + 1)).join(", ")}. See, try and switch them: /mcp. What they offer you: /${mcp.kept[0]!.name.split(":")[1]}: and @${mcp.kept[0]!.name.split(":")[1]}: with the Tab key. Without them: amc chat --no-mcp`);
      for (const line of mcp.says) say(line);
      if (extensions.list().length > 0) say(`Signed native extensions: ${extensions.list().map(item => item.id).join(", ")}. /extensions lists their commands and reviewed digests.`);
      if (validation) say(`Public task checks: ${validation.checks.map(check => check.title).join(", ")}. Existing shell permissions and approvals still apply.`);
      say(`Limits per question: ${maxSteps} steps. Each AI answer can use up to ${maxTokens} tokens.`);
      if (planMode) say(planStart.restored ? PLAN_MODE_RESTORED : PLAN_MODE_ON);
      if (sessionId || forkFrom) say(`Chat: ${sessionId ?? "new"}${forkFrom === null ? "" : `. Continues from ${forkFrom}.`}`);
    };
    showScope();
    if (forkFrom !== null) io.log("AMC copies the checked chat into a new one. If it cannot read the history, it refuses the copy.");
    say(process.env.TERM === "dumb"
      ? "Type /help for commands. Ctrl-C asks AMC to cancel or leaves an idle chat."
      : "Type /help for commands. Tab completes them. Arrow keys recall your words here. Ctrl-C asks AMC to cancel or leaves an idle chat.");
    say("Use @path to attach a file. Check the line under each answer to see whether AMC recorded it.");
    if (usual.note !== undefined) say(usual.note);
    if (saved !== null && sessionId !== null) say(`Continuing chat ${sessionId} with its original settings.`);
    if (options.session !== undefined) io.log("The first answer includes earlier answers from this chat.");
    say("Ask a question, or type /exit to leave. Try: What is missing from a meeting invite with no time?");
    const handleBuiltin = async (text: string): Promise<boolean> => {
      if (text === "/exit") return true;
      if (text === "/help") {
        showScope();
        for (const command of NATIVE_INTERACTIVE_COMMANDS) io.log(`/${command.name} — ${command.description}`);
        const available = extensions.prepareTurn().commands;
        if (available.length) io.log("Signed extension commands: " + available.map(command => `/${command.name}`).join(", "));
        const skills = [...skillNames()];
        if (skills.length) io.log("Installed skill names (resolved on use): " + skills.map(name => `/${escapeTerminalControls(name)}`).join(", "));
        return false;
      }
      if (text === "/plan") { const next = togglePlanMode(planMode, planRefusal); planMode = next.on; (next.refused ? io.error : say)(next.message); return false; }
      if (text === "/status") {
        const scope: string[] = [];
        const toolset = tools === "workspace" ? toolsetNow() : null;
        const shell = toolset === null ? null : `Shell: ${toolset.shell.offered ? `offered, ${toolset.shell.boundary ?? "UNCONFINED"}` : "not offered"}${toolset.shell.reason ? ` (${toolset.shell.reason})` : ""}. File tools: limited by policy; process confinement: ${toolset.sandboxReason ?? "unknown"}.`;
        const capture = { ...io, log: (line: string) => { scope.push(line); } };
        const keep = io; io = capture; try { showScope(); } finally { io = keep; }
        const known = sessionId ?? forkFrom;
        // Commands stay on one line so they can be copied; the prose wraps.
        for (const line of renderStatusLines({ scope, notes: toolset === null ? [] : toolsetNotes(toolset), shell, summary: previousSummary,
          resume: sessionId === null ? null : resumeCommand(sessionId, true), verify: known === null ? null : renderNativeVerifyHint(cwd, known) })) {
          if (/^(Continue in this folder|Check the record):/.test(line)) io.log(line); else say(line);
        }
        return false;
      }
      if (text === "/model" || text.startsWith("/model ")) {
        const next = text.slice("/model".length).trim();
        if (provider === "stub") { say(`Model: ${provider}/${model}, the stand-in model. It has no other models; start chat with a real provider to choose one.`); return false; }
        if (next === "") { say(`Model: ${provider}/${model}. To use another model of this provider from the next task: /model <name>.`); return false; }
        try { nativeRouteFor(provider!, { ...options, ...(guide.baseUrl === null ? {} : { baseUrl: guide.baseUrl }) }, next); }
        catch (error) { io.error(escapeTerminalControls(error instanceof Error ? error.message : "That model cannot be used with this provider.")); return false; }
        model = next;
        const fitting = usualThinking(cwd, typed, { provider: provider!, model: next, tools });
        options = { ...options, effort: typed.effort, ...fitting.flags };
        if (options.maxTokens === undefined) maxTokens = chatDefaults(cwd, provider!, next).maxTokens;
        // A session keeps the model it was started with, so the conversation continues in a new session (a fork).
        if (sessionId !== null && forkFrom === null) forkFrom = sessionId;
        say(`Model set to ${escapeTerminalControls(next)}.${forkFrom === null ? "" : ` Your next task continues this conversation in a new session that uses it; session ${forkFrom} is kept as it is.`}`);
        if (fitting.note !== undefined) say(fitting.note);
        return false;
      }
      if (text === "/clear") {
        // A new chat has the tool programs that are on now.
        const its = chosenMcp(undefined);
        if (its.stop !== null) { io.error(its.stop); return false; }
        mcp = its;
        if (process.stdout.isTTY && process.env.TERM !== "dumb") process.stdout.write("\x1b[2J\x1b[3J\x1b[H");
        const earlier = sessionId;
        sessionId = null; forkFrom = null; previousSummary = null; selectedHistory = null;
        options = { ...options, effort: typed.effort, ...usualThinking(cwd, { ...typed, session: undefined, forkFrom: undefined }, { provider: provider!, model, tools }).flags };
        say(`Cleared. Your next task starts a new conversation.${earlier === null ? "" : ` The earlier session is kept: ${earlier} (resume it with /resume).`}`);
        for (const line of its.says) say(line);
        return false;
      }
      if (text === "/sessions" || text === "/resume") {
        try {
          const rows = listNativeInteractiveSessions(cwd, guide.agentId);
          io.log("Recent sessions (metadata checked; payloads not read; no writer acquired):");
          rows.forEach((row, at) => io.log(`${at + 1}. ${renderNativeInteractiveSession(row)}`));
          if (!rows.length) { io.log("No recorded conversations are available."); return false; }
          if (text === "/sessions") return false;
          const choice = await question("Session number to inspect (blank cancels): ");
          if (!choice?.trim()) { io.log("Session selection cancelled; no writer acquired."); return false; }
          const selected = /^[1-9][0-9]*$/.test(choice.trim()) ? rows[Number(choice.trim()) - 1] : undefined;
          if (!selected) { io.error("Choose a listed session number; no writer acquired."); return false; }
          io.log(renderNativeInteractiveSession(selected));
          const report = await execute(["session", "show", "--", selected.sessionId]);
          if (report.stdout.trim()) io.log(escapeTerminalControls(report.stdout.trimEnd()));
          if (report.code !== 0 || report.truncated || report.cancelRequested) { io.error("Session inspection did not settle completely; no selection was changed."); return false; }
          assertNativeInteractiveSelection(cwd, guide.agentId, selected);
          const confirm = await question("Type resume to select this session (blank cancels): ");
          if (confirm !== "resume") { io.log("Session selection cancelled; no writer acquired."); return false; }
          selectedHistory = assertNativeInteractiveSelection(cwd, guide.agentId, selected);
          const its = chosenMcp(loadChatSettings(cwd, selected.sessionId)?.servers ?? null);
          if (its.stop !== null) { io.error(its.stop); return false; }
          mcp = its;
          for (const line of its.says) say(line);
          sessionId = its.copy ? null : selected.sessionId; forkFrom = its.copy ? selected.sessionId : null; previousSummary = null;
          options = { ...options, effort: typed.effort, ...usualThinking(cwd, { ...typed, session: selected.sessionId }, { provider: provider!, model, tools }).flags };
          io.log(`Session selected: ${selected.sessionId}. The next explicit task verifies history before acquiring its writer.`);
        } catch (error) { io.error(escapeTerminalControls(error instanceof Error ? error.message : "Session navigation unavailable; no writer acquired.")); }
        return false;
      }
      if (text === "/extensions") {
        try { io.log(JSON.stringify({ loaded: extensions.inspect(), commands: extensions.listCommands() }, null, 2)); }
        catch (error) { io.error(error instanceof Error ? error.message : "An extension no longer verifies."); }
        return false;
      }
      if (text === "/load") {
        const path = await question("Already signed extension manifest path (blank cancels): ");
        if (!path?.trim()) return false;
        try {
          const loaded = extensions.load(resolve(cwd, path.trim()));
          io.log(`Loaded ${loaded.id}; pinned manifest ${loaded.manifestDigest}. Its context and commands apply to the next turn.`);
        } catch (error) { io.error(error instanceof Error ? error.message : "Extension load refused."); }
        return false;
      }
      if (text === "/unload") {
        const id = await question("Loaded extension ID to unload (blank cancels): ");
        if (!id?.trim()) return false;
        io.log(extensions.unload(id.trim()) ? "Extension unloaded for future turns. Existing conversation and evidence remain." : "No loaded extension has that ID.");
        return false;
      }
      if (text === "/compact") {
        if (sessionId === null || forkFrom !== null) { io.error("Run a task in the current session before compacting it."); return false; }
        const listed = await execute(["session", "compact", sessionId, "--list", "--json"]);
        let head: string;
        try {
          const plan = JSON.parse(listed.stdout) as { ok?: boolean; headEventHash?: string; entries?: unknown[]; error?: unknown };
          if (listed.code !== 0 && !listed.truncated && plan.ok === false && typeof plan.error === "string") {
            io.error(escapeTerminalControls(plan.error));
            return false;
          }
          if (listed.code !== 0 || listed.truncated || plan.ok !== true || typeof plan.headEventHash !== "string" || !Array.isArray(plan.entries)) throw new Error("Invalid compaction listing");
          head = plan.headEventHash;
          io.log(JSON.stringify(plan.entries, null, 2));
        } catch { io.error("Could not read a valid compaction plan. The session was not changed."); return false; }
        const origins = await question("Ordered origin event IDs to summarize (comma separated; blank cancels): ");
        if (!origins?.trim()) return false;
        const summary = await question("UTF-8 summary file path (blank cancels): ");
        if (!summary?.trim()) return false;
        const reason = await question("Reason for this compaction (blank cancels): ");
        if (!reason?.trim()) return false;
        const compacted = await execute(["session", "compact", sessionId, "--origins", origins.trim(),
          "--summary-file", resolve(cwd, summary.trim()), "--reason", reason.trim(), "--expect-head", head, "--json"]);
        if (compacted.stdout.trim()) io.log(compacted.stdout.trimEnd());
        if (compacted.code !== 0 || compacted.truncated) io.error("Compaction refused or did not return a complete receipt. Inspect the session before continuing.");
        else io.log("Compaction recorded; original evidence is retained. /verify checks reconstruction separately.");
        return false;
      }
      if (text === "/fork cancel") {
        if (forkFrom === null) io.log("No fork is queued.");
        else {
          // The chat itself is bound to the tool programs that it began with.
          if (mcpBefore !== null && mcpBefore.chat === sessionId) mcp = mcpBefore.mcp;
          forkFrom = null;
          io.log(sessionId === null ? "Queued fork cleared. The next task starts a new independent session; no existing history was changed."
            : `Queued fork cleared. The next task resumes ${sessionId}; no existing history was changed.`);
        }
        return false;
      }
      if (text === "/fork") {
        if (sessionId === null) io.error("Run a task or resume a session before forking.");
        else { forkFrom = sessionId; io.log(`Fork queued from ${sessionId}. Your next task copies the verified conversation into a new signed session; unsupported history refuses. No child has been created yet.`); }
        return false;
      }
      if (text === "/inspect" || text === "/verify") {
        const target = sessionId ?? forkFrom;
        if (target === null) { io.error("There is no recorded session yet."); return false; }
        const report = await execute(text === "/inspect" ? ["session", "show", "--", target] : ["agent-loop", "verify", "--", target]);
        if (report.stdout.trim()) io.log(report.stdout.trimEnd());
        // /verify runs agent-loop verify with the operator's trust (AMC home trust list, AMC_EXPECTED_MONITOR_FINGERPRINT);
        // a refusal there includes an unpinned monitor key, so say "not verified", not that the command broke (P0-51).
        if (report.code !== 0 || report.truncated) {
          io.error(text === "/verify" && !report.truncated
            ? "Not verified: the report above is failed or untrusted. No verified result is claimed."
            : "The inspection command failed or its output exceeded the display limit.");
          io.fail();
        }
        return false;
      }
      return false;
    };
    /** `/mcp on` and `/mcp off`. A recorded chat is bound to its tool programs, so it goes on in a copy, as after /model. */
    const useMcp = (servers: ChatServers): readonly string[] => {
      const its = chosenMcp(servers, false);
      if (its.stop !== null) throw new Error(its.stop);
      if (JSON.stringify(its.kept) !== JSON.stringify(mcp.kept)) {
        if (sessionId !== null && mcpBefore?.chat !== sessionId) mcpBefore = { chat: sessionId, mcp };
        forkFrom ??= sessionId; mcp = its;
      }
      return its.says;
    };
    const commandView = (): ChatCommandView => ({ workspace: cwd, agentId: guide.agentId, provider: provider!, model, tools, sessionId, copyWaits: forkFrom !== null, summary: previousSummary,
      say, log: io.log, error: io.error, question, amc: execute, servers: { home: options.credentialsHome, get now() { return mcp.kept; }, named: namedMcp, last: () => mcpView.render(), use: useMcp } });
    while (!closed) {
      const typedLine = await question("you> ");
      if (typedLine === null) break;
      const taken = await extras.take(typedLine);
      if (taken === null) continue;
      let entered = taken.words, text = entered.trim();
      if (text.length === 0) continue;
      if (text.startsWith("/") && (entered[0] !== "/" || !/^\/[a-z][a-z0-9_-]{0,63}(?::[a-z0-9][a-z0-9_-]{0,63})?(?:[ \t]+[\s\S]*)?$/.test(text))) {
        io.error("Slash commands must start at the first character and use lowercase names (ns:name for a namespaced command). /help lists commands."); continue;
      }
      const name = /^\/([^ \t]+)/.exec(text)?.[1];
      if (name === "steer") { io.error("Steering needs a running task. Type /steer followed by your message while the task is working."); continue; }
      if (NATIVE_INTERACTIVE_COMMANDS.some(command => command.name === name)) {
        const own = CHAT_COMMANDS.find(command => command.name === name);
        if (own === undefined && text !== `/${name}` && text !== "/fork cancel" && name !== "model") { io.error(`/${name} prompts for its inputs; use /help.`); continue; }
        try {
          const done = await runNativeInteractiveCommand({ workspace: cwd, command: name!, sessionId },
            async () => own === undefined ? handleBuiltin(text) : own.run(text.slice(name!.length + 1).trim(), commandView()));
          if (done === true) break;
          if (typeof done !== "string" || done.trim() === "") continue;
          entered = done; text = done.trim(); // the command wrote the question
        } catch (error) { io.error(escapeTerminalControls(error instanceof Error ? error.message : "Native command refused.")); io.fail(); continue; }
      }
      let prompt = entered;
      if (!text.startsWith("/")) {
        const attached = attachMentionedFiles(cwd, entered, [], taken.pages);
        for (const note of attached.notes) say(note);
        prompt = [attached.prompt, ...taken.texts].join("\n\n");
      }
      try {
        assertNativeChatProfileCurrent(profile);
        const extensionTurn = extensions.prepareTurn();
        const skills = skillNames();
        if (extensionTurn.commands.some(command => skills.has(command.name))) {
          io.error("An extension command now conflicts with an installed skill. Unload the conflicting extension before continuing."); continue;
        }
        if (text.startsWith("/")) {
          const expanded = extensions.expandCommand(text);
          if (expanded === null) {
            const skill = prepareSkillTurn({ workspace: cwd, prompt: text, amcHome: options.credentialsHome, acceptedBy: "cli", guard: chatSkills });
            if (!skill.ok) { io.error(skill.reason); continue; }
            // Preserve the slash command: the child resolves and records its own
            // skill context alongside workspace instructions and extensions.
          } else {
            prompt = expanded.prompt;
            io.log(`Using signed command ${expanded.extensionId}/${expanded.command}; manifest ${expanded.manifestDigest}.`);
          }
        }
      } catch (error) { io.error(error instanceof Error ? error.message : "The selected native composition changed."); io.fail(); continue; }
      if (selectedHistory !== null) {
        try { assertNativeInteractiveSelection(cwd, guide.agentId, selectedHistory); }
        catch (error) { io.error(escapeTerminalControls(error instanceof Error ? error.message : "Session selection changed; use /resume again.")); continue; }
      }
      chatDisplay.beginTurn();
      // Once per chat, from this process's own readiness check (never from the child's output); not on a resumed session.
      if (!confinementShown && tools === "workspace" && options.session === undefined) {
        confinementShown = true;
        const notice = toolsetConfinementNotice(toolsetNow());
        // A notice, not an error: written to the terminal's error stream as the child's own notice used to be.
        if (notice !== null) for (const part of wrapLine(notice, process.stdout.columns ?? null)) process.stderr.write(`${chalk.dim(part)}\n`);
      }
      if (process.env.TERM === "dumb") io.log(`Working (${provider}/${model}); Ctrl-C cancels.`);
      else chatDisplay.busy(`Working · ${provider}/${model}`);
      const priorSession = sessionId;
      const pendingFork = forkFrom;
      const outcome = await execute(["agent-loop", "run", ...routeArgs(), ...(planMode ? ["--plan"] : []), ...nativeExtensionRunArgv(extensions),
        ...(approvalClass === undefined && !modeGated ? [] : ["--interactive-approvals"]), ...(tools === "workspace" ? ["--interactive-ask-user"] : []),
        "--keep-open", "--json", "--stream",
        ...(forkFrom !== null ? ["--fork-from", forkFrom] : sessionId === null ? [] : ["--session", sessionId]), "--", "-"],
        { interactiveApprovals: approvalClass !== undefined || modeGated, askUser: tools === "workspace", stream: true, stdin: prompt });
      const result = parseNativeChatResult({ stdout: outcome.stdout, truncated: outcome.truncated,
        requestedSessionId: priorSession, forkFrom: pendingFork, previousSummary, childVaultLocked: outcome.vaultLocked });
      if (!result.ok) {
        unresolvedOutcome = true;
        // The line above names the server and the way on. The question was not sent.
        if (serverNeeded) { io.fail(); break; }
        if (result.code === "VAULT_LOCKED") { io.error(result.message); io.fail(); break; }
        io.error(`${result.code}: ${result.message} Chat has stopped without guessing a session ID or retrying the task. Inspect AMC's session evidence before continuing.`);
        io.fail(); break;
      }
      const summary = result.summary;
      const previous = pendingFork === null && previousSummary?.sessionId === summary.sessionId ? previousSummary : null;
      const freshEndings = summary.endings.slice(previous?.endings.length ?? 0);
      sessionId = summary.sessionId;
      selectedHistory = null;
      forkFrom = null;
      saveChatSettings(cwd, sessionId, chatSettings());
      for (const line of renderNativeInteractiveToolResults(cwd, sessionId)) io.log(line);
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
      if (!(outcome.code === 0 && ending?.reason === "complete" && summary.driverStatus !== "failed")) for (const line of sessionDetailLines(summary)) io.log(line);
      if (tools === "workspace") for (const line of renderSessionLists(cwd, sessionId)) io.log(line);
      // Exit codes 3-6 (cancelled, bounded, blocked, side effects unsettled; src/cli/agentLoopOutputOptions.ts) are
      // recorded outcomes, not failed turns. 3-5 show in the recorded ending below; 6 is a `complete` ending whose
      // session side effects did not settle, so it is named here from the code itself.
      const sideEffectsUnsettled = outcome.code === 6;
      if ((outcome.code !== 0 && !(outcome.code !== null && outcome.code >= 3 && outcome.code <= 6)) || outcome.truncated || summary.driverStatus === "failed") {
        io.error("AMC could not finish. Type /inspect or /verify to check what AMC recorded.");
        io.fail();
      } else if (outcome.cancelRequested || ending?.reason !== "complete" || sideEffectsUnsettled) {
        const why = sideEffectsUnsettled && ending?.reason === "complete" ? "the session's side effects did not all settle (a refused, unknown or still-open receipt; exit code 6)" : ending?.reason ?? "no recorded turn ending";
        io.log(`Task completion is not established: ${why}${outcome.cancelRequested ? "; cancellation was requested" : ""}. Driver idle only means it can accept another explicit task; no retry was sent.`);
      }
      // A request cancelled mid-flight leaves unknown token usage, which the signed default policy blocks (smoke H-2).
      const usageNotice = outcome.cancelRequested ? nativeUnknownUsageNotice(cwd, guide.agentId) : null;
      if (usageNotice !== null) io.error(`The next model request may be refused: ${usageNotice}`);
    }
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
    extensions.unloadAll();
    process.removeListener("SIGINT", cancel);
    terminal.close();
  }
}
