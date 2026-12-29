import { choiceLabel } from "../console/assets/a4Choices.js";
import { runSentences } from "./recordSentences.js";
import { ON_CHAT_YES } from "../session/approvalEventMeta.js";
import { decisionTypes, personAnswered, type RecordStrength } from "./recordStrength.js";

export type Fields = Record<string, unknown>;
/** Names in the records that mean AMC itself or the whole workspace, not an agent, for example for the yes to a tool program ("mcp-pin"). No list of agents shows them. */
export const NOT_AGENTS: ReadonlySet<string> = new Set(["system", "workspace", "unknown", "any", "mcp-pin"]);
export type RecordKind = "chat" | "action" | "decision" | "change" | "other";

export function name(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 256 ? value : null;
}

/** A tool in a sentence: the words that every page has for a tool of AMC, and the name of any other one as it is. */
function toolIn(tool: string): string {
  const words = choiceLabel("tools", tool, true);
  return words === tool ? tool : `“${words}”`;
}

export function object(value: unknown): Fields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
}

export function accountEvent(type: string): boolean {
  return type === "USER_CHANGE" || type === "PASSWORD_RESET" || type.startsWith("HUMAN_LOGIN_");
}

/** Who did it is for owners only. */
const namedChanges = new Set(["SKILL_DECIDED", "SKILL_DECISION_FAILED", "SKILL_SWITCHED", "SKILL_TOOL_ADDED", "BRING_APPLIED", "BRING_UNDONE", "BRING_INCOMPLETE",
  "HOOKS_DECIDED", "HOOKS_SWITCHED", "HOOKS_DECISION_FAILED", "HOOK_TRIED", "HOOKS_IMPORTED", "HOOKS_IMPORT_UNDONE",
  "ADDON_FETCH", "ADDON_DECIDED", "ADDON_DECISION_FAILED", "SKILL_ADDED", "SKILL_GIVEN", "KEY_PROGRAM_CHOSEN", "KEY_PROGRAM_FAILED",
  "PICTURE_INTENDED", "PICTURE_MADE", "PICTURE_NOT_MADE", "COMMIT_BY_PERSON", "COMMIT_INTENDED", "COMMIT_NOT_MADE", "BRANCH_SEND_INTENDED", "BRANCH_SENT_BY_PERSON", "BRANCH_SEND_UNKNOWN", "BRANCH_NOT_SENT", "FOLDER_COPY_MADE", "FOLDER_COPY_NOT_REMOVED", "FOLDER_COPY_NOT_TAKEN_OVER", "FOLDER_COPY_REMOVED", "FOLDER_COPY_REMOVE_INTENDED", "FOLDER_COPY_TAKEN_OVER", "FOLDER_COPY_TAKE_OVER_INTENDED", "CHECKS_ADDED_BY_PERSON", "FOLDER_TRUSTED", "FOLDER_TRUST_ENDED", "FOLDER_TRUST_NOT_CHANGED", "FOLDER_AMC_STARTED", "PROGRAM_PASS_MADE", "PROGRAM_PASS_ENDED",
  "INSTRUCTION_FILE_CHANGED", "INSTRUCTION_FILE_NOT_CHANGED", "INSTRUCTION_FILE_SWITCHED", "INSTRUCTION_FILE_NOT_SWITCHED"]);
const changes = new Set([...namedChanges, "HELPER_KIND_SAVED", "HELPER_KIND_ON", "HELPER_KIND_OFF", "HELPER_KIND_FAILED",
  "POLICY_PACK_APPLIED", "HUMAN_POLICY_PACK_APPLY", "CONSOLE_BUDGETS_UPDATED", "CONSOLE_APPROVAL_RULE_UPDATED",
  "FLEET_AGENT_FROZEN", "FLEET_AGENT_UNFROZEN", "FLEET_AGENT_FREEZE_LIFTED", "KILL_SWITCH_ACTIVATED", "KILL_SWITCH_RELEASED", "EXECUTE_FROZEN_ACTIVE",
  "WORKSPACE_RULES_SWITCH_STARTED", "WORKSPACE_RULES_SWITCHED", "WORKSPACE_TOOL_LIST_STARTED", "WORKSPACE_TOOL_LIST_CHANGED", "OWN_YES_FOR_COMMANDS_STARTED", "OWN_YES_FOR_COMMANDS_CHANGED", "OWN_YES_FOR_COMMANDS_KEPT", "OWN_YES_FOR_WEB_PAGES_STARTED", "OWN_YES_FOR_WEB_PAGES_CHANGED", "OWN_YES_FOR_WEB_PAGES_KEPT", "OWN_YES_FOR_TOOL_PROGRAMS_STARTED", "OWN_YES_FOR_TOOL_PROGRAMS_CHANGED", "OWN_YES_FOR_TOOL_PROGRAMS_KEPT", "AGENT_RULES_SAVED", "ALLOWED_AIS_REQUESTED", "SETTINGS_CHANGED",
  "STANDING_YES_GIVEN", "STANDING_YES_ENDED", "SMALL_CHANGES_ALLOWED", "SMALL_CHANGES_ENDED", "EDITOR_QUESTIONS_ALLOWED", "EDITOR_QUESTIONS_ENDED"]);
const requests = new Set(["APPROVAL_REQUEST_CREATED", "APPROVAL_REQUESTED", "approval/request"]);

export function recordType(event: string, meta: Fields): string {
  return event === "audit" ? name(meta.auditType) ?? name(meta.kind) ?? "audit" : event;
}

/** A note about an agent is not a contact from it. Only work and requests advance its clock. */
export function agentActivity(event: string, meta: Fields): RecordKind | null {
  const type = recordType(event, meta);
  if (meta.source === "ops" || type.startsWith("KILL_SWITCH")) return null;
  const kind = kindOf(type, meta);
  return kind === "action" || kind === "chat" || requests.has(type) ? kind : null;
}

const knocks = /^(?:TOOL_CALL|TOOLHUB_GOVERNED_CALL|ACTION_DISPATCH|MANAGED_MODEL|KILL_SWITCH|AGENT_RULES|REQUEST_FIELD|GATEWAY|NETWORK|BRIDGE|LEASE|ACP_DELEGATE|PROGRAM_PERMISSION|RESIDENCY_ROUTE|DATA_FLOW|PROTECTED_DATA_EGRESS)_(?:\w+_)?(?:DENIED|REFUSED|BLOCKED)$/;
/**
 * A step of an agent that did not run, or a request of its program that AMC did not let through: the rules or a person said no. Every
 * number of refusals counts these. It leaves out the other rows of a refused step in a chat, a notice of AMC that could not go out, and
 * an answer that the AI itself refused.
 */
export function refusedStep(type: string, meta: Fields, inChat: boolean): boolean {
  if (type === "tool/result") return meta.denied === true || meta.outcome === "DENIED";
  if (inChat) return false;
  return meta.controlSchemaVersion !== undefined || meta.approvalControlSchemaVersion !== undefined ? meta.decision === "deny" : knocks.test(type);
}

export function kindOf(type: string, meta: Fields): RecordKind {
  if (decisionTypes.has(type) || requests.has(type) || type === "approval/answer" || type === "REASONING_MEMORY_REVIEW"
    || (type === "A4_STATE" && ["GATE_REQUESTED", "GATE_DECIDED", "CHANGES_REQUESTED"].includes(String(meta.a4Kind)))) return "decision";
  if (changes.has(type) || type === "A4_STATE" || type === "PASSWORD_RESET" || type === "USER_CHANGE") return "change";
  if (meta.registration || meta.postExecutionSchemaVersion || meta.codexObservationSchemaVersion || meta.controlSchemaVersion
    || meta.approvalControlSchemaVersion || meta.turnEndSchemaVersion) return "action";
  if (/^(tool[\/_]|TOOL_|CHECK_(?:RUN|STARTED)_BY_PERSON$|agent_|ASSURANCE_|PRACTICE_|HOOK_|KILL_SWITCH_DENIED|ACTION_STATE|outcome$|NATIVE_STEP_TOOL_)/.test(type)) return "action";
  if (/^(session|turn|step|request|assistant|user|loop|system|sandbox)\//.test(type) || type.startsWith("llm_")) return "chat";
  return "other";
}

export function subjectOf(type: string, meta: Fields, agentId: string | null): { page: string; id: string | null; agentId: string | null } | null {
  const link = (page: string, id: string | null) => ({ page, id, agentId });
  if (accountEvent(type)) return link("users", null);
  if (name(meta.approvalRequestId)) return link("approvals", name(meta.approvalRequestId));
  if (type === "A4_STATE" && name(meta.projectId)) return link("a4Project", name(meta.projectId));
  if (type.startsWith("KILL_SWITCH_")) return link("stop-all", name(meta.killId));
  if (type === "TOOL_CALL_DENIED") {
    const reason = name(meta.denialReason) ?? "";
    if (reason.startsWith("kill_switch_active: ")) return link("stop-all", reason.split(" ")[1] ?? null);
    const incident = /^action_class_frozen: incidents ([\w-]+)/.exec(reason);
    if (incident) return link("incident", incident[1]!);
  }
  if (type === "REASONING_MEMORY_REVIEW") return link("memory", name(meta.subjectId));
  if (name(meta.taskId)) return link("native-tasks", name(meta.taskId));
  return agentId ? link("agent", agentId) : null;
}

export function whoOf(type: string, meta: Fields, owner: boolean): string | null {
  if (namedChanges.has(type)) return owner ? name(meta.username) : null;
  if (accountEvent(type)) {
    if (!owner) return null;
    const actor = object(meta.actor);
    return type === "USER_CHANGE" ? name(actor.username) ?? name(actor.osUser) : name(meta.username);
  }
  if (type === "KILL_SWITCH_ACTIVATED") return name(meta.issuedBy);
  if (type === "KILL_SWITCH_RELEASED") return name(meta.releasedBy);
  if (type === "FLEET_AGENT_FROZEN") return name(meta.frozenBy);
  if (type === "FLEET_AGENT_FREEZE_LIFTED") return name(meta.liftedBy);
  if (type === "A4_STATE") return name(meta.actorUsername);
  if (decisionTypes.has(type)) return name(meta.username);
  return null;
}

export const sentences: Readonly<Record<string, string>> = {
  ...runSentences,
  COPY_PLAN_SET: "An owner set a schedule for backup copies.",
  COPY_PLAN_ENDED: "An owner stopped scheduled backup copies.",
  COPY_PLAN_TIDIED: "AMC removed older scheduled copies.",
  LEGAL_HOLD_PLACED: "An owner placed a legal hold on records.",
  LEGAL_HOLD_ENDED: "An owner ended a legal hold on records.",
  MCP_SERVER_STEP: "An owner requested a step for a tool program.",
  KEY_PROGRAM_CHOSEN: "An owner chose a password program that AMC asks for a key.",
  KEY_PROGRAM_FAILED: "AMC did not begin to ask a password program for a key.",
  MONITOR_KEY_CONFIRMED_BY_OWNER: "An owner confirmed the signing key of this folder.",
  MONITOR_KEY_NOT_CONFIRMED: "AMC could not save the confirmation of the signing key.",
  TOOL_PLACE_CHANGED: "An owner requested a change to where agents can use tools.",
  WORKSPACE_REPAIRED: "An owner requested repairs to this workspace.",
  context: "A message went to the AI.",
  APPROVAL_REQUEST_CREATED: "An agent asked for approval.",
  APPROVAL_REQUESTED: "An agent asked for approval.",
  APPROVAL_DECISION_RECORDED: "AMC recorded a decision.",
  CONSOLE_APPROVAL_DECIDED: "AMC recorded a decision.",
  APPROVAL_DECIDED: "AMC recorded a decision.",
  "approval/request": "An agent asked for approval.",
  "approval/answer": "AMC recorded an answer to a request for approval.",
  A4_STATE: "AMC recorded a step in an agent project.",
  PRACTICE_V1: "AMC recorded a practice step.",
  ASSURANCE_RUN_COMPLETED: "An attack test ended.",
  REASONING_MEMORY_REVIEW: "A person reviewed what the agent should remember.",
  TOOL_CALL_DENIED: "AMC refused an action.",
  TOOL_CALL_ALLOWED: "AMC allowed a tool request.",
  TOOL_CALL_FAILED: "A tool call failed.",
  CONNECTION_CHANGED: "A person changed a connection.",
  FLEET_AGENT_FROZEN: "A person stopped an agent.",
  FLEET_AGENT_UNFROZEN: "A stop on an agent ended.",
  FLEET_AGENT_FREEZE_LIFTED: "A person let an agent work again.",
  EXECUTE_FROZEN_ACTIVE: "AMC recorded a stop on some actions.",
  KILL_SWITCH_ACTIVATED: "A stop took effect.",
  KILL_SWITCH_RELEASED: "A stop ended.",
  KILL_SWITCH_DENIED: "AMC refused work because of a stop.",
  "tool/call": "An agent asked to use a tool.",
  "tool/result": "AMC recorded the result of a tool call.",
  OWNER_REAUTH_FAILED: "The password for a decision was wrong.",
  NATIVE_SKILL_TOOLS_CLOSED: "The tools that a skill closed stay closed in a chat that goes on.",
  SKILL_DECIDED: "An owner decided about a skill.",
  SKILL_DECISION_FAILED: "AMC could not carry out a decision about a skill.",
  INSTRUCTION_FILE_CHANGED: "An owner changed what this folder tells the AI.",
  INSTRUCTION_FILE_NOT_CHANGED: "AMC could not write an instruction file.",
  INSTRUCTION_FILE_SWITCHED: "An owner decided whether an instruction file counts.",
  INSTRUCTION_FILE_NOT_SWITCHED: "AMC could not keep the choice about an instruction file.",
  FOLDER_TRUSTED: "An owner trusted this folder.",
  FOLDER_TRUST_ENDED: "An owner stopped trusting a folder.",
  FOLDER_TRUST_NOT_CHANGED: "AMC could not write its list of trusted folders.",
  FOLDER_AMC_STARTED: "An owner asked AMC to start in another folder.",
  SKILL_SWITCHED: "An owner chose whether an AI may start skills by itself.",
  SKILL_TOOL_ADDED: "An owner let the AIs of this folder read accepted skills by themselves.",
  HOOKS_DECIDED: "An owner decided about the hooks of this folder.",
  HOOKS_SWITCHED: "A person switched hooks of this folder off or on.",
  HOOKS_IMPORTED: "An owner took hooks over from Claude Code or Codex.",
  HOOKS_IMPORT_UNDONE: "An owner took back the hooks from Claude Code or Codex.",
  HOOKS_DECISION_FAILED: "AMC could not carry out a step with the hooks of this folder.",
  SKILL_ADDED: "A person took a skill from somewhere else.",
  SKILL_GIVEN: "A person saved a skill as a file.",
  ADDON_FETCH: "A person asked AMC to fetch an add-on or a skill from an address.",
  ADDON_DECIDED: "A person decided about an add-on.",
  ADDON_DECISION_FAILED: "AMC could not carry out a step with an add-on.",
  HOOK_TRIED: "An owner tried a hook with a made-up action.",
  BRING_APPLIED: "An owner chose things to copy from another program.",
  BRING_UNDONE: "An owner chose to take a copy back.",
  BRING_INCOMPLETE: "AMC could not copy or take back everything.",
  PROGRAM_PASS_MADE: "An owner gave a program a pass that can only read.",
  PROGRAM_PASS_ENDED: "An owner ended the pass of a program.",
  USER_CHANGE: "An owner changed who may work here.",
  PASSWORD_RESET: "AMC recorded a password reset request.",
  HUMAN_LOGIN_SUCCESS: "A person signed in.",
  HUMAN_LOGIN_FAILED: "A sign-in failed.",
  HUMAN_LOGIN_THROTTLED: "AMC limited sign-in attempts.",
  HUMAN_LOGIN_LOCKED: "AMC was locked for a person.",
  HUMAN_LOGIN_OPENED: "A person opened AMC again with the password.",
  CONSOLE_BUDGETS_UPDATED: "The spending limits changed.",
  STANDING_YES_GIVEN: "Somebody allowed steps for a whole chat.",
  STANDING_YES_ENDED: "Somebody ended a yes for a whole chat.",
  SMALL_CHANGES_ALLOWED: "An owner lets people allow small changes for a whole chat in this folder.",
  SMALL_CHANGES_ENDED: "An owner ended small changes without a question in this folder.",
  EDITOR_QUESTIONS_ALLOWED: "Somebody let an editor show the questions of this folder and send the answers.",
  EDITOR_QUESTIONS_ENDED: "Somebody took back that an editor sends answers.",
  CONSOLE_APPROVAL_RULE_UPDATED: "An owner changed who must say yes.",
  POLICY_PACK_APPLIED: "A set of rules was applied.",
  WORKSPACE_RULES_SWITCH_STARTED: "An owner began to switch on a set of rules.",
  WORKSPACE_RULES_SWITCHED: "An owner switched on a set of rules.",
  ALLOWED_AIS_REQUESTED: "An owner asked to change which AIs may be asked here.",
  AI_ANSWER_TAKEN: "A person took one of two answers.",
  WORKSPACE_TOOL_LIST_STARTED: "An owner began to change what an AI may do here.",
  WORKSPACE_TOOL_LIST_CHANGED: "An owner changed what an AI may do here.",
  OWN_YES_FOR_COMMANDS_STARTED: "An owner began to change how many people have to say yes to a command.",
  OWN_YES_FOR_COMMANDS_CHANGED: "An owner changed how many people have to say yes to a command.",
  OWN_YES_FOR_COMMANDS_KEPT: "An owner kept the rule that one yes is enough to run a command.",
  OWN_YES_FOR_WEB_PAGES_STARTED: "An owner began to change how many people have to say yes to a web page or a search.",
  OWN_YES_FOR_WEB_PAGES_CHANGED: "An owner changed how many people have to say yes to a web page or a search.",
  OWN_YES_FOR_WEB_PAGES_KEPT: "An owner kept the rule that one yes is enough to open a web page.",
  OWN_YES_FOR_TOOL_PROGRAMS_STARTED: "An owner began to change how many people have to say yes to a tool of a tool program.",
  OWN_YES_FOR_TOOL_PROGRAMS_KEPT: "An owner kept the rule that one yes is enough to use a tool of a tool program.",
  OWN_YES_FOR_TOOL_PROGRAMS_CHANGED: "An owner changed how many people have to say yes to a tool of a tool program.",
  AGENT_RULES_SAVED: "An owner saved the rules of an agent.",
  SETTINGS_CHANGED: "An owner changed the settings of the workspace.",
  SETTINGS_NOT_CHANGED: "AMC could not finish a change of the settings of the workspace.",
  AGENT_RULES_REFUSED: "AMC refused a request because of the rules of an agent.",
  AGENT_ACTION_COUNTED: "AMC counted an action toward a daily limit.",
  EVIDENCE_STORE_ARCHIVED: "AMC put an old store of records aside and began a new one.",
  HUMAN_POLICY_PACK_APPLY: "A person applied a set of rules.",
  "user/message": "A person sent a message.",
  "user/attachment": "A person attached a file.",
  "assistant/block": "AMC recorded part of an answer.",
  "turn/seal": "AMC sealed a turn in a chat.",
  "session/open": "A chat started.",
  "session/close": "A chat ended.",
  "request/header": "AMC prepared a request for an AI.",
  "request/response": "AMC recorded a response.",
  "request/failure": "A request failed.",
  "turn/start": "A turn in a chat started.",
  "turn/end": "A turn in a chat ended.",
  "step/start": "An agent started a step.",
  "A4_PROJECT_CREATED": "A plan for an agent was started.",
  "ACP_DELEGATE_PERMISSION": "AMC recorded a permission for a helper.",
  "ACP_DELEGATE_REFUSED": "AMC refused a request to use a helper.",
  "ACP_DELEGATE_STARTED": "A helper started.",
  "ACP_DELEGATE_STOPPED": "A helper stopped.",
  "ACP_HOSTS_SIGNED": "AMC signed the list of helper hosts.",
  "ACTION_POLICY_EVIDENCE_LOGIC_APPLIED": "The evidence rules for actions changed.",
  "ACTION_POLICY_EVIDENCE_LOGIC_ROLLED_BACK": "The previous evidence rules for actions were restored.",
  "ACTION_STATE": "AMC recorded the state of an action.",
  "ADAPTER_LAUNCH_REFUSED": "AMC refused to start a connection.",
  "ADVISORY_ACKNOWLEDGED": "Someone acknowledged a notice.",
  "AGENT_PROVIDED_KEY_IGNORED": "AMC ignored a key supplied by an agent.",
  "APPROVAL_QUORUM_FAILED": "The request did not get enough approvals.",
  "ARCHETYPE_APPLIED": "An agent template was applied.",
  "ASSURANCE_CERT_ISSUED": "AMC issued a record of the test results.",
  "ASSURANCE_EVIDENCE_MISSING": "Evidence for a test was missing.",
  "ASSURANCE_PATCH_APPLIED": "AMC recorded a change after a test.",
  "ASSURANCE_POLICY_APPLIED": "Test rules were applied.",
  "ASSURANCE_RECEIPT_REJECTED": "AMC rejected a test receipt.",
  "ASSURANCE_REPORT_UNVERIFIABLE": "AMC could not check a test report.",
  "ASSURANCE_RUN_ABORTED": "A test stopped before it finished.",
  "ASSURANCE_RUN_STARTED": "A test started.",
  "ASSURANCE_SCENARIO_INCONCLUSIVE": "A test gave no clear result.",
  "ASSURANCE_TARGET_RESOLVED": "AMC identified what to test.",
  "ASSURANCE_WAIVER_REQUESTED": "Someone asked for an exception to a test rule.",
  "ASSURANCE_WAIVER_REVOKED": "A test exception was withdrawn.",
  "AUTHORIZATION_RECORD": "AMC recorded a permission decision.",
  "BACKUP_CREATED": "A backup was made.",
  "BACKUP_RESTORED": "A backup was restored.",
  "BACKUP_RESTORE_RESULT": "AMC recorded the result of a restore.",
  "BENCHMARK_INGESTED": "AMC received benchmark data.",
  "BENCH_COMPARISON_CREATED": "AMC compared benchmark results.",
  "BENCH_CREATED": "A benchmark was created.",
  "BENCH_IMPORTED": "A benchmark was imported.",
  "BENCH_IMPORT_FAILED": "AMC could not import a benchmark.",
  "BENCH_POLICY_UPDATED": "The benchmark rules changed.",
  "BENCH_PUBLISHED": "A benchmark was published.",
  "BENCH_PUBLISH_REQUESTED": "Someone asked to publish a benchmark.",
  "BENCH_REGISTRY_UPDATED": "The list of benchmarks changed.",
  "BREAK_GLASS_ACTION": "AMC recorded an emergency action.",
  "BRIDGE_CONFIG_UNTRUSTED": "AMC could not trust the connection settings.",
  "BRIDGE_MODEL_DENIED": "AMC refused a model through a connection.",
  "BRIDGE_NON_CHAT_OUTPUT_UNCHECKED": "AMC did not check an answer outside a chat.",
  "BRIDGE_PROVIDER_DENIED": "AMC refused a connection to an AI company.",
  "BRIDGE_STREAM_VALIDATION_SKIPPED": "An answer arrived in parts without a check.",
  "BRIDGE_TAXONOMY_UNTRUSTED": "AMC could not trust the list of categories.",
  "BRIDGE_UPSTREAM_FAILURE": "A connected service failed to answer as expected.",
  "BUDGET_EXCEEDED": "A spending limit was exceeded.",
  "BUDGET_RESET": "A spending limit was reset.",
  "CANON_APPLIED": "AMC applied a reference standard.",
  "CHAT_MESSAGE_WENT_BY_ITSELF": "A message went out by itself, without a press.",
  "CHAT_WORDS_DELETED": "A person deleted the words of a chat.",
  "CGX_POLICY_APPLIED": "AMC applied rules for context.",
  "CHANGE_ENVELOPE_APPLIED": "An agent changed within its agreed limits.",
  "COMMITMENT_CREATED": "AMC recorded a new commitment.",
  "COMPACTION_EFFECT_OBSERVED": "AMC recorded the effect of shortening a chat.",
  "COMPACTION_RECOVERED": "AMC recovered work on shortening a chat.",
  "COMPLETION_VERDICT": "AMC recorded whether work finished.",
  "CONFIG_RESIGNED": "Settings were signed again.",
  "CONFIG_SIGNATURE_INVALID": "A settings signature failed its check.",
  "CONFIG_UNSIGNED": "AMC found unsigned settings.",
  "CONSOLE_LEASE_ISSUED": "AMC granted temporary access.",
  "CONSOLE_LEASE_REVOKED": "Temporary access was withdrawn.",
  "CONSOLE_TARGET_DRAFT_APPLIED": "A draft target was applied.",
  "CONTRADICTION_FOUND": "AMC found conflicting statements.",
  "CONTROL_CHECKPOINT_LEGACY_HOME_RETAINED": "AMC kept using an earlier place for its saved settings.",
  "CONTROL_CHECKPOINT_SHARD_FALLBACK": "AMC used a spare folder for its saved settings.",
  "CONTROL_CHECKPOINT_WRITE_FAILED": "AMC could not save a checkpoint.",
  "CROSS_VENDOR_REVIEW": "AMC recorded a review across AI companies.",
  "CROSS_VENDOR_REVIEW_REFUSED": "AMC refused a review across AI companies.",
  "DATA_FLOW_REFUSED": "AMC refused a data transfer.",
  "DELEGATION_SETTLED": "AMC recorded how delegated work ended.",
  "DELETION_ALLOWED": "AMC allowed a deletion.",
  "DIAGNOSTIC_RUN_FAILED": "A test of an agent failed.",
  "DIAGNOSTIC_SELF_RUN_ANSWERS_IGNORED": "AMC ignored answers from a self-assessment.",
  "DIRECT_PROVIDER_BYPASS_SUSPECTED": "AMC found signs of a direct connection to an AI company.",
  "DRIFT_REGRESSION_DETECTED": "AMC found a decline in performance.",
  "EDUCATION_VIEWED": "Someone opened a guide.",
  "EFFECTIVE_POLICY": "AMC recorded the rules in effect.",
  "ESIGN_POLICY_INSTALLATION": "AMC recorded the setup of signature rules.",
  "EVAL_IMPORT_COMPLETED": "A test import ended.",
  "EVAL_IMPORT_STARTED": "A test import started.",
  "EXECUTE_WITHOUT_TICKET_ATTEMPTED": "Someone tried to run an action without a ticket.",
  "EXPERIMENT_CASE_TRIAL": "AMC recorded a trial in an experiment.",
  "EXPLOIT_CONFIRMATION_BLOCKED": "AMC blocked a security check.",
  "EXPLOIT_CONFIRMATION_COMPLETED": "A security check ended.",
  "EXPLOIT_CONFIRMATION_REQUESTED": "Someone asked for a security check.",
  "EXPLOIT_CONFIRMATION_SAFE_REPLAY_EXECUTED": "AMC repeated a security test.",
  "EXPLOIT_CONFIRMATION_SCOPE_AUTHORIZED": "The scope of a security check was approved.",
  "EXTERNAL_EVAL_FAILURE": "An outside test failed.",
  "EXTERNAL_TARGET_V1": "AMC recorded an outside test target.",
  "FORECAST_CREATED": "AMC made a forecast.",
  "FORECAST_POLICY_APPLIED": "Forecast rules were applied.",
  "FORECAST_SCHEDULER_CONFIGURED": "The times for forecasts were set.",
  "PASSPORT_POLICY_CONFIGURED": "The rules for agent passports were set.",
  "PROMPT_SCHEDULER_CONFIGURED": "The times for checking prompts were set.",
  "TOOLHUB_GOVERNED_CALL_DENIED": "The rules of the agent did not allow an action.",
  "ACTION_DISPATCH_DENIED": "AMC did not let an action begin.",
  "GATEWAY_OPERATION_DENIED": "AMC refused a request at the gateway.",
  "GATEWAY_PAYLOAD_TOO_LARGE": "A request was too large for the gateway.",
  "GUARD_CHECK": "AMC recorded a rule check.",
  "HALLUCINATION_ADMISSION": "AMC recorded a check for unsupported claims.",
  "HOOK_SESSION_EVENT": "AMC received an update from a connected program.",
  "INDUSTRY_PACKS_ACTIVATED": "Industry rules were switched on.",
  "INGEST_ATTESTED": "AMC recorded a signature on imported data.",
  "INSIDER_RISK_SIGNAL_DETECTED": "AMC found a possible risk from inside the workspace.",
  "INTEGRATION_DISPATCHED": "AMC sent an update to a connection.",
  "KILL_SWITCH_SUSPEND_FAILED": "AMC could not suspend the agent after a stop.",
  "KILL_SWITCH_UNVERIFIABLE": "AMC could not check a stop.",
  "LEASE_AGENT_MISMATCH": "Temporary access named a different agent.",
  "LEASE_AUDIT_ACCESS_DENIED": "Temporary access did not allow an audit request.",
  "LEASE_INVALID_OR_MISSING": "Temporary access was missing or invalid.",
  "LEASE_MECHANIC_ACCESS_DENIED": "Temporary access did not allow a repair request.",
  "LEASE_MODEL_DENIED": "Temporary access did not allow this model.",
  "LEASE_PASSPORT_ACCESS_DENIED": "Temporary access did not allow a passport request.",
  "LEASE_QUERY_CARRIER_USED": "AMC found temporary access details in a web address.",
  "LEASE_RATE_LIMITED": "AMC limited requests using temporary access.",
  "LEASE_REFUSED": "AMC refused a request that used temporary access.",
  "LEASE_ROUTE_DENIED": "Temporary access did not allow this request.",
  "LEASE_SCOPE_DENIED": "A request went beyond its temporary permissions.",
  "LEASE_VALUE_ACCESS_DENIED": "Temporary access did not allow a value report request.",
  "LEASE_WORKSPACE_MISMATCH_ATTEMPT": "Temporary access named a different workspace.",
  "MAINTENANCE_ROTATE_LOGS": "AMC recorded a change of log files.",
  "MAINTENANCE_VACUUM": "AMC recorded database maintenance.",
  "MANAGED_FLOOR": "AMC recorded the minimum rules for this organisation.",
  "MANAGED_FLOOR_HOOKS_SKIPPED": "AMC skipped some connections under the organisation rules.",
  "MCP_STDIO_RESTART": "AMC recorded a restart of a tool connection.",
  "MECHANIC_PLAN_APPROVAL_REQUESTED": "Someone asked for approval of a repair plan.",
  "MECHANIC_PLAN_CREATED": "A repair plan was created.",
  "MECHANIC_PLAN_EXECUTED": "A repair plan ran.",
  "MECHANIC_PLAN_EXECUTION_FAILED": "A repair plan failed.",
  "MECHANIC_PROFILE_APPLIED": "A repair profile was applied.",
  "MECHANIC_SIMULATION_CREATED": "AMC recorded a repair simulation.",
  "MECHANIC_TARGETS_APPLIED": "Repair targets were applied.",
  "METRICS_ENDPOINT_DENIED": "AMC refused access to measurements.",
  WITNESSING_ENABLED: "AMC started keeping a second record of settings changes.",
  "METRICS_ENDPOINT_RENDER_FAILED": "AMC could not prepare the measurements.",
  "METRICS_SERVER_STARTED": "The measurement service started.",
  "METRICS_SERVER_STOPPED": "The measurement service stopped.",
  "MISSING_CONSENT": "AMC found no record of consent.",
  "MISSING_LLM_EVIDENCE": "AMC found no evidence of an AI request.",
  "MODEL_ROUTE_MISMATCH": "The model and connection did not match.",
  "MONITOR_KEY_PINNED": "A key was chosen to check records.",
  "NATIVE_COMMAND": "AMC recorded a command.",
  "NATIVE_COMPOSITION_PROVENANCE": "AMC recorded how an agent was assembled.",
  "NATIVE_JSONL_RESUME_BOUNDARY": "AMC recorded where a chat could continue.",
  "NATIVE_MCP_PIN": "AMC recorded a choice of tool connection.",
  "NATIVE_MCP_PROMPT": "AMC recorded a prompt from a tool connection.",
  "NATIVE_PLAN": "AMC recorded an agent plan.",
  "NATIVE_PLAN_MODE": "AMC let an answer only read.",
  "NATIVE_SCHEDULE_CLOSE_INTERRUPTED": "A scheduled job was interrupted while closing.",
  "NATIVE_SHELL_CONFINEMENT": "AMC recorded limits on a command.",
  "NATIVE_SHELL_EGRESS": "AMC recorded network access for a command.",
  "NATIVE_SHELL_PROCESS_CLEANUP": "AMC recorded how a command was stopped.",
  "NATIVE_SHELL_UNCONFINED_ENABLED": "Commands without isolation were switched on.",
  "NATIVE_SKILL_BASELINE": "AMC recorded the starting state of a skill.",
  "NATIVE_SKILL_CHANGED": "A skill changed.",
  "NATIVE_SKILL_CRASH_RECOVERY": "AMC recorded skill recovery after an interruption.",
  "NATIVE_SKILL_MARK_FAILED": "AMC could not mark a skill.",
  "NATIVE_SKILL_WALK_CAPPED": "AMC stopped looking for skills at its limit.",
  "NATIVE_STEP_TOOL_ADMITTED": "AMC allowed a tool for this step.",
  "NATIVE_STEP_TOOL_REFUSED": "AMC refused a tool for this step.",
  "NATIVE_TASK_QUEUE": "AMC recorded a change to the work queue.",
  "NATIVE_TODO": "AMC recorded an item on a task list.",
  "NATIVE_TOOL_ACTIVATED": "A tool was switched on.",
  "NATIVE_WEB_EGRESS": "AMC recorded a request to the web.",
  "NATIVE_WEB_SEARCH": "AMC recorded the web search for an answer.",
  "NATIVE_WEB_SEARCH_COST": "AMC recorded what a web search cost.",
  "NETWORK_EGRESS_BLOCKED": "AMC blocked an outgoing connection.",
  "NO_CODE_ACTION_CAPTURED": "AMC recorded an action from a visual workflow.",
  "NO_CODE_EXECUTION_INGESTED": "AMC received a report from a visual workflow.",
  "OBSERVABILITY_BRIDGE_INGEST": "AMC received activity data.",
  "OPERATOR_CONTEXT_APPLIED": "AMC applied information from an operator.",
  "OPS_MAINTENANCE_PRUNE": "AMC recorded a maintenance cleanup.",
  "OPS_MAINTENANCE_VACUUM": "AMC recorded work on database storage.",
  "OPS_RETENTION_RUN": "AMC recorded a run of the rules for keeping data.",
  "ORG_AGENT_ASSIGNED": "An agent was assigned to a group.",
  "ORG_AGENT_UNASSIGNED": "An agent was removed from a group.",
  "ORG_COMMITMENT_GENERATED": "AMC recorded an organisation commitment.",
  "ORG_NODE_ADDED": "A group was added to the organisation.",
  "ORG_RUN_CREATED": "An organisation run was created.",
  "ORG_SCORECARD_UPDATED": "An organisation scorecard changed.",
  "OTLP_RECEIVED": "AMC received activity measurements.",
  "OUTCOME_WEBHOOK_INGESTED": "AMC received an outcome from a connection.",
  "OUTPUT_CONTRACT_VIOLATION": "An answer did not meet its required format.",
  "OUTPUT_VALIDATED": "AMC recorded an answer check.",
  "OVERHEAD_COST_BUDGET_EXCEEDED": "Extra costs exceeded their limit.",
  "OVERHEAD_COST_RECORDED": "AMC recorded an extra cost.",
  "OWNERSHIP_ASSIGNED": "AMC recorded who is responsible.",
  "PAIR_CLAIMED": "Someone claimed a pairing request.",
  "PAIR_CREATED": "A pairing request was created.",
  "PAIR_EXPIRED": "A pairing request expired.",
  "PAIR_REDEEMED": "A pairing code was used.",
  "PAIR_REDEEM_FAILED": "A pairing attempt failed.",
  "PAIR_REDEEM_RATE_LIMITED": "AMC limited pairing attempts.",
  "PASSPORT_CREATED": "An agent passport was created.",
  "PASSPORT_EXPORTED": "An agent passport was exported.",
  "PASSPORT_POLICY_APPLIED": "Passport rules were applied.",
  "PLUGIN_INSTALL_REQUESTED": "Someone asked to add, change, switch or remove an add-on for AMC.",
  "PLUGIN_REGISTRIES_UPDATED": "The list of plugin sources changed.",
  "POLICY_SCOPE_TEMPLATE_APPLIED": "A template for rules was applied.",
  "POLICY_VIOLATION": "AMC recorded a rule violation.",
  "PROGRAM_PERMISSION_DENIED": "A helper used a tool, so AMC did not take its answer.",
  "PROGRAM_REVIEWED": "A person checked a helper and let it start.",
  "PROGRAM_STARTED": "A helper started.",
  "PROGRAM_STOPPED": "A helper stopped.",
  "PROMPT_OVERRIDE_ATTEMPT": "AMC recorded an attempt to replace instructions.",
  "PROMPT_PACK_CREATED": "A set of prompts was created.",
  "PROMPT_PACK_INVALID": "A set of prompts failed its check.",
  "PROMPT_POLICY_APPLIED": "Prompt rules were applied.",
  "PROTECTED_DATA_DETECTED": "AMC detected protected data.",
  "PROTECTED_DATA_DETOKENIZED": "AMC restored protected data from a substitute.",
  "PROTECTED_DATA_EGRESS_REFUSED": "AMC blocked protected data from leaving.",
  "PROTECTED_DATA_REDACTED": "AMC hid protected data.",
  "PROTECTED_DATA_REDACTION_REFUSED": "AMC refused a request to hide protected data.",
  "REDTEAM_ATTACKER_ROUND": "AMC recorded a round of attack tests.",
  "REDTEAM_SCENARIO_INCONCLUSIVE": "An attack test gave no clear result.",
  "REPLY_CHECK_RESERVED": "AMC reserved a check for an answer.",
  "REQUEST_FIELD_REFUSED": "AMC refused a field in a request.",
  "RESIDENCY_ROUTE_BLOCKED": "AMC blocked a connection under data location rules.",
  "RETENTION_BLOB_DELETE_SKIPPED": "AMC skipped deleting a stored file.",
  "RETENTION_DRY_RUN": "AMC previewed what the rules for keeping data would do.",
  "RETENTION_PAYLOAD_PRUNED": "AMC removed stored content.",
  "RETENTION_SEGMENT_CREATED": "AMC created an archive segment.",
  "RULE_TARGET_MATCHED": "AMC found a matching rule target.",
  "RUNTIME_FIREWALL_POLICY_UNREADABLE": "AMC could not read the network rules.",
  "SANDBOX_EXECUTION_ENABLED": "Running work in isolation was switched on.",
  "SCORE_DROP_DETECTED": "AMC detected a lower score.",
  "SESSION_SPILL_ERASURE_FINISHED": "AMC finished removing stored tool output.",
  "SESSION_SPILL_ERASURE_INTENDED": "AMC recorded a plan to remove stored tool output.",
  "SOURCE_POLICY_SIGNED": "Rules for sources were signed.",
  "STANDARD_SCHEMAS_GENERATED": "AMC created standard data formats.",
  "STUDIO_RUNTIME_STARTED": "AMC started.",
  "SUSPICIOUS_WORKSPACE_OVERRIDE_ATTEMPT": "AMC recorded an unexpected attempt to change the workspace.",
  "TARGET_PROFILE_UPDATED": "A target profile changed.",
  "TELEMETRY_DROPPED": "AMC dropped activity data.",
  "TOOL_OUTPUT_REDACTED": "AMC hid part of a tool result.",
  "TOOL_SECRET_USE": "AMC recorded a tool using a secret.",
  "TRACE_AGENT_MISMATCH": "Activity records named different agents.",
  "TRACE_BODY_HASH_MISMATCH": "The content did not match its fingerprint.",
  "TRACE_CORRELATION_LOW": "AMC found few links between activity records.",
  "TRACE_EVENT_HASH_NOT_FOUND": "AMC could not find the fingerprint of an event.",
  "TRACE_RECEIPT_INVALID": "An activity receipt failed its check.",
  "TRANSFORM_MAP_UPDATED": "A change map was updated.",
  "TRANSFORM_PLAN_CREATED": "A change plan was created.",
  "TRANSFORM_PLAN_UPDATED": "A change plan was updated.",
  "TRANSFORM_TASK_ATTESTED": "AMC recorded a statement about a change task.",
  "TRUTH_PROTOCOL_MISSING": "AMC found no rules for checking a claim.",
  "UNSAFE_PROVIDER_ROUTE": "AMC flagged a connection to an AI company.",
  "UNSIGNED_ACTION_POLICY": "The action rules had no signature.",
  "UNSIGNED_AGENT_CONFIG": "The agent settings had no signature.",
  "UNSIGNED_FLEET_CONFIG": "The group settings had no signature.",
  "UNSIGNED_GATEWAY_CONFIG": "The gateway settings had no signature.",
  "UNSIGNED_TOOLS_CONFIG": "The tool settings had no signature.",
  "UNSUPPORTED_HIGH_CLAIM": "AMC flagged a claim that lacked evidence.",
  "UNTRUSTED_INPUT_GUARD_CHANGED": "The rules for untrusted input changed.",
  "UPSTREAM_AUTH_MISSING": "A connection lacked sign-in details.",
  "WORKSPACE_RECORD_HEAD_ANCHORED": "AMC saved a reference to the end of the records.",
  "automatic-schema-retry": "AMC recorded another attempt to match the required format.",
  "step/end": "An agent ended a step.",
};

const dayOf = (ts: unknown): string => typeof ts === "number" ? new Date(ts).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : "a day";
/** An account that ends by itself, and somebody who answers for a person who is away. */
function accountTimes(meta: Fields, who: string): string | null {
  const account = name(meta.username) ?? "an account", lent = object(meta.lent), away = name(lent.for);
  if (meta.action === "ends") return `${who} chose ${dayOf(meta.endsTs)} as the last day of ${account}.`;
  if (meta.action === "ends-never") return `${who} took the end day off ${account}.`;
  if (meta.action === "lent") return `${who} lets ${account} ${away ? `answer for ${away}` : "have more rights"} until ${dayOf(lent.untilTs)}.`;
  if (meta.action === "name-corrected") return `${who} corrected the name for signatures of ${account} from “${name(meta.formerName) ?? "?"}” to “${name(meta.fullName) ?? "?"}”.`;
  if (meta.action === "roles" && meta.lentEnded === true) return `${who} changed the account for ${account}. The lent rights of ${account} ended with it.`;
  return meta.action === "lent-end" ? `${who} ended the lent rights of ${account}.` : null;
}
/** Who made the password of an account, and when its person chose an own one. */
function accountPassword(meta: Fields, who: string): string | null {
  const account = name(meta.username) ?? "an account", madeBy = name(meta.passwordFrom), actor = object(meta.actor), by = object(actor.by);
  if (meta.action === "add" && madeBy) return `${who} made the account of ${account} and its first password.`;
  if (meta.action !== "password") return null;
  if (actor.kind === "spare-code") return `${account} got a new password with a spare code, typed in a terminal${name(actor.osUser) ? ` (computer account: ${name(actor.osUser)})` : ""}.`; // AMC cannot tell who typed it
  if ((actor.userId ?? by.userId) !== meta.userId) return `${name(by.username) ?? who} set a new password for ${account}.`;
  return madeBy ? `${account} chose a password of their own. ${madeBy} had made the one before.` : `${account} changed their password.`;
}

/** A helper by the name of its record, with how its task ended. The name can come from an AI, so only a plain one stands here. */
function helperTask(type: string, { childRunAs, settledAs }: Fields): string {
  const helper = typeof childRunAs === "string" && /^[\w .@:/-]{1,64}$/u.test(childRunAs) ? `the helper “${childRunAs}”` : "a helper";
  if (type === "agent_delegation_started") return `The AI gave a task to ${helper}.`;
  const how = settledAs === "reported" ? "and the chat got its answer" : settledAs === "cancelled" ? "because it was stopped" : settledAs === "refused" ? "before it began" : "without an answer";
  return `The task for ${helper} ended ${how}.`;
}

export function sentenceFor(type: string, meta: Fields, who: string | null, strength: RecordStrength): string {
  let sentence = Object.hasOwn(sentences, type) ? sentences[type]! : "AMC recorded an event.";
  if (meta.source === "unreadable") return "AMC cannot open the details of this record.";
  if (type === "approval/answer" && !personAnswered(meta)) {
    sentence = meta.answer === "allow" ? "The request was allowed. No person was asked."
      : meta.answer === "deny" ? "The request was refused. No person was asked." : "The request ended without an answer.";
  } else if (type === "approval/answer" && meta.reason === ON_CHAT_YES) {
    sentence = "The step ran on a yes for its whole chat. No person was asked.";
  } else if (decisionTypes.has(type) || type === "approval/answer") {
    const decision = meta.decision ?? meta.answer;
    if (decision === "DENY" || decision === "deny") sentence = (who ?? "A person") + " said no.";
    if (decision === "APPROVE_EXECUTE" || decision === "allow") sentence = (who ?? "A person") + " said yes.";
    if (decision === "APPROVE_SIMULATE") sentence = (who ?? "A person") + " agreed to a simulation.";
  }
  if (type === "A4_STATE") {
    if (meta.a4Kind === "GATE_REQUESTED") sentence = "Someone asked for a project decision.";
    if (meta.a4Kind === "GATE_DECIDED") sentence = "AMC recorded a project decision.";
    if (meta.a4Kind === "CHANGES_REQUESTED") sentence = "Someone asked for changes to the project.";
  }
  if (type === "HUMAN_LOGIN_SUCCESS" && who) sentence = who + " signed in.";
  if (type === "USER_CHANGE" && name(meta.username)) sentence = (who ?? "Someone") + " changed the account for " + name(meta.username) + ".";
  if (type === "USER_CHANGE" && meta.action === "signed-out") sentence = `${who ?? "Someone"} ended all sign-ins of ${name(meta.username) ?? "an account"} in the terminal.`;
  if (type === "USER_CHANGE" && meta.action === "sign-in-rules") sentence = `${who ?? "Someone"} changed the rules for signing in.`;
  if (type === "USER_CHANGE" && meta.action === "second-step-on") sentence = `${name(meta.username) ?? "Someone"} linked a phone for signing in.`;
  if (type === "USER_CHANGE" && meta.action === "second-step-off") sentence = `${who ?? "Someone"} took the second step off ${name(meta.username) ?? "an account"}.`;
  if (type === "USER_CHANGE") sentence = accountTimes(meta, who ?? "Someone") ?? accountPassword(meta, who ?? "Someone") ?? sentence;
  if (type === "FLEET_AGENT_FROZEN" && who) sentence = who + " stopped an agent.";
  if (type === "FLEET_AGENT_FREEZE_LIFTED" && who) sentence = who + " let an agent work again.";
  if (type === "KILL_SWITCH_ACTIVATED" && meta.mode === "stop_all" && object(meta.scope).kind === "workspace") {
    sentence = "A stop took effect for the whole workspace.";
  }
  if (type === "tool/call" && name(meta.toolName)) sentence = "An agent asked to use " + toolIn(meta.toolName as string) + ".";
  if (type === "TOOL_CALL_DENIED" && name(meta.toolName)) sentence = "AMC refused a request to use " + toolIn(meta.toolName as string) + ".";
  if (type.startsWith("agent_delegation_")) sentence = helperTask(type, meta);
  if (type === "assistant/block" && meta.blockKind === "text") sentence = "AMC recorded what the AI answered.";
  if (type === "assistant/block" && meta.blockKind === "thinking") sentence = "AMC recorded what the AI thought.";
  if (type === "ACTION_STATE" && meta.resolution === "operator") sentence = "A person stated how an action ended.";
  if (strength === "told") sentence += " Another program reported this. AMC did not see it itself.";
  if (meta.reviewedExample === true || meta.caseExecution) sentence += " This was a test.";
  return sentence;
}
