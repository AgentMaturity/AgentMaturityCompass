import { showSkillCatalogSelection } from "./cli/skillCatalogOptions.js";
import { loadAgentDefinitionsForRun, showAgentDefinitionSelection } from "./cli/agentDefinitionOptions.js";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
/**
 * The operator surface for the agent loop (plan P3.2 stage 4).
 *
 * `amc agent-loop run` is the first command in this repository that RUNS AN
 * AGENT: it opens a session, composes the seams, drives a turn, and then reports
 * what the signed log says happened. `amc agent-loop verify` is the other half —
 * it re-derives every model request from that log and checks the chains, so the
 * claim "the run is reconstructable and signed" is something an operator can
 * check rather than something a test asserted once.
 *
 * WHY IT IS `agent-loop` AND NOT `agent`. `amc agent` is already the agent
 * REGISTRY — a different thing entirely, about records of agents rather than
 * running one. Overloading it would be the same blur ADR-0009 removed between
 * "AMC observed an external agent" and "AMC ran one".
 *
 * WHY THE RUN GOES THROUGH THE COMPOSED TREE. `./kernel/agentLoopRunner.js`
 * composes `amcCredentials` → `amcLlm` → `amcAgentLoop` and drives the turn from
 * there. Building an `AgentDriver` here instead would have been one import
 * shorter and would have left three Cordis services with no caller but their own
 * tests. The packaged runtime bundles the kernel and its workspace dependencies
 * through src/kernel/amcRuntime.ts.
 *
 * HOW A TURN IS CANCELLED. Ctrl-C and `--cancel-after` name a user stop;
 * SIGTERM names a parent stop requested by `signal:SIGTERM`. Each writes a
 * signed `loop/cancel` and closes the turn `cancelled` with its cause in the hashed `turn/end`.
 */
import { Option, type Command } from "commander";
import { resolveAgentId } from "./fleet/paths.js";
import chalk from "chalk";
import {
  STUB_PROVIDER_ID,
  STUB_PROVIDER_MODEL,
  stubProviderTransport
} from "./agent/stubProvider.js";
import type { LoopNotification } from "./agent/loopTypes.js";
import { liveBudgetRefusalCause, liveNativeFailureGuidance, nativeFailureGuidance } from "./agent/nativeFailureGuidance.js";
import { nativeUnknownUsageNotice } from "./budgets/nativeBudgetAdmission.js";
import { missingCredentialGuidance } from "./setup/nativeFirstUseGuide.js";
import { fallbackRoutesFor } from "./cli/agentFallbackRoutes.js";
import { echoToolSeam } from "./agent/echoTool.js";
import { MAX_ACTIVE_CHILDREN_HELP, NO_DELEGATE_STOP_HELP, VALIDATION_REPAIR_HELP, VERIFY_ON_STOP_OFF_HELP, WEB_SEARCH_SEARXNG_HELP, resolveBreadthRun, withBreadthRunOptions } from "./cli/agentLoopBreadthOptions.js";
import { leaseFileToken, withLeaseFileOption } from "./cli/agentLoopLeaseFile.js";
import { answerDespiteCleanup, reportContinueRefusal, reportEvidenceIntegrityRefusal, reportRecordsBusy, resolveContinuityRun, withContinuityChatOptions, withContinuityRunOptions, type ContinuityOptions } from "./cli/agentLoopContinuityOptions.js";
import { agentToolset, toolsetConfinementNotice, type AgentToolset } from "./agent/agentToolset.js";
import { runLease } from "./leases/runLease.js";
import { NATIVE_DELEGATION_CAPABILITIES, selectSupportedNativeTools } from "./agent/nativeToolCapabilities.js";
import { mcpNeedsFrom, mcpWordsOfRun } from "./mcp/mcpNeeds.js";
import { resolveNativeValidationSelection } from "./setup/nativeValidationConfig.js";
import type { RunServers } from "./mcp/mountRunServers.js";
import { NativeMcpConfigError, reviewedNativeMcpApprovalOptions, type ReviewedNativeMcpServer } from "./setup/nativeMcpConfig.js";
import { DEFAULT_MAX_DELEGATION_DEPTH } from "./agent/delegationIdentity.js";
import { parseDelegationScope } from "./agent/delegationScope.js";
import { parseSubagentStopConditions } from "./agent/subagentStopConditions.js";
import { recordSkillStart } from "./skills/skillEvidence.js";
import { admitLoadedSkill, applySkillToolRestriction, prepareSkillTurn, workspaceSkillRoots } from "./skills/skillTurn.js";
import { governedSkillCatalog, type GovernedSkill } from "./skills/skillTiers.js";
import { loadNativeExtensions, type NativeExtensionManager, type NativeExtensionTurn } from "./extensions/nativeExtensionRuntime.js";
import { denyPromptByCommandHooks } from "./extensions/nativeCommandHooks.js";
import { mergeScopedMcpSelection } from "./mcp/mcpScopes.js";
import { bindNativeMcpResourceStatus, projectNativeResourceStatus, type NativeMcpResourceSource } from "./prompt/context/nativeResourceStatus.js";
import { explicitPresetCompositionOptions, nativePresetCompositionSources } from "./cli/agentCompositionSources.js";
import { presetChoices, presetCompositionDigest, resolvePreset, type AgentPreset } from "./presets/agentPresets.js";
import { delegationTurnOptions } from "./agent/providers/delegationProviders.js";
import { foreignDelegateRunner } from "./cli/agentLoopForeignDelegate.js";
import type { SubagentRunner } from "./agent/subagentSpawn.js";
import { loadVerifiedToolsConfigSnapshot } from "./toolhub/toolhubValidators.js";
import { EMPTY_TOOL_SEAM, type AgentToolSeam } from "./agent/toolSeam.js";
import type { SubagentCapability } from "./agent/delegateTool.js";
import type { ComposedToolSession } from "./kernel/agentLoopRunner.js";
import { readAgentRunSummary } from "./agent/runReport.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { withTrustFlags, type TrustFlags } from "./cli-trust-flags.js";
import { runAgentLoopVerification } from "./cli/agentLoopVerification.js";
import { registerPromptCommands } from "./cli-prompt-commands.js";
import { registerNativeScheduleCommands } from "./cli-native-schedule-commands.js";
import { registerAgentGuideCommands, selectedAgentOption } from "./cli-agent-guide-commands.js";
import { nativeApprovalInstructions } from "./setup/nativeApprovalInstructions.js";
import { nativeMcpSamplingRun } from "./cli/nativeMcpSamplingRun.js";
import { nativeApprovalRaised } from "./cli/nativeApprovalRaised.js"; import { placeInCopy } from "./session/chatCopyRow.js"; import { copyContext } from "./tools/chatCopy.js";
import { applyNativeDelegationPreset } from "./setup/nativePresetDelegation.js";
import type { ActionClass } from "./types.js"; import { USUAL_STEPS } from "./agent/answerSteps.js"; import { signedRuleFor } from "./rules/commandQuestions.js"; import { recordedLoopSteps } from "./agent/recordedSteps.js";
import { loadNativeImageFiles } from "./attachments/nativeImageFiles.js";
import { loadNativeAudioManifest } from "./attachments/nativeAudioFiles.js";
import type { NativeAudioPart } from "./attachments/nativeAudioInput.js";
import {
  activeChildLimitOption, admitWorkspaceTrust, approvalGateFor, armTurnSignals, collectDelegateStop, collectOption, commandLimitsOf, compactionOption, defaultAgentLoopIo, importRunner, integerOption, liveTextPreviewPrinter, paramsFor, parsedApprovalMode, piAiRouteSelection, renderNotification, resetDelegateStops, routeFor, withReasoningAndRouteOptions,
  type AgentLoopCliIo, type RunOptions
} from "./cli-agent-options.js";
import { readHeadlessPrompt, RUN_EXIT_CODES, runWithOutput, type RunOutput } from "./cli/agentLoopOutputOptions.js";
import { collectMcp, prepareMcpPromptForRun, reportMcpPromptRefused, withMcpPromptRunOptions, withoutMcp } from "./cli/nativeMcpPromptOptions.js";
import type { ContextPlugin } from "./prompt/context/contextTypes.js"; import { USUAL_IDENTITY } from "./prompt/promptTemplates.js";
import type { ShadowRun } from "./cli/agentShadowRun.js";
export type { AgentLoopCliIo, RunOptions } from "./cli-agent-options.js";

export function registerAgentCommands(program: Command, io: AgentLoopCliIo = defaultAgentLoopIo, shadow?: ShadowRun): void {
  // The system-prompt group is registered from here rather than from cli.ts
  // because cli.ts sits at its line-ratchet floor, and because the assembled
  // prompt is the IDENTITY half of the same native-agent surface `agent-loop`
  // runs — the two answer halves of one question and belong together.
  registerPromptCommands(program, io);
  registerNativeScheduleCommands(program, io);

  const group = program
    .command("agent-loop")
    .description("Guide, run, and verify native tasks with signed session evidence for the selected agent");

  registerAgentGuideCommands(group, io);

  for (const parent of [group, program]) withLeaseFileOption(withContinuityChatOptions(withReasoningAndRouteOptions(parent
    .command("chat [question...]")
    .option("--agent <id>", "Choose which agent to use.")
    .description("Ask an AI a question and continue the chat here.")
    .option("--validation-config <path>", "operator JSON containing named public checks")
    .option("--validation-config-sha256 <digest>", "pin exact reviewed validation config bytes").option("--validation-repair <json>", VALIDATION_REPAIR_HELP)
    .option("--validate <id>", "run this public check after each completed turn; repeat to select more", collectOption)
    .option("--extension <manifest>", "load this signed native extension; repeat for multiple manifests", collectOption)
    .option("--extension-pin <sha256>", "exact reviewed digest for each extension in the same order", collectOption)
    .option("--preset <id>", "reviewed signed native composition; pinned for the chat").option("--no-verify-on-stop", VERIFY_ON_STOP_OFF_HELP)
    .option("--persona <text>", "explicit native persona override")
    .option("--delegate", "enable governed in-process child agents; requires workspace tools")
    .option("--no-delegate", "disable child delegation even when a signed preset enables it")
    .option("--max-delegation-depth <n>", "maximum native child depth").option("--max-active-children <n>", MAX_ACTIVE_CHILDREN_HELP)
    .option("--delegate-scope <classes>", "explicit comma-separated child action classes")
    .option("--delegate-stop <condition>", "repeatable child stop: max-turns:N (initial executor turn plus continuations) or timeout-ms:N (whole child lifetime including idle)", collectDelegateStop).option("--no-delegate-stop", NO_DELEGATE_STOP_HELP, resetDelegateStops)
    .option("--provider <id>", "Choose an AI company or type stub for made-up answers.")
    .option("--model <model>", "Name the AI to use. AMC can ask you here.")
    .option("--base-url <origin>", "explicit HTTP(S) provider origin; retained for every turn and resume command")
    .option("--credential <ref>", "credential reference name, never a key value")
    .option("--credentials-home <dir>", "same credential home as agent-loop run").option("--credentials-file <path>", "same explicit credential file as agent-loop run")
    .option("--mcp-config <path>", "reviewed MCP JSON; repeat to mount more servers, each grant keeping its reviewed action class; requires --tools workspace and --approve-tools", collectOption)
    .option("--mcp-config-sha256 <digest>", "require these exact reviewed MCP config bytes; one per --mcp-config, in the same order", collectOption)
    .option("--mcp <id>", "mount a scoped server by id (project:<id> or user:<id> when both exist); repeatable; reviewed exactly like --mcp-config", collectMcp)
    .option("--no-mcp", "start without the MCP servers that are switched on in this folder", withoutMcp)
    .option("--approve-tools <actionClass>", "require the signed approval gate before each tool call")
    .option("--approve-risk <tier>", "approval risk tier (default high)")
    .option("--approval-mode <mode>", "plan, default, accept-edits, untrusted or refuse: which calls a human is asked about, on top of every signed policy; plan runs nothing (SIMULATE); refuse asks nobody and goes on without what needs a yes; not with --approve-tools")
    .option("--tools <mode>", "what the AI may use: workspace (this folder; it asks you first), echo (it only repeats words) or none; by default workspace where the signed rules of the folder allow it")
    .option("--unsafe-unconfined-shell", "macOS without Seatbelt only: offer the native shell UNCONFINED, with your full user rights; ignored where Seatbelt or Bubblewrap confines it, refused on Windows")
    .option("--trust-workspace", "trust this workspace's signed configuration (key set, tools policy and presets) on this machine, recording the consent in the AMC home; otherwise a workspace this machine never trusted is refused (AMC_TRUST_WORKSPACE=1 for headless hosts)")
    .option("--web-search-searxng <origin>", WEB_SEARCH_SEARXNG_HELP)
    .option("--max-tokens <n>", "output-token limit per request (default 512)"),
    "enabled or disabled: DeepSeek, Anthropic, Gemini (includeThoughts) and Ollama (think)")
    .option("--max-steps <n>", `model steps per turn (your chat.steps setting or ${USUAL_STEPS}, 2 for stub)`)
    .option("--context-window <tokens>", "override the reviewed model context window for automatic compaction")
    .option("--compact-threshold <fraction>", "use ratio trigger instead of the catalog token reserve (0.5-0.95)").option("--keep-recent-steps <n>", "newest steps that automatic compaction leaves word for word (1-1024, default 2)")
    .option("--no-auto-summary", "prune old tool output only; never run a model-written summary step")
    .option("--no-auto-compact", "turn automatic compaction off (on by default for a reviewed model context window)")
    .option("--session <id>", "resume this unsealed session; each turn verifies before acquiring its writer")
    .option("--fork-from <id>", "create a child of this verified parent on the first task")
    .action(async (question: string[], opts: import("./setup/nativeChatOptions.js").NativeChatOptions & { continue?: boolean }, command: Command) => {
      const { runNativeInteractiveSession } = await import("./setup/nativeInteractiveSession.js");
      const agentId = selectedAgentOption(command);
      if (opts.continue) {
        if (opts.session !== undefined || opts.forkFrom !== undefined) { io.error(chalk.red("--continue chooses the session itself; it cannot be combined with --session or --fork-from.")); io.fail(); return; }
        try { const goes = await (await import("./setup/nativeChatContinue.js")).chatToContinue(io, opts, { workspace: process.cwd(), agentId: resolveAgentId(process.cwd(), agentId) }); if (goes === null) return; opts = goes; }
        catch (error) { if ((await import("./setup/nativeChatCopies.js")).recordBroken(io, error)) return; throw error; }
      } else if (opts.session ?? opts.forkFrom) { const { recordNamed } = await import("./cli-session-list-commands.js"), whole = (typed?: string) => typed && recordNamed(process.cwd(), typed, agentId); opts = { ...opts, session: whole(opts.session), forkFrom: whole(opts.forkFrom) }; }
      await runNativeInteractiveSession({ ...opts, agentId, workspace: process.cwd(), question: question.join(" ") }, io);
    })));

  withMcpPromptRunOptions(withLeaseFileOption(withContinuityRunOptions(withBreadthRunOptions(withReasoningAndRouteOptions(group
    .command("run")
    .option("--agent <id>", "agent identity; defaults to AMC_AGENT_ID, the current agent, then default")
    .description("Run one agent turn and report what the signed log recorded")
    .option("--validation-config <path>", "operator JSON containing named public checks")
    .option("--validation-config-sha256 <digest>", "pin exact reviewed validation config bytes")
    .option("--validate <id>", "run this public check after the turn completes; repeat to select more", collectOption)
    .option("--extension <manifest>", "load this signed native extension; repeat for multiple manifests", collectOption)
    .option("--extension-pin <sha256>", "exact reviewed digest for each extension in the same order", collectOption)
    .option("--stream", "show provisional live text on stderr; final structured result remains on stdout")
    .argument("[prompt...]", "the prompt that opens the turn")
    .option("--image <path>", "attach original local image or PDF bytes through the signed inbox; repeat for more; requires native image-input support, and a PDF needs Claude, Gemini or OpenAI Responses", collectOption)
    .option("--audio-input <manifest>", "original ordered text/image/WAV input from a canonical local amc-audio-files@1 manifest; requires --provider gemini-audio; exclusive with positional text and --image")
    .option("--provider <id>", `provider route to send on (at a terminal you name one; elsewhere the default is "${STUB_PROVIDER_ID}", a local recording demonstration)`)
    .option("--model <model>", "model to address")
    .option("--base-url <url>", "provider origin, when it differs from the default")
    .option("--credential <ref>", "credential REFERENCE (never a value) the route authenticates with")
    .option("--credentials-home <dir>", "home directory the credentials store reads from")
    .option("--credentials-file <path>", "explicit credentials file, overriding the home layout")
    .option("--mcp-config <path>", "reviewed MCP JSON; repeat to mount more servers under the same signed allowlist; each grant keeps its reviewed action class; requires --tools workspace and --approve-tools", collectOption)
    .option("--mcp-config-sha256 <digest>", "refuse an MCP config changed from these exact reviewed bytes; one per --mcp-config, in the same order", collectOption)
    .option("--mcp <id>", "mount a scoped server from .amc/mcp or <AMC home>/mcp by id (project:<id> or user:<id> when both exist); repeatable", collectOption)
    .option("--max-tokens <n>", "provider max_tokens for each request"),
    "enabled or disabled: DeepSeek, Anthropic (adaptive, or manual with --thinking-budget), Gemini (includeThoughts) and Ollama (think)")
    .option("--max-steps <n>", `how many model steps one turn may take (default ${USUAL_STEPS})`)
    .option("--context-window <tokens>", "override the reviewed model context window for automatic compaction")
    .option("--compact-threshold <fraction>", "use ratio trigger instead of the catalog token reserve (0.5-0.95)").option("--keep-recent-steps <n>", "newest steps that automatic compaction leaves word for word (1-1024, default 2)")
    .option("--no-auto-summary", "prune old tool output only; never run a model-written summary step")
    .option("--no-auto-compact", "turn automatic compaction off (on by default for a reviewed model context window)")
    .option("--tools <mode>", 'tool seam: "workspace" (the governed built-ins), "echo", or "none"')
    .option("--tool-mode <mode>", '"native" (one call per step) or "code" (dispatch from a program)')
    .option("--unsafe-unconfined-shell", "macOS without Seatbelt only: offer the native shell UNCONFINED, with your full user rights; ignored where Seatbelt or Bubblewrap confines it, refused on Windows")
    .option("--trust-workspace", "trust this workspace's signed configuration (key set, tools policy and presets) on this machine, recording the consent in the AMC home; otherwise a workspace this machine never trusted is refused (AMC_TRUST_WORKSPACE=1 for headless hosts)")
    .option("--session <id>", "resume this existing, unsealed session as its next writer (verified before dispatch)")
    .option("--takeover-expired-writer <reason>", "with --session: claim a remote or unresponsive writer whose lease lapsed one lease ago; the reason is recorded")
    .option("--fork-from <id>", "copy this verified parent conversation into a new signed session")
    .option("--keep-open", "leave the session unsealed at exit so a later process can --session it")
    .option(
      "--delegate",
      "offer the `delegate` tool so this run can hand work to in-process children. "
      + "Children share this run's budget and permissions and are recorded against it. "
      + "Requires \"delegate\" in the signed tool allowlist."
    )
    .option("--no-delegate", "disable child delegation even when a signed preset enables it")
    .option("--max-delegation-depth <n>", "how deep a delegation chain may go (default 3)").option("--max-active-children <n>", MAX_ACTIVE_CHILDREN_HELP)
    .option(
      "--delegate-provider <id>",
      "who executes a delegation: \"in-process\" (default) or a foreign CLI such as "
      + "\"claude-cli\". A foreign provider routes the child through AMC's gateway and "
      + "requires AMC Studio to be running."
    )
    .option("--delegate-timeout <ms>", "how long a foreign delegate may run before it is killed")
    .option("--delegate-stop <condition>", "repeatable child stop: max-turns:N (initial executor turn plus continuations) or timeout-ms:N (whole child lifetime including idle); applies to native and foreign children", collectDelegateStop).option("--no-delegate-stop", NO_DELEGATE_STOP_HELP, resetDelegateStops)
    .option(
      "--preset <id>",
      "compose this run from a signed preset in .amc/agents.yaml. Explicit flags override it."
    )
    .addOption(new Option("--preset-composition-sha256 <digest>", "pin the selected signed preset composition for a chat turn").hideHelp())
    .option(
      "--delegate-scope <classes>",
      "comma-separated action classes a delegate may invoke, e.g. READ_ONLY,WRITE_LOW. "
      + "Tools outside them are withheld from the child. Default: unrestricted."
    )
    .option("--fail-first <n>", "stub provider only: answer the first N dispatches with HTTP 429")
    .option("--think-ms <n>", "stub provider only: delay each answer, so a cancel has something to land in")
    .option("--cancel-after <ms>", "cancel the turn after this many milliseconds (Ctrl-C does the same)")
    .option("--steer <text>", "send a steering message mid-turn")
    .option("--steer-after <ms>", "when to send --steer (default 0)")
    .option("--persona <text>", "deployment persona assembled into the system prompt")
    .option("--mission-context", "include the agent's validated mission and constraints as attributed runtime context")
    .option(
      "--approve-tools <actionClass>",
      "require a signed approval before every tool call, decided under this action class's signed rule (a human is asked unless that rule needs 0 approvals, as READ_ONLY's default does)"
    )
    .option("--approve-risk <tier>", "risk tier the approval is raised at (default high)")
    .option("--approval-mode <mode>", "plan, default, accept-edits, untrusted or refuse: which calls a human is asked about, on top of every signed policy; plan runs nothing (SIMULATE); refuse asks nobody and goes on without what needs a yes; not with --approve-tools")
    .option("--interactive-approvals", "send actual queued approval IDs to the native chat parent over dedicated Node IPC")))))
    .option(
      "--approval-exception <file>",
      "ADR-5 exception note (JSON) that auto-allows the classes it names until it expires"
    )
    .option("--json", "Output as JSON")
    .option("--list-skills [name]", "list skill discovery, sources and digests; pass a name to inspect its literal body")
    .option("--list-agents [name]", "list agent definitions (.amc/agents/<name>.md), their narrowing and digests; pass a name to inspect its body")
    // The output format decides which IO the body sees (SH-UI-01): under stream-json every refusal also ends the stream.
    .action((promptParts: string[], opts: ContinuityOptions, command: Command) => runWithOutput(io, process.cwd(), opts, (runIo, output) => runAction(runIo, output, promptParts, opts, command)));

  const runAction = async (io: AgentLoopCliIo, output: RunOutput, promptParts: string[], opts: ContinuityOptions, command: Command): Promise<void> => {
      const agentId = resolveAgentId(process.cwd(), selectedAgentOption(command));
      // HP-42: the invocation's own options first, before anything is listed, read, or recorded (--trust-workspace writes a
      // trust record); admit runs again below once a signed preset may have added delegation.
      shadow?.admit(opts, promptParts, agentId, process.cwd());
      if (showSkillCatalogSelection(opts, io) || showAgentDefinitionSelection(opts, io)) return;
      let validation: ReturnType<typeof resolveNativeValidationSelection>;
      try { validation = resolveNativeValidationSelection(opts); }
      catch (error) { io.error(error instanceof Error ? error.message : "Validation selection could not be read."); io.fail(); return; }
      if (opts.interactiveApprovals && (typeof process.send !== "function" || !process.connected)) {
        io.error("--interactive-approvals requires an AMC parent with a dedicated IPC channel. Use native chat or the ordinary approvals CLI."); io.fail(); return;
      }
      if (opts.interactiveApprovals && opts.approvalException !== undefined) {
        io.error("Interactive approvals require the signed approval engine; approval exceptions cannot be combined with this mode."); io.fail(); return;
      }
      // SH-SANDBOX-07: before anything the workspace signed is read (presets, extensions, skills, the tools policy).
      const trust = admitWorkspaceTrust(io, opts, process.cwd());
      if (trust === undefined) return;
      if (await (await import("./cli-session-list-commands.js")).openVaultForChats(process.cwd(), !opts.json && process.stdout.isTTY === true, true) === "cancelled") return io.exit?.(RUN_EXIT_CODES.cancelled);
      // Verify the signed preset before applying invocation flags.
      const explicitCompositionOptions = explicitPresetCompositionOptions(command);
      const explicitGate = opts.approveTools !== undefined;
      let preset: AgentPreset | undefined;
      if (opts.presetCompositionSha256 !== undefined && opts.preset === undefined) {
        io.error("A preset composition pin requires --preset."); io.fail(); return;
      }
      if (opts.preset !== undefined) {
        const resolved = resolvePreset(process.cwd(), opts.preset, trust.presetsDigest);
        if (!resolved.ok) {
          io.error(chalk.red(resolved.reason));
          io.fail();
          return;
        }
        preset = resolved.preset;
        if (opts.presetCompositionSha256 !== undefined && presetCompositionDigest(preset) !== opts.presetCompositionSha256) {
          io.error("The selected signed preset changed before this turn. Start a new chat after reviewing its current composition."); io.fail(); return;
        }
        (opts.json ? io.error : io.log)(chalk.dim(`composed from preset "${preset.id}": ${preset.description}`));
        if (preset.toolNames && ((opts.approvalMode !== undefined && opts.approvalMode !== preset.approvalMode) || opts.approvalException !== undefined ||
            (opts.approveTools !== undefined && opts.approveTools.trim().toUpperCase() !== preset.approveTools) ||
            (opts.approveRisk !== undefined && opts.approveRisk.trim().toLowerCase() !== "high"))) {
          io.error("This A4 preset requires its reviewed approval policy. Remove the approval options or review a new plan in A4.");
          io.fail(); return;
        }
        // Apply preset approval before constructing policy controls.
        // An explicit --approval-mode replaces the preset's approveTools gate (the mode composes its own); the two flags together are refused below.
        if (opts.approvalMode !== undefined && opts.approvalMode !== preset.approvalMode && opts.approveTools === undefined && preset.approveTools !== undefined) {
          io.error(chalk.dim(`--approval-mode ${opts.approvalMode} replaces the preset's approveTools ${preset.approveTools}`));
        } else opts = { ...opts, approveTools: opts.approveTools ?? preset.approveTools, ...presetChoices(opts, preset) };
      }
      try { opts = applyNativeDelegationPreset(opts, preset?.delegate); }
      catch {
        io.error("--no-delegate cannot be combined with explicit child scope, depth, provider, timeout or stop options. Remove the child options to disable delegation; signed approval and budget controls remain in force.");
        io.fail(); return;
      }
      shadow?.admit(opts, promptParts, agentId, process.cwd()); // HP-42: before any MCP, extension, hook or prompt read

      const selectedMcpPrompt = prepareMcpPromptForRun(io, opts, process.cwd());
      if (selectedMcpPrompt === null) return;
      const headlessPrompt = shadow !== undefined ? shadow.input : opts.workflowPlan === undefined && (selectedMcpPrompt === undefined || promptParts.length > 0)
        ? await readHeadlessPrompt(io, { promptParts, ...(opts.audioInput === undefined ? {} : { audioInput: opts.audioInput }) })
        : promptParts.join(" ").trim();
      if (headlessPrompt === null) return;
      let rawPrompt = headlessPrompt;
      if (opts.audioInput !== undefined && (promptParts.length > 0 || opts.image !== undefined)) {
        io.error("--audio-input is exclusive with positional text and --image; put every original part in its manifest order."); io.fail(); return;
      }
      let extensionTurn: NativeExtensionTurn;
      let extensions: NativeExtensionManager;
      try {
        const catalog = governedSkillCatalog(workspaceSkillRoots(process.cwd(), opts.credentialsHome));
        extensions = loadNativeExtensions({ workspace: process.cwd(), manifestPaths: opts.extension,
          expectedDigests: opts.extensionPin, reservedCommands: [...catalog.skills, ...catalog.problems, ...catalog.held].map(skill => skill.name) });
        extensionTurn = extensions.prepareTurn();
        rawPrompt = extensions.expandCommand(rawPrompt)?.prompt ?? rawPrompt;
      } catch (error) {
        io.error(error instanceof Error ? error.message : "Native extension admission refused."); io.fail(); return;
      }
      // Resolve `/name` before composition so its skill enters the signed system prompt.
      const skillTurn = await (await import("./skills/ready/change.js")).withItsChange(prepareSkillTurn({
        workspace: process.cwd(),
        prompt: rawPrompt, acceptedBy: "cli",
        ...(opts.credentialsHome === undefined ? {} : { amcHome: opts.credentialsHome })
      }), { workspace: process.cwd(), chat: opts.session ?? opts.forkFrom, folder: (opts.tools ?? preset?.tools) === "workspace", folderCopy: opts.copy ?? (await import("./cli/copyOption.js")).copyOfChat(process.cwd(), opts.session ?? opts.forkFrom ?? "") });
      if (!skillTurn.ok) {
        io.error(chalk.red(skillTurn.reason));
        io.fail();
        return;
      }
      const prompt = skillTurn.prompt; shadow?.assertInput(prompt, skillTurn.loaded); // HP-42: the recorded text, exactly
      // Keep screening the typed line when the operator supplied one.
      const promptDenied = selectedMcpPrompt !== undefined && rawPrompt === "" ? undefined
        : await denyPromptByCommandHooks({ workspace: process.cwd(), prompt: rawPrompt, ...(skillTurn.loaded === undefined ? {} : { skill: skillTurn.loaded.name }) });
      if (promptDenied !== undefined) { io.error(chalk.red(`prompt refused by hook: ${promptDenied}`)); io.fail(); return; }
      if (prompt.length === 0 && opts.audioInput === undefined && opts.workflowPlan === undefined && selectedMcpPrompt === undefined) {
        io.error(chalk.red("a prompt is required: amc agent-loop run \"...\""));
        io.fail();
        return;
      }
      // Prefer the explicit flag, then the signed preset, then the default.
      // A person reads this answer. A script without a terminal keeps the documented recording demonstration.
      if (opts.provider === undefined && preset?.providerId === undefined && opts.json !== true && process.stdout.isTTY === true) {
        io.error("Nobody said which AI answers, so nothing was sent. Name one with --provider and --model; amc models list shows them. --provider stub gives a made-up answer that only shows the recording."); io.fail(); return;
      }
      const providerId = opts.provider ?? preset?.providerId ?? STUB_PROVIDER_ID;
      const maxTokens = integerOption(io, "--max-tokens", opts.maxTokens, preset?.maxTokens ?? 1024);
      const askedSteps = integerOption(io, "--max-steps", opts.maxSteps, preset?.maxSteps ?? USUAL_STEPS);
      const failFirst = integerOption(io, "--fail-first", opts.failFirst, 0);
      const thinkMs = integerOption(io, "--think-ms", opts.thinkMs, 0);
      const cancelAfter = integerOption(io, "--cancel-after", opts.cancelAfter, 0);
      const steerAfter = integerOption(io, "--steer-after", opts.steerAfter, 0);
      // Through the same validating helper as every other numeric flag. An
      // earlier version used a bare `Number.parseInt`, so `--max-delegation-depth
      // deep` reached the capability as NaN — every depth comparison against NaN
      // is false, which silently turns the bound OFF rather than reporting the
      // typo. A limit that stops limiting when you misspell it is worse than no
      // limit, because the operator believes it is there.
      // Parsed before anything runs, and refused rather than narrowed to what it
      // could understand: a scope quietly reduced to its recognised half would
      // bind a delegate to something the operator never wrote.
      let delegateScope: readonly ActionClass[] | undefined;
      if (typeof opts.delegateScope === "string") {
        const parsed = parseDelegationScope(
          opts.delegateScope.split(",").map((token) => token.trim()).filter((token) => token.length > 0)
        );
        if (!parsed.ok) {
          io.error(chalk.red(`--delegate-scope: ${parsed.reason}`));
          io.fail();
          return;
        }
        delegateScope = parsed.classes;
      }
      const delegateTimeout = integerOption(io, "--delegate-timeout", opts.delegateTimeout, 0);
      const delegateStops = parseSubagentStopConditions(opts.delegateStop === false ? [] : opts.delegateStop);
      if (!delegateStops.ok) {
        io.error(chalk.red(`--delegate-stop: ${delegateStops.reason}`)); io.fail(); return;
      }
      const maxDelegationDepth = integerOption(
        io, "--max-delegation-depth", opts.maxDelegationDepth, DEFAULT_MAX_DELEGATION_DEPTH
      );
      if (maxTokens === null || askedSteps === null || failFirst === null || thinkMs === null || cancelAfter === null || steerAfter === null
        || maxDelegationDepth === null || delegateTimeout === null) return;
      const piRoute = await piAiRouteSelection(io, providerId, opts, opts.model ?? preset?.model);
      if (piRoute === null) return;
      const route = piRoute?.route ?? routeFor(io, providerId, opts, opts.model ?? preset?.model);
      if (route === null) return;
      let images: ReturnType<typeof loadNativeImageFiles>;
      let audioParts: readonly NativeAudioPart[] | undefined;
      try {
        if (opts.audioInput !== undefined) {
          if (prompt !== "" || route.adapter.encoderId !== "gemini-generate-content" || route.adapter.encoderVersion !== 2
              || route.adapter.capabilities?.features["audio-input"] !== "supported") {
            throw new Error("--audio-input requires the explicitly selected native Gemini audio v2 route and no expanded positional text. No media file was read or fallback selected.");
          }
          audioParts = loadNativeAudioManifest(opts.audioInput);
        }
        if ((opts.image?.length ?? 0) > 0 && route.adapter.capabilities?.features["image-input"] !== "supported") {
          throw new Error("This AI cannot look at pictures through AMC, so AMC read no picture and sent nothing. Choose another AI.");
        }
        images = loadNativeImageFiles(opts.image, providerId);
      } catch (error) { io.error(error instanceof Error ? error.message : "Native image input refused."); io.fail(); return; }
      let requestParams: Record<string, unknown>;
      try { requestParams = paramsFor(providerId, maxTokens, { ...opts, model: route.models?.[0], workspace: process.cwd(), agentId }); }
      catch (error) { io.error(error instanceof Error ? error.message : "Invalid provider parameters."); io.fail(); return; }
      // SH-EXT-02: scoped ids become explicit paths plus exact-bytes pins before the unchanged review below.
      try { opts = mergeScopedMcpSelection(opts, process.cwd()); }
      catch (error) { io.error(chalk.red(error instanceof Error ? mcpWordsOfRun(error.message) : "MCP scope resolution refused.")); io.fail(); return; }
      if (opts.mcpConfigSha256 !== undefined && opts.mcpConfig === undefined) {
        io.error("--mcp-config-sha256 requires --mcp-config."); io.fail(); return;
      }
      if (opts.mcpConfig !== undefined && opts.approvalException !== undefined) {
        io.error("MCP tools require the actual signed approval gate; approval exceptions are not accepted."); io.fail(); return;
      }
      const gate = approvalGateFor(io, opts, { workspace: process.cwd(), agentId });
      const approvalMode = gate === null ? undefined : gate?.mode ?? parsedApprovalMode(opts);
      if (gate === null) return;
      if (opts.interactiveApprovals && gate === undefined) {
        io.error("--interactive-approvals requires --approve-tools or a gating --approval-mode to raise actual signed requests."); io.fail(); return;
      }
      let mcpServers: readonly ReviewedNativeMcpServer[] = [];
      if (opts.mcpConfig !== undefined) {
        if (opts.tools !== "workspace" || gate === undefined) {
          io.error("--mcp-config requires explicit --tools workspace and --approve-tools; each MCP grant keeps its reviewed action class."); io.fail(); return;
        }
        try {
          const { reviewNativeMcpConfigurations } = await import("./setup/nativeMcpConfig.js");
          mcpServers = reviewNativeMcpConfigurations(opts.mcpConfig, opts.mcpConfigSha256, process.cwd(), gate.actionClass);
        } catch (error) {
          io.error(error instanceof NativeMcpConfigError ? error.message : "MCP preflight refused. Review the config digest, catalog pin, explicit grants, matching signed allowlist and approval class; no server was started.");
          io.fail(); return;
        }
      }
      const toolMode = opts.tools ?? preset?.tools ?? (providerId === STUB_PROVIDER_ID ? "echo" : "none");
      const wantsDelegation = opts.delegate === true;
      if (preset?.toolNames && toolMode === "workspace" &&
          (wantsDelegation || mcpServers.length || opts.toolMode === "code" || (trust.toolsDigest !== null && trust.toolsDigest !== preset.toolsDigest))) {
        io.error("This preset needs its reviewed native tool selection and matching signed policy. Review the current grants in A4.");
        io.fail(); return;
      }
      const continuity = resolveContinuityRun(io, opts, { workspace: process.cwd(), agentId, wantsDelegation, toolMode, namedByPreset: preset?.toolNames !== undefined || preset?.toolMode === "code", checks: validation?.checks });
      if (continuity === null) return;
      opts = { ...opts, session: continuity.session };
      const skillUse = admitLoadedSkill(process.cwd(), opts.session, skillTurn); if (skillUse !== undefined) { io.error(chalk.red(skillUse)); io.fail(); return; } // HP-29 M1
      if (opts.takeoverExpiredWriter !== undefined && opts.session === undefined) { io.error("--takeover-expired-writer requires --session <id>."); io.fail(); return; }
      if (opts.session !== undefined && mcpServers.length) {
        // Mounting can execute a process or contact a server. Check the signed
        // identity first; resumeSession repeats admission before taking ownership.
        const { assertSessionResumeAgent } = await import("./session/sessionResume.js");
        assertSessionResumeAgent({ workspace: process.cwd(), sessionId: opts.session, agentId });
      }
      // Smoke L-1: an unconfigured credential reference is refused after argument checks and before a session opens, with the guide's fix.
      const missingCredential = route.credentialRef === null ? null : await missingCredentialGuidance({ workspace: process.cwd(), agentId,
        provider: providerId, model: opts.model ?? preset?.model, baseUrl: opts.baseUrl, credential: opts.credential,
        credentialsHome: opts.credentialsHome, credentialsFile: opts.credentialsFile });
      if (missingCredential !== null) { io.error(missingCredential); io.fail(); return; }
      const fallback = await fallbackRoutesFor({ preset, providerId, model: opts.model ?? preset?.model, maxTokens, options: opts, missingCredential: (one) => missingCredentialGuidance({ workspace: process.cwd(), agentId,
        provider: one.providerId, model: one.model, baseUrl: one.baseUrl, credential: one.credential, credentialsHome: opts.credentialsHome, credentialsFile: opts.credentialsFile }) }).catch((error: unknown) => { io.error(chalk.red(error instanceof Error ? error.message : "Fallback routes refused.")); io.fail(); return null; });
      if (fallback === null) return;
      const runner = await importRunner(io);
      if (runner === null) return;

      const model = route.models?.[0] ?? STUB_PROVIDER_MODEL;
      const compaction = compactionOption(io, opts, preset?.compaction, { providerId: route.providerId, model });
      if (compaction === null) return; const maxSteps = opts.maxSteps === undefined && preset?.maxSteps === undefined && opts.session !== undefined ? recordedLoopSteps(process.cwd(), opts.session, compaction) ?? askedSteps : askedSteps;
      // Loaded and announced only where the in-process workspace grant carries them: a foreign runner cannot enforce one,
      // goal-round children get none, and a run without workspace tools has no delegate at all.
      const offersDefinitions = wantsDelegation && toolMode === "workspace" && opts.delegateProvider === undefined && opts.goalRounds === undefined;
      const definitions = offersDefinitions ? loadAgentDefinitionsForRun(opts, line => (opts.json ? io.error : io.log)(chalk.dim(line))) : undefined;
      const breadth = resolveBreadthRun(io, opts, { toolMode, wantsDelegation, agentId, ...(definitions === undefined ? {} : { definitions }), cancelAfterMs: cancelAfter, output, hasValidation: validation !== undefined });
      if (breadth === null) return;
      const maxActiveChildren = activeChildLimitOption(io, opts.maxActiveChildren, wantsDelegation && toolMode === "workspace"); if (maxActiveChildren === null) return;
      if (!wantsDelegation && opts.delegateStop !== undefined) {
        io.error(chalk.red("--delegate-stop and --no-delegate-stop require --delegate or delegate.enabled in the signed preset."));
        io.fail(); return;
      }
      if (opts.delegateStop !== undefined && toolMode !== "workspace") {
        io.error(chalk.red("Delegation stop conditions require --tools workspace; this run would otherwise offer no child delegation."));
        io.fail(); return;
      }
      if (!wantsDelegation && opts.delegateProvider !== undefined) {
        // A flag configuring a capability nobody asked for does nothing, and the
        // operator has no way to tell it did nothing.
        io.error(chalk.red("--delegate-provider needs --delegate; nothing is delegating without it"));
        io.fail();
        return;
      }
      const dispatchMode = (opts.toolMode ?? preset?.toolMode) === "code" ? "code" as const : "native" as const;
      const compositionSources = nativePresetCompositionSources(preset, explicitCompositionOptions, opts, { providerId, model, maxTokens, maxSteps, tools: toolMode, toolMode: dispatchMode,
        approveTools: approvalMode === undefined ? gate?.actionClass : undefined, approvalMode, delegateEnabled: wantsDelegation, delegateScope, maxDelegationDepth, delegateTimeout, delegateStops: delegateStops.conditions });
      const shellOptIn = { ...(opts.unsafeUnconfinedShell === true ? { unconfinedShell: "cli-flag" as const } : {}), ...commandLimitsOf(opts) };
      // Resume names its existing session; a fresh run supplies a new ID. Fork
      // selects its own ID inside composition, which binds the actual writer
      // to the prebuilt toolset before dispatch.
      const turnSessionId = opts.session ?? shadow?.sessionId ?? randomUUID();
      const aboutYou = (await import("./you/aboutYouChat.js")).terminalAboutYou({ workspace: process.cwd(), agentId, sessionId: turnSessionId, goesOn: opts.session !== undefined, amcHome: opts.credentialsHome, ais: [route, ...fallback.routes] });
      const { agentRulesContext, AGENT_RULES_UNREADABLE } = await import("./prompt/context/agentRulesContext.js"), rules = agentRulesContext(process.cwd(), agentId); if (aboutYou === null || rules === null) { const { summary, nextAction } = nativeFailureGuidance("AMC_ABOUT_YOU_REFUSED"); io.error(chalk.red(rules === null ? AGENT_RULES_UNREADABLE : `${summary} ${nextAction}`)); io.fail(); return; }
      const claimant = {
        pid: process.pid,
        hostId: hostname(),
        bootId: process.env.AMC_BOOT_ID ?? randomUUID(),
        startedAt: Math.round(Date.now() - process.uptime() * 1000)
      };
      let toolSeam: AgentToolSeam | null = null;
      let workspaceToolset: AgentToolset | null = null;
      let chosenMcp: RunServers | null = null;
      const progress = opts.json ? io.error : io.log;
      if (approvalMode === undefined) {
        io.error(gate === undefined
          ? chalk.yellow("Approval mode none (unset). This run adds no human approval gate. Signed policies still apply.")
          : !explicitGate && preset?.approveTools !== undefined
            ? chalk.dim(`Approval gate set by signed preset "${preset.id}": ${gate.actionClass} (risk ${gate.riskTier}).`)
            : chalk.dim(`Approval gate set by --approve-tools ${gate.actionClass} (risk ${gate.riskTier}).`));
      }
      let bindToolSession: ((session: ComposedToolSession) => void) | undefined;
      let grantDelegation: ((capability: SubagentCapability) => void) | null = null;
      let foreignRunner: SubagentRunner | null = null;
      let foreignRunnerDescription = "";
      // P1-79: under an identity-binding plan, a lease naming the OS user's users.yaml user, or PRINCIPAL_UNRESOLVED before any session row.
      const lease = runLease({ workspace: process.cwd(), agentId, model, tools: toolMode, ...leaseFileToken(process.cwd(), agentId, opts.leaseFile) }); // In-process children inherit it.
      if (toolMode === "workspace") {
        let boundSession: ComposedToolSession | null = null;
        const actualSession = (): ComposedToolSession => {
          if (boundSession === null) throw new Error("workspace tools have no native session writer");
          return boundSession;
        };
        const toolset = workspaceToolset = agentToolset({
          workspace: process.cwd(), extensionHooks: extensionTurn.hooks,
          agentId,
          additionalCapabilities: [...mcpServers.flatMap(entry => entry.review.capabilities), ...(wantsDelegation ? NATIVE_DELEGATION_CAPABILITIES : [])],
          get sessionId() { return actualSession().sessionId; },
          recorder: { recordProjectedEvidence: (row) => actualSession().recordProjectedEvidence(row), assertWritable: () => actualSession().assertWritable(), retainFileCheckpoint: (bytes, callId, cap) => actualSession().retainFileCheckpoint(bytes, callId, cap), readEvents: () => actualSession().readEvents(),
            retainOversizeInput: (what, bytes, cap, subject) => actualSession().retainOversizeInput(what, bytes, cap, subject) },
          ...lease,
          ...(dispatchMode === "code" ? { mode: dispatchMode } : {}),
          ...(continuity.planMode ? { planMode: true } : {}),
          ...(approvalMode === undefined ? {} : { approvalMode }),
          ...(preset?.toolNames ? { toolNames: preset.toolNames, expectedToolsDigest: preset.toolsDigest! }
            : continuity.onlyTools ? { toolNames: continuity.onlyTools.names, expectedToolsDigest: trust.toolsDigest ?? continuity.onlyTools.digest } : trust.toolsDigest === null ? {} : { expectedToolsDigest: trust.toolsDigest }),
          ...breadth.toolset, folderCopy: continuity.folderCopy,
          ...shellOptIn
        });
        // SH-EXT-05: a loaded skill's disallowed-tools narrows this run; an unregistered name is refused, never ignored.
        const restricted = applySkillToolRestriction(toolset.registry, skillTurn, agentId);
        if (restricted !== undefined) { toolset.close(); io.error(chalk.red(restricted)); io.fail(); return; }
        if (skillTurn.loaded !== undefined) toolset.recordSkillLoad?.(skillTurn.loaded as GovernedSkill, undefined, skillTurn.nameAlone); // HP-29 M5: a person's /name load
        bindToolSession = (session) => { boundSession = session; placeInCopy(session, continuity.folderCopy); chosenMcp?.record(meta => session.recordProjectedEvidence({ eventType: "audit", payload: "", meta })); };
        if (wantsDelegation) {
          // Said up front, not discovered mid-run. The capability and the signed
          // allowlist are granted by different parties, so an operator who
          // passed --delegate without permitting the tool would otherwise watch
          // the agent call it and be denied, once per turn.
          const permitted = selectSupportedNativeTools(loadVerifiedToolsConfigSnapshot(process.cwd()), [{ name: "delegate", actionClass: "READ_ONLY" }]).some(tool => tool.name === "delegate");
          if (!permitted) {
            io.error(chalk.yellow(
              "--delegate needs \"delegate\" in the signed tool allowlist; add it to .amc/tools.yaml and re-sign: amc tools sign"
            ));
            toolset.close();
            io.fail();
            return;
          }
        }
        if (!toolset.readiness.ready) {
          // Said once, up front, naming the command. Without this the operator
          // sees every tool denied and reads it as broken tools rather than as
          // unconfigured policy.
          io.error(chalk.yellow("the workspace toolset is not ready:"));
          for (const blocker of toolset.readiness.blockers) io.error(chalk.yellow(`  - ${blocker}`));
          toolset.close();
          io.fail();
          return;
        }
        // Refused means no `bash` this run; the opt-in warning is printed by the toolset itself.
        if (!toolset.readiness.shell.offered && continuity.folderCopy === undefined) io.error(chalk.yellow(toolset.readiness.shell.reason ?? "the native shell is refused"));
        progress(chalk.dim(
          `tool writes are scoped to: ${
            toolset.readiness.writeScope.length > 0 ? toolset.readiness.writeScope.join(", ") : "(nothing)"
          }`
        )); progress(chalk.dim(`action policy: ${toolset.readiness.actionPolicy}`));
        // Once per session (a resumed turn does not repeat it), in the words init uses; the measured reason is in readiness.
        const confinement = opts.session === undefined ? toolsetConfinementNotice(toolset.readiness) : null;
        if (confinement !== null) io.error(chalk.yellow(confinement));
        toolSeam = toolset.seam;
        // The kernel builds the delegation capability once it has the parent's
        // session and a child-session-bound LLM factory; this is where it lands.
        // Defining after construction is supported by design — `seam.schemas()`
        // re-reads the registry each step.
        if (wantsDelegation) {
          const foreign = foreignDelegateRunner(io, { ...(opts.delegateProvider === undefined ? {} : { delegateProvider: opts.delegateProvider }), approvalMode },
            { workspace: process.cwd(), agentId, timeoutMs: delegateTimeout });
          if (foreign === null) { toolset.close(); return; }
          foreignRunner = foreign.runner;
          foreignRunnerDescription = foreign.describedAs;
          // Reported FROM the value that gets passed, not beside it. Written as
          // two statements, a build could announce an out-of-process delegate
          // and hand the kernel nothing -- mutation testing found exactly that,
          // because the CLI tests can only reach the refusal paths (they have no
          // gateway to succeed against).
          progress(chalk.dim(
            foreignRunner === null
              ? "delegates run in-process, under this run's own driver"
              : `delegates run out-of-process: ${foreignRunnerDescription}`
          ));
          // The tools a child's toolset gets, from the same place; `workflow` and `delegate_continue` stay hidden and denied
          // unless the signed allowlist names them too, and only an in-process runner can keep a delegate open.
          grantDelegation = (capability) => toolset.grantSubagents({ ...capability, ...(definitions === undefined ? {} : { definitions }),
            continuable: foreignRunner === null });
          // Beside the write-scope line, and for the same reason: a bound the
          // operator cannot see is one they cannot check. It is also the only
          // place the parsed depth becomes observable, so a build that dropped
          // the operator's value and used the default would say so here.
          //
          progress(chalk.dim(
            `delegation is offered, chains bounded at depth ${maxDelegationDepth}; root-wide active children capped at ${maxActiveChildren}`
            + (foreignRunner === null ? "; native children inherit approval, cancellation, limits and narrowed scopes" : "")
          ));
          // Named either way. The unscoped case is the one an operator is most
          // likely not to have thought about, so it gets said out loud rather
          // than being the silent default.
          progress(chalk.dim(
            delegateScope === undefined
              ? "delegates have no additional action-class scope; native children use built-in workspace tools under the root's signed policy"
              : `delegates are scoped to: ${delegateScope.join(", ")}`
          ));
          progress(chalk.dim(delegateStops.conditions.length === 0
            ? `${opts.delegateStop === false ? "extra delegation stops were explicitly cleared" : "delegates have no extra stop conditions"}; existing budgets, depth and approvals still apply`
            : `delegation stop conditions: ${delegateStops.conditions.join(", ")}; max-turns counts the initial child executor turn plus continuations, not model steps; timeout-ms covers the whole child lifetime including idle and does not reset on follow-up`));
        }
        // The run finally block releases mounts before this recorder handle.
      } else if (toolMode === "echo") {
        toolSeam = echoToolSeam();
      }
      if (workspaceToolset === null && skillTurn.loaded !== undefined) bindToolSession = session => recordSkillStart(skillTurn.loaded as GovernedSkill, session, skillTurn.nameAlone);
      const timers: NodeJS.Timeout[] = [];
      let disarmSignals = (): void => undefined, disarmSteer = (): void => undefined, ownSession: string | null = null; const liveText = opts.stream ? liveTextPreviewPrinter() : null;
      const mcpSampling = mcpServers.length ? nativeMcpSamplingRun(opts.interactiveApprovals === true, message => io.error(escapeTerminalControls(message))) : undefined;
      const mcpStatus: NativeMcpResourceSource[] = [];
      const mcpAbort = new AbortController();
      const cancelMcp = () => mcpAbort.abort();
      if (mcpServers.length || selectedMcpPrompt !== undefined) { process.on("SIGINT", cancelMcp); process.on("SIGTERM", cancelMcp); }
      breadth.armCancel();

      try {
        if (shadow !== undefined) toolSeam = shadow.guardTools(toolMode, workspaceToolset, toolSeam, gate); // HP-42: before any dispatch
        if (mcpServers.length && workspaceToolset !== null) {
          const { mountRunServers } = await import("./mcp/mountRunServers.js");
          chosenMcp = await mountRunServers({ servers: mcpServers, toolset: workspaceToolset, agentId, chat: turnSessionId, options: opts, signal: mcpAbort.signal, sampling: mcpSampling, progress, error: io.error });
          if (chosenMcp === null) { io.fail(); return; }
          mcpStatus.push(...chosenMcp.mounted.map(({ mount }) => bindNativeMcpResourceStatus(mount, workspaceToolset!.registry, agentId)));
        }
        let outcome: Awaited<ReturnType<typeof runner.runComposedTurn>>, priorTurnEndings = 0, cleanupUnconfirmed = false;
        try { outcome = await runner.runComposedTurn({
          sessionId: turnSessionId,
          ...(opts.session === undefined ? {} : { resume: { claimant, ...(opts.takeoverExpiredWriter === undefined ? {} : { takeover: { reason: opts.takeoverExpiredWriter } }) } }),
          ...(opts.forkFrom !== undefined ? { forkFrom: { parentSessionId: opts.forkFrom, claimant, ...(opts.forkWords ? { words: opts.leaveSteps ? { stepsStay: true as const } : {} } : {}), ...(opts.forkFinished ? { forkTurn: "finished" as const } : {}) } } : continuity.handoff === null ? {} : { forkFrom: { parentSessionId: continuity.handoff.parentSessionId, claimant, inheritConversation: false as const, handoffNote: continuity.handoff.note } }), // HL-22
          ...(opts.keepOpen ? { keepOpen: true } : {}),
          ...(continuity.planMode ? { planMode: { withheldTools: workspaceToolset?.planModeWithheld ?? [] } } : {}),
          ...(continuity.runLimits === undefined ? {} : { runLimits: continuity.runLimits }),
          // HP-35: the inputs the harness record must name that only the CLI knows.
          harness: { ...(opts.credentialsHome === undefined ? {} : { amcHome: opts.credentialsHome }),
            extras: { toolMode: dispatchMode, tools: toolMode, ...(skillTurn.ok && skillTurn.disallowedTools.length > 0 ? { toolFilter: skillTurn.disallowedTools } : {}) } },
          workspace: process.cwd(),
          agentId,
          ...(compositionSources === undefined ? {} : { compositionSources }),
          ...(approvalMode === undefined ? {} : { approvalMode }),
          resourceStatus: () => projectNativeResourceStatus({ extensions, mcp: mcpStatus,
            skillRoots: workspaceSkillRoots(extensions.workspace, opts.credentialsHome) }),
          // The words of a helper are not the answer of this run: they stand in its own record. Rounds and workflows have no other words.
          ...(output.sink || liveText ? { onLiveText: event => { if (event.sessionId === ownSession || opts.goalRounds !== undefined || opts.workflowPlan !== undefined) { if (output.sink) output.sink.liveText(event); else liveText!(event); } } } : {}),
          // No pinned `systemPrompt`: the prompt is ASSEMBLED, which is what
          // gives the run its identity and pulls the workspace's own AGENTS.md /
          // CLAUDE.md in as runtime context. A hardcoded string here — what this
          // command sent before P3.3 — was an agent with no idea where it was.
          promptProfile: { harnessIdentity: USUAL_IDENTITY,
            ...(opts.missionContext === true ? { missionContext: true } : {}),
            ...((opts.persona ?? preset?.persona) === undefined
              ? {}
              : { persona: (opts.persona ?? preset?.persona) as string }),
            // EXTRA, not `contextPlugins`. That option REPLACES the defaults,
            // and the default is the AGENTS.md / CLAUDE.md loader -- so passing
            // skills through it would drop the workspace's own instructions
            // every time a skill loaded, silently.
            //
            // Contributed as plugins so `ContextPluginHost` stamps them
            // `literal` exactly as it does for AGENTS.md: one place decides that
            // workspace text is data, not two that could drift.
            ...((plugins: ContextPlugin[]) => plugins.length === 0 ? {} : { extraContextPlugins: plugins })(
              [...skillTurn.contextPlugins, ...extensionTurn.contextPlugins, ...(await import("./setup/nativeInteractiveMcp.js")).mcpScanPlugins(chosenMcp?.mounted.map(({ mount }) => mount) ?? [], mcpNeedsFrom() !== null), ...copyContext(continuity.folderCopy), ...aboutYou, ...rules])
          },
          ...(gate === undefined
            ? {}
            : {
                approvalGate: { ...reviewedNativeMcpApprovalOptions(mcpServers),
                  actionClass: gate.actionClass,
                  riskTier: gate.riskTier,
                  ...(gate.gatesClasses === undefined ? {} : { gatesClasses: gate.gatesClasses }),
                  ...(gate.exemptToolNames === undefined ? {} : { exemptToolNames: gate.exemptToolNames }), ...(gate.mode === undefined ? {} : { mode: gate.mode }), ...(gate.refuses === undefined ? {} : { refuses: gate.refuses }),
                  forcedQuestions: opts.interactiveApprovals === true || process.stdin.isTTY === true, // HP-28 review M4: someone can answer
                  answerers: gate.answerers, ...(opts.interactiveApprovals === true ? { signedRule: (call: Parameters<typeof signedRuleFor>[1]) => signedRuleFor(process.cwd(), call) } : {}),
                  onRaised: nativeApprovalRaised(opts, io, agentId)
                }
              }),
          prompt, ...(selectedMcpPrompt === undefined ? {} : { prepareMcpPrompt: session => selectedMcpPrompt(session, mcpAbort.signal, prompt, skillTurn.loaded?.name) }),
          images,
          ...(audioParts === undefined ? {} : { audioParts }),
          route: { providerId, model, params: requestParams },
          routes: [route, ...fallback.routes], ...fallback.turn,
          ...(piRoute === undefined ? {} : { encoders: piRoute.encoders }),
          ...(workspaceToolset === null ? {} : { parentShell: workspaceToolset.readiness.shell }), ...commandLimitsOf(opts), ...lease,
          ...(providerId === STUB_PROVIDER_ID
            ? { transport: stubProviderTransport({ failFirst, thinkMs, retryAfterSeconds: 1, reader: opts.interactiveSteer === true ? "terminal" : undefined }) }
            : {}),
          ...(toolSeam === null && !extensionTurn.hooks ? {} : { tools: { ...(toolSeam ?? EMPTY_TOOL_SEAM), ...(toolSeam?.extensionHooks ? {} : { extensionHooks: extensionTurn.hooks }) } }),
          ...(bindToolSession === undefined ? {} : { bindToolSession }), ...(mcpSampling === undefined ? {} : { mcpSampling }),
          ...(grantDelegation === null
            ? {}
            : {
                delegation: delegationTurnOptions({
                  grant: grantDelegation,
                  maxDepth: maxDelegationDepth,
                  ...(opts.maxActiveChildren === undefined ? {} : { maxActiveChildren }),
                  scope: delegateScope,
                  ...(opts.delegateStop === undefined ? {} : { stopConditions: delegateStops.conditions }),
                  runner: foreignRunner
                })
              }),
          config: { maxStepsPerTurn: maxSteps, ...(compaction === undefined ? {} : { compaction }) },
          ...(validation === undefined ? {} : { validation }), ...(opts.verifyOnStop === false || continuity.folderCopy !== undefined ? { verifyOnStop: false as const } : {}),
          ...breadth.turn, ...shadow?.turn(continuity.runLimits),
          credentials: {
            // Watching is for a long-lived process picking up a rotation; a
            // single-turn command would only be opening and closing a watcher.
            watch: false,
            ...(opts.credentialsHome === undefined ? {} : { homeDir: opts.credentialsHome }),
            ...(opts.credentialsFile === undefined ? {} : { path: opts.credentialsFile })
          },
          notify: output.sink ? (notification: LoopNotification) => output.sink!.notification(notification) : opts.json && !opts.stream
            ? undefined
            : (notification: LoopNotification) => {
                const line = renderNotification(notification);
                if (line !== null) (opts.json ? io.error : io.log)(line);
                // Smoke H-2: say which earlier requests block this agent and how to recover, from verified usage.
                const usageNotice = notification.kind === "error" && liveNativeFailureGuidance(notification.error).code === "AMC_NATIVE_BUDGET_REFUSED"
                  ? liveBudgetRefusalCause(notification.error) ?? nativeUnknownUsageNotice(process.cwd(), agentId) : null;
                if (usageNotice !== null) io.error(`  ${usageNotice}`);
              },
          onReady: (handle) => {
            output.sink?.ready(handle, { agentId, provider: providerId, model, tools: toolMode, approvals: gate?.actionClass ?? null });
            // A resumed session may contain an earlier failed turn. This CLI
            // invocation reports only its newly recorded ending as its exit
            // outcome; the driver's idle state means it can accept more work.
            priorTurnEndings = readAgentRunSummary(process.cwd(), handle.sessionId, "idle").endings.length;
            ownSession = handle.sessionId; disarmSignals = armTurnSignals(handle, io);
            disarmSteer = continuity.listen(handle);
            if (cancelAfter > 0) {
              timers.push(setTimeout(() => handle.cancel({ kind: "user" }), cancelAfter));
            }
          },
          ...(continuity.chatOwner === undefined ? {} : { steeringOwner: continuity.chatOwner }),
          ...(opts.steer === undefined ? {} : { onSteer: { afterMs: steerAfter, text: opts.steer } })
        }); } catch (error) {
          const beforeQuestion = ownSession === null && opts.workflowPlan === undefined && opts.goalRounds === undefined && mcpServers.length === 0;
          if (reportMcpPromptRefused(io, error) || reportContinueRefusal(io, error, continuity.continued ? opts.session : undefined)
            || reportEvidenceIntegrityRefusal(io, error, opts.json) || reportRecordsBusy(io, error, beforeQuestion, output.format === "json" && !opts.stream)) return;
          const answered = answerDespiteCleanup<typeof outcome>(io, error); if (answered === null) throw error; outcome = answered; cleanupUnconfirmed = true;
        }
        breadth.reportRun(outcome, priorTurnEndings, validation !== undefined, cleanupUnconfirmed);
      } finally {
        for (const timer of timers) clearTimeout(timer);
        disarmSignals();
        disarmSteer();
        const closed = await Promise.allSettled((chosenMcp?.mounted ?? []).map(({ mount }) => mount.close()));
        try { if (closed.some(result => result.status === "rejected")) { io.error("MCP cleanup failed; this mount must not be reused."); io.fail(); } }
        finally {
          process.removeListener("SIGINT", cancelMcp);
          process.removeListener("SIGTERM", cancelMcp);
          breadth.dispose();
          workspaceToolset?.close();
        }
      }
  };

  withTrustFlags(group
    .command("verify")
    .description("Re-derive every model request in a session from the log and check the chains")
    .argument("<sessionId>", "session id, as reported by `agent-loop run`")
    .option("--json", "Output as JSON"), { expectMonitor: true, ledgerOnly: true, quarantine: true, erasure: true, sealCheck: true, headAnchor: true })
    .action((sessionId: string, opts: TrustFlags) => runAgentLoopVerification(sessionId, opts, io));
}
