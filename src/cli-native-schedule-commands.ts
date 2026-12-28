import { manageObjective, readObjective } from "./autonomy/objectiveStore.js";
import { listVerifiedUsers } from "./auth/authApi.js";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import type { Command } from "commander";
import { assertScheduleOwner, closeInterruptedClaim, manageScheduleAsync as manageSchedule, scheduleStatus, parseScheduleDefinition, readSchedules } from "./autonomy/scheduleStore.js";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { assertNativeScheduleAdmission, startNativeScheduleService } from "./autonomy/scheduleService.js";
import { approvalGateFor, integerOption, paramsFor, routeFor, type AgentLoopCliIo, type RunOptions } from "./cli-agent-options.js";
import { STUB_PROVIDER_ID, STUB_PROVIDER_MODEL, stubProviderTransport } from "./agent/stubProvider.js";
import { nativeApprovalInstructions } from "./setup/nativeApprovalInstructions.js";
import { loadVerifiedToolsConfigSnapshot } from "./toolhub/toolhubValidators.js";
import { runLease } from "./leases/runLease.js";
import { requireWorkspaceTrust, suppliedTrustConsent } from "./security/workspaceTrust.js";

const defaultIo: AgentLoopCliIo = {
  log: line => console.log(line), error: line => console.error(line), fail: () => { process.exitCode = 1; }
};
interface ScheduleCliDependencies {
  workspace?: () => string;
  now?: () => number;
  loadRuntime?: () => Promise<Pick<typeof import("./kernel/agentLoopRunner.js"), "runComposedTurn">>;
}
interface ExecuteOptions extends RunOptions {
  agent: string;
  provider: string;
  expectDigest: string;
  expectToolsDigest: string;
  pollMs?: string;
}

function definition(path: string) {
  if (!statSync(path).isFile() || statSync(path).size > 131_072) throw new Error("A schedule definition must be a JSON file no larger than 131072 bytes.");
  const bytes = readFileSync(path);
  if (bytes.length > 131_072) throw new Error("Schedule definition grew past its byte limit.");
  return { inputSha256: createHash("sha256").update(bytes).digest("hex"), schedule: JSON.parse(bytes.toString("utf8")) as unknown };
}

/** Register only. No timer, config write, signature, runtime import or job on import/registration. */
export function registerNativeScheduleCommands(program: Command, io: AgentLoopCliIo = defaultIo, dependencies: ScheduleCliDependencies = {}): void {
  const workspace = dependencies.workspace ?? (() => process.cwd());
  const now = dependencies.now ?? Date.now;
  const loadRuntime = dependencies.loadRuntime ?? (() => import("./kernel/agentLoopRunner.js"));
  const report = (value: unknown) => io.log(JSON.stringify(value, null, 2));
  const failed = (error: unknown) => {
    io.error(error instanceof Error ? error.message : "Native schedule operation failed; no successful closure is claimed.");
    io.fail();
  };
  const group = program.command("native-schedule")
    .description("Manage signed schedules. Enable each explicitly and run due goals or watch in the foreground.");
  group.command("trigger-key <id>").description("Create one private, short-lived event permission for a signed Studio workflow")
    .requiredOption("--expect-digest <digest>", "reviewed signed schedule digest from list")
    .requiredOption("--out <file>", "new private file outside the workspace for the event sender")
    .action(async (id: string, options: { expectDigest: string; out: string }) => {
      try {
        const root = realpathSync(workspace()), file = resolve(options.out);
        const toParent = relative(root, realpathSync(dirname(file)));
        if (!isAbsolute(toParent) && toParent !== ".." && !toParent.startsWith(".." + sep))
          throw new Error("Save the permission outside this workspace where only the event sender can read it.");
        const { issueWorkflowPermit } = await import("./autonomy/workflowPermit.js");
        const { token, ...receipt } = issueWorkflowPermit(root, id, options.expectDigest);
        writeFileSync(file, token + "\n", { flag: "wx", mode: 0o600 });
        report(receipt);
      } catch (error) { failed(error); }
    });
  group.command("list").description("Read signed configuration, its digest and operational due/in-flight status without running jobs")
    .action(() => {
      try {
        const status = scheduleStatus(workspace(), now());
        const tools = loadVerifiedToolsConfigSnapshot(workspace());
        let eligibleOwners: Array<{ userId: string; username: string }> = [];
        try {
          assertScheduleOwner(workspace());
          eligibleOwners = listVerifiedUsers(workspace()).users
            .filter(row => row.status === "ACTIVE" && row.roles.includes("OWNER") && !row.roles.includes("AGENT"))
            .map(({ userId, username }) => ({ userId, username }));
        } catch { /* Unsigned, missing and agent-mode inventories cannot supply an unattended owner. */ }
        report({ ...status, eligibleOwners, objectives: status.schedules.filter(schedule => schedule.objective !== undefined)
          .map(schedule => ({ scheduleId: schedule.id, record: readObjective(workspace(), schedule.id) })), toolsPolicy: { digestSha256: tools.digestSha256,
          signatureValid: tools.signatureValid, schemaValid: tools.config !== null, reason: tools.reason } });
      } catch (error) { failed(error); }
    });
  group.command("inspect-file <file>").description("Preview an operator JSON definition and hash its exact bytes; does not sign or activate it")
    .action((file: string) => { try { report(definition(file)); } catch (error) { failed(error); } });
  group.command("put <file>").description("Add or replace one reviewed definition using the existing workspace signer; does not start a runner")
    .requiredOption("--expect-input-sha256 <digest>", "exact JSON bytes reviewed through inspect-file")
    .requiredOption("--expect-digest <digest>", "current signed config digest from list, or absent for a new configuration")
    .option("--objective-action <action>", "explicit human create, edit, pause or resume of this definition's durable objective; does not replace schedule policy")
    .option("--expect-objective-revision <revision>", "exact signed objective revision, or absent for create")
    .action(async (file: string, opts: { expectInputSha256: string; expectDigest: string; objectiveAction?: string; expectObjectiveRevision?: string }) => {
      try {
        const root = resolve(workspace()), inputPath = resolve(file), expectedInput = opts.expectInputSha256;
        assertScheduleOwner(root);
        const input = definition(inputPath);
        if (input.inputSha256 !== expectedInput) throw new Error("Schedule definition changed; inspect-file again before signing.");
        const beforePublish = () => { if (definition(inputPath).inputSha256 !== expectedInput) throw new Error("Schedule definition changed; inspect-file again before signing."); };
        beforePublish();
        if (opts.objectiveAction !== undefined) {
          if (!["create", "edit", "pause", "resume"].includes(opts.objectiveAction)) throw new Error("--objective-action must be create, edit, pause or resume.");
          const expected = opts.expectObjectiveRevision;
          if (expected === undefined || (expected !== "absent" && (!/^[1-9][0-9]*$/.test(expected) || !Number.isSafeInteger(Number(expected)))))
            throw new Error("--expect-objective-revision must be an exact positive integer or absent.");
          const selected = parseScheduleDefinition(input.schedule);
          const reviewed = readSchedules(root);
          if (!reviewed.ok) throw new Error(reviewed.reason);
          const current = reviewed.schedules.find(schedule => schedule.id === selected.id);
          if (reviewed.digest !== opts.expectDigest || JSON.stringify(current) !== JSON.stringify(selected))
            throw new Error("Objective input does not match the exact current signed schedule definition; review list and inspect-file again.");
          const record = await manageObjective(root, selected.id, expected === "absent" ? "absent" : Number(expected), opts.expectDigest,
            opts.objectiveAction as "create" | "edit" | "pause" | "resume", { beforePublish });
          report({ objective: record });
        } else {
          if (opts.expectObjectiveRevision !== undefined) throw new Error("--expect-objective-revision requires --objective-action.");
          await manageSchedule(root, opts.expectDigest, { kind: "put", schedule: input.schedule }, { beforePublish });
          report(scheduleStatus(root, now()));
        }
      } catch (error) { failed(error); }
    });
  for (const kind of ["enable", "disable", "remove", "reset-failures"] as const) {
    const command = group.command(`${kind} <id>`)
      .description(kind === "disable" ? "Prevent future claims; does not pretend to cancel an already running owner" : `Explicitly ${kind} a schedule without discarding its cadence or claim history`)
      .requiredOption("--expect-digest <digest>", "current signed schedule configuration digest from list");
    if (kind === "reset-failures") command.option("--close-interrupted <claim-id>", "close this exact dead native owner as an audited interrupted failure instead of resetting failures; never re-runs the goal");
    command.action(async (id: string, opts: { expectDigest: string; closeInterrupted?: string }) => {
        const root = resolve(workspace());
        try {
          if (opts.closeInterrupted !== undefined) await closeInterruptedClaim(root, id, opts.closeInterrupted, opts.expectDigest);
          else await manageSchedule(root, opts.expectDigest, { kind, id });
          report(scheduleStatus(root, now()));
        }
        catch (error) { failed(error); }
      });
  }
  for (const commandName of ["run-due", "watch"] as const) {
    const command = group.command(commandName)
      .description(commandName === "watch" ? "Own foreground serial due passes until Ctrl-C/SIGTERM; never daemonizes or installs OS tasks" : "Execute the currently due signed goals once through the native composed runtime")
      .requiredOption("--agent <id>", "root identity whose signed policy, budgets and evidence govern every scheduled child")
      .requiredOption("--provider <id>", "explicit native provider, or stub for a local recording demonstration")
      .option("--model <model>", "required for a real provider")
      .option("--base-url <origin>", "explicit provider origin")
      .option("--credential <ref>", "credential reference only, never a key value")
      .option("--credentials-home <dir>", "existing credential home")
      .option("--credentials-file <path>", "existing credential file")
      .requiredOption("--expect-digest <digest>", "exact reviewed signed schedule config digest")
      .requiredOption("--expect-tools-digest <digest>", "exact reviewed signed tools policy digest")
      .requiredOption("--approve-tools <actionClass>", "signed approval class; all enabled schedule scopes must match it")
      .option("--approve-risk <tier>", "signed approval risk tier, default high")
      .option("--trust-workspace", "trust this workspace's signed configuration (key set, tools policy and presets) on this machine, recording the consent in the AMC home; otherwise a workspace this machine never trusted is refused (AMC_TRUST_WORKSPACE=1 for headless hosts)")
      .option("--max-tokens <n>", "positive per-request output ceiling", "1024")
      .option("--thinking <mode>", "enabled or disabled: DeepSeek, Anthropic, Gemini and Ollama")
      .option("--reasoning-effort <effort>", "sent verbatim: DeepSeek low|high|max, Anthropic low|medium|high|xhigh|max (output_config.effort), Gemini MINIMAL|LOW|MEDIUM|HIGH, Ollama low|medium|high|max")
      .option("--thinking-budget <tokens>", "Gemini thinkingBudget")
      .option("--cache-retention <mode>", "short or long prompt-cache retention on anthropic, openai and openai-responses routes")
      .option("--max-retries <n>", "model-request retries after the first attempt (default 5)")
      .option("--retry-max-delay <ms>", "local backoff ceiling in milliseconds (500 to 2147483647, default 10000)")
      .option("--retry-max-provider-delay <ms>", "ceiling on a provider-requested wait, default 60000; never below --retry-max-delay")
      .option("--max-steps <n>", "positive native model steps per round", "8");
    if (commandName === "watch") command.option("--poll-ms <ms>", "delay after a pass settles, never an overlapping interval", "30000");
    command.action(async (opts: ExecuteOptions) => {
      const controller = new AbortController();
      const cancel = () => {
        if (!controller.signal.aborted) io.error("Cancelling the owned schedule lifecycle; waiting for the active native work and its claim to close.");
        controller.abort();
      };
      let service: ReturnType<typeof startNativeScheduleService> | undefined;
      try {
        const root = workspace();
        assertScheduleOwner(root);
        const trust = requireWorkspaceTrust(root, suppliedTrustConsent(opts.trustWorkspace ? "cli-flag" : undefined));
        if (!trust.ok) throw new Error(trust.reason);
        if (opts.agent.trim().length === 0) throw new Error("--agent must identify the governing root agent.");
        const gate = approvalGateFor(io, opts, { workspace: root, agentId: opts.agent });
        if (gate == null) return;
        const route = routeFor(io, opts.provider, opts, opts.model);
        if (route === null) return;
        const maxTokens = integerOption(io, "--max-tokens", opts.maxTokens, 1024);
        const maxSteps = integerOption(io, "--max-steps", opts.maxSteps, 8);
        const pollMs = integerOption(io, "--poll-ms", opts.pollMs, 30000);
        if (maxTokens === null || maxSteps === null || pollMs === null) return;
        if (maxTokens < 1 || maxSteps < 1) throw new Error("Scheduled rounds require positive --max-tokens and --max-steps.");
        const requestParams = paramsFor(opts.provider, maxTokens, { ...opts, workspace: root });
        const { agentRulesContext, agentRulesNote, AGENT_RULES_UNREADABLE } = await import("./prompt/context/agentRulesContext.js");
        agentRulesNote(root, opts.agent).forEach((note) => io.error(note));
        const admission = { workspace: root, expectedSchedulesDigest: opts.expectDigest,
          expectedToolsDigest: opts.expectToolsDigest, approvalClass: gate.actionClass };
        assertNativeScheduleAdmission(admission);
        process.on("SIGINT", cancel);
        process.on("SIGTERM", cancel);
        const runPass = async (signal: AbortSignal) => {
          if (signal.aborted) return { sessionId: null, scheduleResults: [], cancelled: true };
          assertNativeScheduleAdmission(admission);
          const instant = now();
          const status = scheduleStatus(root, instant);
          if (!status.schedules.some(schedule => schedule.due)) return { sessionId: null, scheduleResults: [], cancelled: false };
          const runtime = await loadRuntime();
          if (signal.aborted) return { sessionId: null, scheduleResults: [], cancelled: true };
          const rules = agentRulesContext(root, opts.agent); // read anew for each pass
          if (rules === null) throw new Error(AGENT_RULES_UNREADABLE);
          // P1-79: the pass's lease, which its scheduled children inherit, or PRINCIPAL_UNRESOLVED before any session row.
          const lease = runLease({ workspace: root, agentId: opts.agent, model: route.models?.[0] ?? STUB_PROVIDER_MODEL, tools: "workspace" });
          const outcome = await runtime.runComposedTurn({ workspace: root, agentId: opts.agent, prompt: "", ...lease,
            route: { providerId: opts.provider, model: route.models?.[0] ?? STUB_PROVIDER_MODEL, params: requestParams },
            routes: [route], ...(opts.provider === STUB_PROVIDER_ID ? { transport: stubProviderTransport({}) } : {}),
            config: { maxStepsPerTurn: maxSteps }, promptProfile: { extraContextPlugins: rules },
            approvalGate: { actionClass: gate.actionClass, riskTier: gate.riskTier,
              onRaised: event => io.error(nativeApprovalInstructions({ workspace: root, agentId: opts.agent,
                approvalId: event.approvalId, approvalRequestId: event.approvalRequestId }).text) },
            credentials: { watch: false,
              ...(opts.credentialsHome === undefined ? {} : { homeDir: opts.credentialsHome }),
              ...(opts.credentialsFile === undefined ? {} : { path: opts.credentialsFile }) },
            schedulePass: { now: instant, expectedSchedulesDigest: opts.expectDigest,
              expectedToolsDigest: opts.expectToolsDigest, signal }
          });
          if (outcome.scheduleResults === undefined) throw new Error("The native runtime returned no schedule result; schedule execution is unconfirmed.");
          return { sessionId: outcome.sessionId, scheduleResults: outcome.scheduleResults, cancelled: signal.aborted };
        };
        const onResult = (result: Awaited<ReturnType<typeof runPass>>) => {
          report({ ...result, boundary: "Mechanical due-run outcomes. Read the named session's signed evidence separately; no goal-quality or independent verification claim." });
          if (result.scheduleResults.some(item => !item.ok)) io.fail();
        };
        if (commandName === "run-due") onResult(await runPass(controller.signal));
        else {
          service = startNativeScheduleService({ pollMs, runPass, onResult, signal: controller.signal });
          await service.closed;
        }
      } catch (error) { failed(error); }
      finally {
        controller.abort();
        try { await service?.stop(); } catch { /* already reported from service.closed */ }
        process.removeListener("SIGINT", cancel);
        process.removeListener("SIGTERM", cancel);
      }
    });
  }
}
