import { USUAL_STEPS } from "../agent/answerSteps.js";
import type { Command } from "commander";
import { beginSignatureChecks } from "../ledger/signaturesAhead.js";
import { COMMAND_MINUTES, COMMAND_OUTPUT_KB, commandLimitsOf } from "../agent/commandLimits.js";
import { commitsFor } from "../sandbox/commitName.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { startAcpStdio } from "./acpStdioMain.js";
import { serveAcpStartupRefusal } from "./acpStartupRefusal.js";
import { openKeyForEditor } from "./editorKey.js";
import { NATIVE_DETACHED_TASK_ENV, NATIVE_PRIVATE_CHAT_ENV, NATIVE_TRIAL_REVIEW_ENV, NATIVE_SDK_LAUNCH_ENV, NATIVE_TASK_INITIATOR_ENV, NATIVE_TASK_COPY_ENV, NATIVE_TASK_SYSTEM_PROMPT_ENV, NATIVE_TASK_WAY_ENV, NATIVE_TASK_WAYS } from "./acpRuntimeContracts.js";
import { isCopyName } from "../toolhub/copyPlaces.js";
import { takeNativeTaskLease } from "./nativeTaskLease.js";
import { takeNativeTaskSteeringId } from "./acpSteering.js";
import { registerAcpHostCommands } from "./client/acpHostsCli.js";
import { compactionFromFlags } from "../agent/compaction/promptPressure.js";
import { AGENT_RULES_UNREADABLE, agentRulesNote, withAgentRules } from "../prompt/context/agentRulesContext.js";
import { USUAL_INSTRUCTION } from "../prompt/promptTemplates.js";
import type { RunOptions } from "../cli-agent-options.js";

/**
 * `amc acp` (plan P7.1a).
 *
 * Speaks the Agent Client Protocol on stdio, which is how an editor launches an
 * agent: the client spawns this process and talks JSON-RPC down the pipe.
 *
 * NOTHING IS PRINTED ON SUCCESS. Not a banner, not a version line. Stdout is the
 * protocol stream and the first bytes a client reads must be a frame -- this is
 * the opposite of every other command in this CLI, and the reason `--json` is
 * absent rather than being a no-op.
 *
 * THE PROCESS STAYS UP UNTIL THE CLIENT CLOSES ITS SIDE. There is no idle
 * timeout: an editor may hold a session open for hours with nothing to say.
 */
export function registerAcpCommands(program: Command): void {
  const acp = program
    .command("acp")
    .description("Serve the Agent Client Protocol on stdio (for editors; prints nothing but frames)")
    .option("--provider <id>", "Provider route to serve", "stub")
    .option("--model <model>", "Model, required for a real provider")
    .option("--base-url <url>", "Override the provider base URL")
    .option("--credential <ref>", "Credential reference to resolve per request")
    .option("--credentials-home <dir>", "Credential home fixed for this ACP process")
    .option("--credentials-file <path>", "Explicit credential file fixed for this ACP process")
    .option("--credentials-mode <mode>", "layered or operator-only (exclude project/user dotenv)", "layered")
    .option("--tools <mode>", "none, workspace, or web for a signed Studio chat", "none")
    .option("--unsafe-unconfined-shell", "macOS without Seatbelt only: offer the native shell UNCONFINED, with your full user rights; ignored where Seatbelt or Bubblewrap confines it, refused on Windows")
    .option("--trust-workspace", "trust this workspace's signed configuration (key set, tools policy and presets) on this machine, recording the consent in the AMC home; otherwise a workspace this machine never trusted is refused (AMC_TRUST_WORKSPACE=1 for headless hosts)")
    .option("--keep-chats", "Put a chat aside when the editor closes it, and list these chats so that the editor can go on with one")
    .option("--editor <name>", "The editor that starts this: zed or jetbrains. It may send a yes when a person allowed that with amc editor")
    .option("--ask-user", "Send ask_user to the client as _amc/ask_user and sign its answer host-side; requires workspace tools")
    .option("--web-search-searxng <origin>", "Opt-in web_search provider: a SearXNG JSON origin, also granted under web_search in the signed tools policy")
    .option("--expected-tools-digest <sha256>", "Refuse any workspace tool call after its signed policy digest changes")
    .option("--workspace-tool <name>", "Limit a pinned workspace to these tools. Repeat once per name.", (name: string, prior: string[] = []) => [...prior, name])
    .option("--validation-config <path>", "Operator JSON containing named public checks")
    .option("--validation-config-sha256 <digest>", "Pin exact reviewed validation configuration bytes")
    .option("--validation-repair <json>", "Explicit bounded repair policy for selected public checks, including allowed edit paths")
    .option("--validate <id>", "Run this public check after each completed turn; repeat to select more", (id: string, previous: string[] = []) => [...previous, id])
    .option("--approval-mode <mode>", "Choose plan, default, accept-edits, untrusted or refuse for workspace tools")
    .option("--approve-tools <actionClass>", "Require the existing signed approval gate for tool calls")
    .option("--approve-risk <tier>", "Signed approval risk tier; requires --approve-tools")
    .option("--reviewer-session-token-file <path>", "Offer allow_once on session/request_permission, recorded under this private tracked-login token file's own roles; requires a signed approval gate")
    .option("--reviewer-reason <text>", "Decision reason for allow_once when the client's response carries none; requires --reviewer-session-token-file")
    .option("--mcp-config <path>", "Reviewed native MCP config; repeat for more servers; requires workspace tools and signed approvals", (path: string, previous: string[] = []) => [...previous, path])
    .option("--mcp-config-sha256 <digest>", "Pin exact reviewed MCP configuration bytes; one per --mcp-config in the same order", (digest: string, previous: string[] = []) => [...previous, digest])
    .option("--mcp <id>", "Mount a scoped MCP server by id (project:<id> or user:<id> when both exist); repeatable", (id: string, previous: string[] = []) => [...previous, id])
    .option("--max-tokens <n>", "Positive output-token bound per model request", "512")
    .option("--thinking <mode>", "enabled or disabled: DeepSeek, Anthropic (adaptive, or manual with --thinking-budget), Gemini and Ollama")
    .option("--reasoning-effort <effort>", "Sent verbatim: DeepSeek low|high|max, Anthropic low|medium|high|xhigh|max (output_config.effort), Gemini MINIMAL|LOW|MEDIUM|HIGH|XHIGH, Ollama low|medium|high|max")
    .option("--thinking-budget <tokens>", "Anthropic manual budget_tokens (Claude 4.5/4.6; >= 1024, below --max-tokens) or Gemini thinkingBudget")
    .option(...COMMAND_MINUTES)
    .option(...COMMAND_OUTPUT_KB)
    .option("--cache-retention <mode>", "short or long prompt-cache retention on anthropic, openai and openai-responses routes")
    .option("--max-retries <n>", "Model-request retries after the first attempt (default 5; 0 gives up on the first failure)")
    .option("--retry-max-delay <ms>", "Local backoff ceiling in milliseconds (500 to 2147483647, default 10000)")
    .option("--retry-max-provider-delay <ms>", "Ceiling on a provider-requested wait; defaults to --retry-max-delay (10000) because a client's prompt deadline is invisible here; never below it")
    .option("--max-steps <n>", `Positive model-step bound per turn (default ${USUAL_STEPS}, stub 2)`)
    .option("--stop <condition>", "Limit over the whole session, repeatable: max-cost-usd:D, max-tokens:N, max-turns:N, repeated-calls:N, denials:N, malformed-responses:N or timeout-ms:N. With uncounted:about a stopped or failed request counts by an estimate. AMC stops after the step that passes it, and signs the stop", (condition: string, previous: string[] = []) => [...previous, condition])
    .option("--input-bytes <n>", "Longest line the client may send (262144 to 12582912, default 262144); a picture grows by a third on its way as text")
    .option("--context-window <tokens>", "Override the reviewed model context window for automatic compaction")
    .option("--compact-threshold <fraction>", "Use ratio trigger instead of the catalog token reserve (0.5-0.95)")
    .option("--keep-recent-steps <n>", "Newest steps that automatic compaction leaves word for word (1-1024, default 2)")
    .option("--no-auto-summary", "Prune old tool output only; never run a model-written summary step")
    .option("--no-auto-compact", "Turn automatic compaction off (on by default for a reviewed model context window)")
    .option("--agent-id <id>", "Agent identity recorded in the ledger (default: the agent that --agent names, or \"default\")")
    .option("--system-prompt <text>", "System prompt for each session, in place of AMC's own rules for an ordinary chat")
    .action((given: Pick<RunOptions, "thinking" | "reasoningEffort" | "thinkingBudget" | "commandMinutes" | "commandOutputKb" | "cacheRetention" | "maxRetries" | "retryMaxDelay" | "retryMaxProviderDelay" | "maxSteps" | "contextWindow" | "compactThreshold" | "keepRecentSteps" | "autoSummary" | "autoCompact"> & {
      provider: string;
      model?: string;
      baseUrl?: string;
      credential?: string;
      credentialsHome?: string;
      credentialsFile?: string;
      credentialsMode: string;
      tools: string;
      unsafeUnconfinedShell?: boolean;
      editor?: string;
      askUser?: boolean;
      keepChats?: boolean;
      webSearchSearxng?: string;
      expectedToolsDigest?: string;
      workspaceTool?: string[];
      validationConfig?: string;
      validationConfigSha256?: string;
      validationRepair?: string;
      validate?: string[];
      approvalMode?: string;
      approveTools?: string;
      approveRisk?: string;
      reviewerSessionTokenFile?: string;
      reviewerReason?: string;
      trustWorkspace?: boolean;
      mcpConfig?: string[];
      mcpConfigSha256?: string[];
      mcp?: string[];
      maxTokens: string;
      inputBytes?: string;
      stop?: string[];
      agentId?: string;
      systemPrompt?: string;
    }, command: Command) => {
      // Whoever writes the switch of every other command into an editor gets that agent too, with its rules and its tools.
      const opts = { ...given, agentId: given.agentId ?? command.optsWithGlobals<{ agent?: string }>().agent ?? "default" };
      let handle;
      const initiator = process.env[NATIVE_TASK_INITIATOR_ENV];
      delete process.env[NATIVE_TASK_INITIATOR_ENV];
      if (initiator !== undefined) commitsFor(browserPerson(initiator));
      // P2-37: the agent's verified prompt pack and A4 context plugin, as Studio composed them; unset before anything runs.
      const composedPrompt = process.env[NATIVE_TASK_SYSTEM_PROMPT_ENV];
      delete process.env[NATIVE_TASK_SYSTEM_PROMPT_ENV];
      const trialReview = process.env[NATIVE_TRIAL_REVIEW_ENV];
      delete process.env[NATIVE_TRIAL_REVIEW_ENV];
      const detachedTask = process.env[NATIVE_DETACHED_TASK_ENV];
      delete process.env[NATIVE_DETACHED_TASK_ENV];
      const way = process.env[NATIVE_TASK_WAY_ENV];
      delete process.env[NATIVE_TASK_WAY_ENV];
      const folderCopy = process.env[NATIVE_TASK_COPY_ENV];
      delete process.env[NATIVE_TASK_COPY_ENV];
      const privateChat = process.env[NATIVE_PRIVATE_CHAT_ENV] === "1";
      delete process.env[NATIVE_PRIVATE_CHAT_ENV];
      const sdk = process.env[NATIVE_SDK_LAUNCH_ENV];
      delete process.env[NATIVE_SDK_LAUNCH_ENV];
      try {
        // P1-67: Studio hands a native task's lease to this process alone, over a pipe (never the environment); the
        // toolset also scrubs it from tool output.
        const leaseToken = takeNativeTaskLease();
        const taskId = takeNativeTaskSteeringId();
        // A chat of the page brings the agent's rules along, or knows why not (src/studio/nativeTaskContext.ts). An editor or a program does not.
        const usual = opts.systemPrompt ?? USUAL_INSTRUCTION, instructions = composedPrompt || (taskId === undefined ? withAgentRules(process.cwd(), opts.agentId, usual) : usual);
        if (instructions === null) throw new Error(AGENT_RULES_UNREADABLE);
        if (taskId === undefined) agentRulesNote(process.cwd(), opts.agentId).forEach((note) => process.stderr.write(`amc acp: ${note}\n`));
        const compaction = compactionFromFlags(opts);
        const known = NATIVE_TASK_WAYS.find((one) => one === way);
        if (known !== way) throw new Error("AMC does not know this way of working, so it did not start the chat.");
        if (folderCopy !== undefined && !isCopyName(folderCopy)) throw new Error("AMC does not know this copy of the folder, so it did not start the chat.");
        const editor = openKeyForEditor(process.cwd(), opts.editor);
        handle = startAcpStdio({
          ...(known === undefined ? {} : { way: known }), ...(folderCopy === undefined ? {} : { folderCopy }),
          ...(taskId === undefined ? {} : { steeringTaskId: taskId }),
          ...(sdk === "sdk" || sdk === "denied" ? { sdkSteering: sdk } : {}),
          ...(leaseToken ? { leaseToken } : {}),
          ...(initiator ? { initiator } : {}),
          ...(compaction === undefined ? {} : { compaction }), ...(opts.autoCompact !== false || opts.contextWindow === undefined ? {} : { contextWindow: opts.contextWindow }),
          workspace: process.cwd(),
          agentId: opts.agentId,
          providerId: opts.provider,
          ...(trialReview === undefined ? {} : { trialReview }),
          ...(detachedTask === undefined ? {} : { detachedTask }), ...(privateChat ? { privateChat } : {}),
          systemPrompt: instructions,
          tools: opts.tools as "none" | "workspace" | "web",
          ...(opts.unsafeUnconfinedShell === true ? { unconfinedShell: true } : {}), ...commandLimitsOf(opts),
          ...(opts.trustWorkspace === true ? { trustWorkspace: true } : {}),
          ...(editor === null ? {} : { editor }),
          ...(opts.askUser === true ? { askUser: true } : {}),
          ...(opts.keepChats === true ? { keepChats: true } : {}),
          ...(opts.webSearchSearxng === undefined ? {} : { webSearchSearxng: opts.webSearchSearxng }),
          ...(opts.expectedToolsDigest === undefined ? {} : { expectedToolsDigest: opts.expectedToolsDigest }),
          ...(opts.workspaceTool === undefined ? {} : { toolNames: opts.workspaceTool }),
          ...(opts.validationConfig === undefined ? {} : { validationConfig: opts.validationConfig }),
          ...(opts.validationConfigSha256 === undefined ? {} : { validationConfigSha256: opts.validationConfigSha256 }),
          ...(opts.validationRepair === undefined ? {} : { validationRepair: opts.validationRepair }),
          ...(opts.validate === undefined ? {} : { validate: opts.validate }),
          maxTokens: Number(opts.maxTokens),
          ...(opts.thinking === undefined ? {} : { thinking: opts.thinking }),
          ...(opts.reasoningEffort === undefined ? {} : { reasoningEffort: opts.reasoningEffort }),
          ...(opts.thinkingBudget === undefined ? {} : { thinkingBudget: opts.thinkingBudget }),
          ...(opts.cacheRetention === undefined ? {} : { cacheRetention: opts.cacheRetention }),
          ...(opts.maxRetries === undefined ? {} : { maxRetries: opts.maxRetries }),
          ...(opts.retryMaxDelay === undefined ? {} : { retryMaxDelay: opts.retryMaxDelay }),
          ...(opts.retryMaxProviderDelay === undefined ? {} : { retryMaxProviderDelay: opts.retryMaxProviderDelay }),
          ...(opts.maxSteps === undefined ? {} : { maxSteps: Number(opts.maxSteps) }),
          ...(opts.inputBytes === undefined ? {} : { inputBytes: Number(opts.inputBytes) }),
          ...(opts.stop === undefined ? {} : { stop: opts.stop }),
          ...(opts.credentialsHome === undefined ? {} : { credentialsHome: opts.credentialsHome }),
          ...(opts.credentialsFile === undefined ? {} : { credentialsFile: opts.credentialsFile }),
          credentialsMode: opts.credentialsMode as "layered" | "operator-only",
          ...(opts.approvalMode === undefined ? {} : { approvalMode: opts.approvalMode }),
          ...(opts.approveTools === undefined ? {} : { approveTools: opts.approveTools }),
          ...(opts.approveRisk === undefined ? {} : { approveRisk: opts.approveRisk }),
          ...(opts.reviewerSessionTokenFile === undefined ? {} : { reviewerSessionTokenFile: opts.reviewerSessionTokenFile }),
          ...(opts.reviewerReason === undefined ? {} : { reviewerReason: opts.reviewerReason }),
          ...(opts.mcpConfig === undefined ? {} : { mcpConfig: opts.mcpConfig }),
          ...(opts.mcpConfigSha256 === undefined ? {} : { mcpConfigSha256: opts.mcpConfigSha256 }),
          ...(opts.mcp === undefined ? {} : { mcp: opts.mcp }),
          ...(opts.model === undefined ? {} : { model: opts.model }),
          ...(opts.baseUrl === undefined ? {} : { baseUrl: opts.baseUrl }),
          ...(opts.credential === undefined ? {} : { credential: opts.credential })
        });
      } catch (error) {
        // To stderr and a non-zero exit. Never an unsolicited frame: the client would
        // read it as a protocol message. Only a correlated reply carries the refusal.
        process.stderr.write(`amc acp: ${error instanceof Error ? error.message : String(error)}\n`);
        // A spawning client (the SDKs) still gets the coded refusal as the reply to its first request.
        void serveAcpStartupRefusal(error, { stdin: process.stdin, stdout: process.stdout }).finally(() => process.exit(2));
        return;
      }
      void beginSignatureChecks(process.cwd());
      for (const signal of ["SIGINT", "SIGTERM"] as const) {
        process.on(signal, () => {
          void handle.close().then(() => process.exit(0), () => {
            process.stderr.write("amc acp: shutdown could not seal every owned session\n");
            process.exit(1);
          });
        });
      }
    });
  // HP-26: AMC as an ACP client (sign-hosts, delegate) and the cross-vendor review command.
  registerAcpHostCommands(program, acp);
}
