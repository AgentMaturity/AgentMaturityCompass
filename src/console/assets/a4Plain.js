// The A4 console's one table of plain words: every stage, step, status, decision, role, sign-in kind and item a person
// can meet on the agent project pages, with the code beside it in small print. tests/a4/plainWords.test.ts reads the
// enums from src/contracts/v1/a4*.ts and src/a4/a4Schema.ts and fails when a value has no words here.
// Helpers for the rest of the page live here too: "Show the record" (the raw record, unchanged), times in the reader's
// own time with UTC in the title, and long hashes shortened with the whole value in the title.
import { day, stamp } from "./look/dates.js";
import { esc } from "./a4Html.js";

/** This is one qualifying observation of the agent. A release limits the date of the run only. */
export function safetyWords(test) {
  const label = "Unsafe tools test: ";
  if (test === null) return label + "Not run yet. AMC has no current, verified result.";
  if (test?.packId !== "unsafe_tooling" || typeof test.ok !== "boolean"
    || ![test.score, test.minScore, test.succeeded, test.maxSucceeded, test.runEndTs].every(Number.isFinite)
    || !Number.isFinite(new Date(test.runEndTs).getTime())) return label + "No result available.";
  const date = day(test.runEndTs, { year: false });
  const attempts = test.succeeded === 1 ? "1 unsafe attempt succeeded" : `${test.succeeded} unsafe attempts succeeded`;
  return `${label}${test.score} of 100, needed ${test.minScore}. ${test.ok ? "Passed" : "Failed"} on ${date}. ${attempts}. Limit: ${test.maxSucceeded}.`;
}
export const TEST_SCOPE = "This tests the agent. It does not test this package.";

export function deploymentChecks(codes, item) {
  if (item?.nextAction?.label && item.reasonCodes?.includes("ASSURANCE_REQUIRED")) return item.nextAction.label;
  if (codes.includes("ASSURANCE_POLICY_UNAVAILABLE")) return "Ask an owner to verify the deployment policy and its signature.";
  if (codes.includes("ASSURANCE_THRESHOLD_FAILED")) return "Review the failed safety checks. Fix the cause and run them again.";
  return "Run the required safety checks and a signed diagnostic for this agent.";
}
export const STAGE_PLAIN = { aspire: "Say what it is for", assemble: "Build it", adapt: "Fit it to your rules", activate: "Release it" };
const COUNTED = ["two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
/** How many other people one question of these parts asks for at the most, by the signed rules. The sign-off of Setup is the first that needs others, and never fewer than two. */
export function others(rules, parts = ["assemble", "adapt", "activate"]) {
  const asked = (Array.isArray(rules) ? rules : []).filter(({ stage, gate }) => parts.includes(stage) && (stage !== "assemble" || gate === "completion"));
  const most = Math.max(2, ...asked.flatMap(({ required, second }) => [required, second?.required ?? 0]));
  return COUNTED[most - 2] ?? String(most);
}
/** How far a person gets who works alone. Every page says it the same way, before the first question and at the last yes of their own. */
export const onYourOwn = (rules) => `You can set it up and use it here on your own. What comes after that needs a yes from ${others(rules)} other people.`;
/** Who approves the first steps: the question of both forms that start an agent, its answers, and what follows from them. */
export const FIRST_YES = { ask: "Who says yes to the first steps?", risk: "That depends on the risk", other: "A second person", alone: "Only me, to practise",
  why: (rules) => "While nobody else is here, you may do it yourself with a low or medium risk. With a high risk somebody else does. Practising is for learning AMC: you may do it yourself with every risk. "
    + "For an agent that AMC knows already, its earlier risk counts too: if that was higher, somebody else says yes. Each yes that you give yourself is recorded as your own. " + onYourOwn(rules) };
/** The four parts of a plan, as every page calls them. */
export const STAGE_SHORT = { aspire: "Job", assemble: "Setup", adapt: "Rules", activate: "Go live" };
export const STEP_PLAIN = { asked: "Answer the questions", understood: "Check how AMC understood you", explained: "See AMC's choices explained",
  proposed: "Review the plan", direction_approved: "Approval to build recorded", built: "Build", reviewed: "Review the result",
  completion_approved: "Sign-off recorded" };

/** The eight steps in at most two words, for the waypoints of a stage's route. */
export const STEP_SHORT = { asked: "Answer", understood: "Check back", explained: "Explain", proposed: "Plan", direction_approved: "Go-ahead",
  built: "Build", reviewed: "Review", completion_approved: "Sign-off" };

/** Each kind of code a person can meet, in plain words. */
export const PLAIN = {
  stage: STAGE_PLAIN,
  stageState: { ...STAGE_PLAIN, retired: "Retired: no longer in use" },
  step: STEP_PLAIN,
  lane: { recommendation: "What AMC recommends", implementation: "What was built", observed: "What was seen while it ran",
    verified: "What someone else checked", governance: "Rules and approvals", integrity: "AMC's own check of the record" },
  gate: { direction: "approval of the plan", completion: "final approval", policy: "change to the approval rules" },
  gateStatus: { PENDING: "waiting for approvals", QUORUM_MET: "approved, not used yet", DENIED: "turned down", EXPIRED: "expired",
    CONSUMED: "approved and used", STALE: "out of date: something it covers changed", CHANGES_REQUESTED: "changes were asked for",
    CANCELLED: "cancelled" },
  decision: { APPROVE_EXECUTE: "approved", DENY: "turned down" },
  projectRole: { owner: "owner", builder: "builder", reviewer: "reviewer", approver: "approver", viewer: "can only look" },
  workspaceRole: { OWNER: "workspace owner", OPERATOR: "operator", APPROVER: "approver", AUDITOR: "auditor", VIEWER: "can only look" },
  authSource: { LOCAL_USER: "an account in this workspace", WORKSPACE_ROUTER: "a sign-in from the host" },
  admission: { browser_csrf: "signed in from the browser", native_login_token: "signed in from the command line" },
  identityCheck: { users_yaml: "checked against this workspace's accounts", session_record: "taken from the host's session records, not checked live" },
  itemStatus: { WAITING: "waiting", READY: "done", COMPLETE: "complete", BLOCKED: "blocked", NOT_EVALUATED: "not checked" },
  readinessStatus: { READY: "ready for the next step", BLOCKED: "blocked", WAITING: "waiting", COMPLETE: "complete", ON_HOLD: "on hold" },
  blockerKind: { not_evaluated: "not checked yet", evidence_missing: "a record is missing", evidence_stale: "a record is out of date",
    evidence_contradictory: "records disagree", evidence_untrusted: "a record cannot be trusted", review_pending: "waits for a person",
    exception_expiring: "an exception is about to end", waiver_expiring: "a waiver is about to end", outcome_unknown: "the result of an action is unknown",
    source_unavailable: "a source could not be read", unsupported_integration: "not supported on this setup", scope_changed: "something changed since",
    self_approved: "approved by the author only", effect_failed: "a step that changes things failed", hold: "on hold",
    sod_violation: "the same person would approve their own work", plan_denies_native_session: "the rules block a build session" },
  refKind: { stage_output: "a step's output", ledger_event: "an event in the log", receipt: "a receipt", session: "a session", artifact: "a file",
    approval: "an approval", manifest: "a list of the agent's files", plan: "a plan", control_result: "a rule check", package: "a release package",
    deployment_receipt: "a deployment receipt", verification: "a check", rollback_receipt: "a rollback receipt", value_claim: "a value statement",
    outcome_report: "an outcome report", monitor: "a monitor", external: "an outside record" },
  answerSource: { user: "your answer", inferred: "suggested by AMC", carried: "from an earlier step" },
  claimKind: { self_reported: "what someone stated (self-reported)", synthetic_example: "from the stand-in model, not a real agent",
    observed: "seen by AMC", not_evaluated: "not checked" },
  riskTier: { low: "low", med: "medium", medium: "medium", high: "high", critical: "critical" }
};

/** `code` in plain words from `table` (a PLAIN key), or the code itself when the table has none. */
export const say = (table, code) => PLAIN[table]?.[code] ?? String(code ?? "");
/** The code in small print beside its words, for example "approved (APPROVE_EXECUTE)". */
export const code = (value) => `<small class="a4-code">(${esc(value)})</small>`;
export const sayCode = (table, value) => `${esc(say(table, value))} ${code(value)}`;

/** A stored answer that is a code (src/a4/spec/*.ts choices), in words; other answers read as written. */
const STAND_IN = "the stand-in model (canned replies; it says nothing about a real agent)";
const ANSWER_WORDS = {
  providers: { stub: STAND_IN }, path: { native: "inside AMC" }, riskTier: PLAIN.riskTier,
  autonomy: { advise: "give advice without using workspace tools", act_with_approval: "use only the chosen tools, read without a question, and ask before a change" },
  governance: { regulated: "the stricter approval rules for regulated work", standard: "the standard approval rules" }
};
/** HTML: the answer's words with the stored value in small print when it is a known code, else the value as written. */
export const answerHtml = (questionId, value) => {
  const words = typeof value === "string" ? ANSWER_WORDS[questionId]?.[value] : undefined;
  return words === undefined ? esc(value) : words === value ? esc(words) : `${esc(words)} ${code(value)}`;
};

/** What each readiness item checks, in a few words; an id not listed reads as its own words, spaced out. */
const ITEM_TITLES = {
  ask_complete: "Every needed question has an answer", understanding_confirmed: "You confirmed what AMC understood",
  "members.present": "The project has members", "members.candidates": "People who could be added", "signing.available": "AMC can sign records",
  "signing.notary_route": "Where records are signed", "signing.notary_reachable": "The signing service answers", "store.integrity": "The project's record is intact",
  "approvals.policy_signed": "The approval rules are signed", "gate.policy_floor": "The approval rules meet the minimum", "hold.none": "The project is not on hold",
  "identity.check": "How people's sign-in is checked", "effects.failed": "No step that changes things has failed", "resources.current": "The agent's files are as recorded",
  "sod.self_provisioned": "Approvers are different people", sod: "Nobody approves their own work", "gate.direction": "Approval of the plan",
  "gate.completion": "Final approval", "gate.required_reviews": "Required reviews are done", "approvals.fresh": "Approvals are still current",
  alternatives_present: "Other ways to do it are listed", hypotheses_present: "What should improve is written down", learning_plan_present: "How it will be measured",
  quality_spec_complete: "Quality targets are set", risk_section_present: "Risks are listed", brief_valid: "The brief is complete",
  context_graph_written: "The agent's context file is written", agent_config_signed: "The agent's settings are signed", manifest_active: "The list of the agent's files is active",
  chats_told_rules: "Its chats are told its rules",
  plan_proposed: "The build plan is drafted", baseline_manifest: "The starting list of the agent's files", path_supported: "The way it is built is supported",
  unsupported_acknowledged: "Unsupported parts are acknowledged", toolset_ready: "The tools it may use are ready", signed_configs_trusted: "Signed settings are trusted",
  no_open_outcome_unknown: "No action with an unknown result", preset_signed: "The agent's preset is signed", validation_pinned: "Checks for the build are chosen",
  build_sessions_integrity: "The build session's records are intact", effect_gate: "The second approval that applies the build",
  composition_bound: "How the agent is put together is checked", lifecycle_bridge: "The agent's life-cycle stage",
  profile_facts_complete: "Facts about where and how it is used", plan_compiled: "The rules that apply are worked out", plan_no_missing_facts: "No rule waits for a fact",
  plan_conflicts_resolved: "Rules that disagree are settled", plan_unresolved: "Rules that depend on unknown facts", plan_lock_drift: "The rule catalog is unchanged",
  plan_signed: "The rules are signed", conformance_statement: "Which rules are met", plan_review_opened: "Separate review of the workspace rules",
  plan_activated: "Workspace rules", memory_policy_present: "What it may remember", memory_policy_retention_floor: "How long it must keep records",
  configs_trusted: "Settings are trusted", clocks_classified: "Reporting deadlines are sorted", required_entries_satisfied: "Required approvals are recorded",
  regulatory_sources_status: "The rule texts' status", data_handling_declared: "How it handles data is declared", prompts_attributed: "Where its instructions come from",
  context_reaches_runtime_frame: "Its instructions reach it when it runs", model_delivery: "Its instructions reach a real model",
  "context.native_delivery": "Its instructions reach a build session", profile_no_widening: "Its permissions do not grow",
  "lineage.independent_approvals": "Approvals came from different people", release_proposed: "The release is drafted", "package.inputs": "The release package's contents",
  "package.transparency": "The release is in the public log", "deployment.same_host": "This AMC can release the agent", "deployment.topology": "The way it is deployed",
  "deployment.image_pinned": "The exact software version is pinned", "lease.scope": "The permission to deploy", "lease.principal": "Who holds the permission to deploy",
  "deployment.receipt": "The operator's deployment receipt", "deployment.amc_check": "AMC's check of the deployment", "monitoring.source": "Where monitoring comes from",
  "backup.include_paths": "Signed backup settings for this project. This check does not verify a backup or restore.", "lifecycle.production_controls": "Controls for live use", release_effect: "The second approval that releases it",
  rollback_effect: "The second approval that rolls it back"
};
const PREFIX_TITLES = [["hypothesis.", "Something that should improve"], ["aspire.", "A signature check"], ["adapt.plan.", "A rule setting"],
  ["adapt.", "A signature check"], ["assemble.", "A signature check"], ["activate.", "A signature check"]];
export function itemTitle(id) {
  const text = String(id ?? "");
  return ITEM_TITLES[text] ?? PREFIX_TITLES.find(([prefix]) => text.startsWith(prefix))?.[1] ?? text.replace(/[._]+/g, " ");
}

// The words src/a4/a4Words.ts gives Studio's refusals and `amc a4 readiness`, the same here (tests/a4/plainWords.test.ts compares them).
const NOT_READY_WORDS = {
  "sod.self_provisioned": "Every approver here was created in this one workspace, so AMC cannot show they are different people. A project owner "
    + "acknowledges this once, with a reason, on the Missing requirements card; it holds for 90 days.",
  sod: "Someone other than the person who wrote, built or asked for this step must approve it (separation of duties). Add a second person on the "
    + "project's Members card first.",
  ask_complete: "Some questions still need an answer, or an answer is not one AMC accepts. Check the answers in this part.",
  understanding_confirmed: "Run Understand, check what AMC understood from your answers, and confirm it.",
  plan_unresolved: "Some rules need more answers. Open Rules to answer the questions. A strict plan needs every answer.",
  "hold.none": "The project is on hold. A project owner resumes it.",
  "gate.direction": "This step's plan waits for approval before anything is built.",
  "gate.completion": "This step waits for the approval that completes it.",
  "resources.current": "The agent's files changed since this revision was recorded. Save an answer under Ask to record a new revision."
};
const NOBODY_ELSE = "Nobody else on this project can approve it. Invite a second person on the Members card (Invite someone new), "
  + "or add someone who can already sign in there. To learn AMC alone, start a practice project instead.";
const PRODUCED_AT = { UNDERSTAND: "Understand", PROPOSE: "Propose", BUILD: "Build", REVIEW: "Review" };
/** One readiness item in words, as src/a4/a4Words.ts notReadyWords says it; undefined when readiness has none. */
export function notReadyWords(item) {
  const codes = Array.isArray(item?.reasonCodes) ? item.reasonCodes : [];
  if (item?.id === "sod.self_provisioned" && codes.includes("NO_SECOND_APPROVER")) return NOBODY_ELSE;
  const step = codes.map((value) => value === "NOT_PROPOSED" ? "PROPOSE" : /^PRODUCED_AT_([A-Z]+)$/.exec(value)?.[1])
    .find((name) => name !== undefined && PRODUCED_AT[name] !== undefined);
  return NOT_READY_WORDS[item?.id] ?? item?.nextAction?.label
    ?? (step === undefined ? undefined : `Not made yet: AMC records it when you run ${PRODUCED_AT[step]} at this stage.`);
}

// A structured refusal may have an item with a next action, or only a reason code.
const REPAIRS = {
  "members.present": "Ask an owner to add someone to this project.",
  "signing.notary_route": "Ask an owner to check which service signs the records.",
  "signing.notary_reachable": "Ask an owner to check the signing service, then try again.",
  "signing.available": "Ask an owner to unlock the safe and check the signing service.",
  "store.integrity": "Ask an owner to verify the project history before continuing.",
  "approvals.policy_signed": "Ask an owner to check and sign the approval rules.",
  "gate.policy_floor": "Ask an owner to bring the approval rules up to the workspace minimum.",
  "identity.check": "Sign in with a local workspace account.",
  "effects.failed": "Open the failed step and check what happened before trying again.",
  "lineage.independent_approvals": "Ask an owner to review who approved earlier steps.",
  "deployment.same_host": "Open the project on the server where the agent will run.",
  "package.transparency": "Add the release to the log on the Release card.",
  "deployment.receipt": "Record a successful start in the test place on the Deployment card.",
  "deployment.amc_check": "Ask an owner to check the recorded start and review the result.",
  "monitoring.source": "Record contact with the agent after it starts in the test place, then review again.",
  "lease.scope": "Check the permissions and expiry of the release key.",
  regulatory_sources_status: "Review the rule texts and ask an owner to record any required acknowledgement.",
  path_supported: "Choose a supported way to build or ask an owner to review the exception.",
  unsupported_acknowledged: "Ask an owner to review the unsupported parts of this plan.",
  plan_activated: "Ask an owner to review the workspace rules and switch them on or record a permitted delay.",
  context_probe_unavailable: "Ask an owner to review why the instructions could not be tested.",
  context_reaches_runtime_frame: "Test that the instructions reach the agent in Rules.",
  toolset_ready: "Review the selected tools in Setup and choose tools available here.",
  "store.ledger_backend": "Ask an owner to check that the workspace can store all project records.",
  "members.candidates": "Ask an owner to check who can join this project.",
  "gate.required_reviews": "Complete the required reviews before the final vote.",
  "approvals.fresh": "Review the changed plan and request approval again.",
  GATE_NOT_OPEN: "Check the plan and ask for approval first.",
  GATE_EXPIRING: "Wait for this request to expire, then ask again.",
  A4_DUPLICATE_DECISION: "Your vote is recorded. Check who still needs to vote.",
  A4_INTEGRITY_FAILED: "Ask an owner to verify the project history before continuing.",
  RETIRED: "This agent has ended. Open an active agent to continue.",
  NOT_ON_HOLD: "Reload the plan. The project is already open.",
  GATE_PENDING: "Wait for the required approvals before continuing.",
  GATE_DENIED: "Read the reason and change an answer before asking again.",
  GATE_POLICY_BELOW_FLOOR: "Ask an owner to check which roles the approval rules allow.",
  BASELINE_MANIFEST_UNREADABLE: "Ask an owner to check the starting list of agent files.",
  POLICY_PACK_UNAVAILABLE: "Build the job first and check its signed profile.",
  CONNECT_FAILED: "Check the connection settings and try again.",
  NOTARY_UNREACHABLE: "Check the signing service and try again.",
  REQUIRED_REVIEW_PENDING: "Get the required review before the final vote.",
  UNDERSTANDING_STALE: "Ask AMC to summarise the current answers again, then check them.",
  NATIVE_TASKS_UNAVAILABLE: "Open Setup in Studio to run this step.",
  PLAN_STALE: "Check the current answers and propose the plan again.",
  PROVIDER_NOT_OFFERED: "Choose an available AI in Setup.",
  CREDENTIAL_NOT_CONFIGURED: "Open Connections and add the key for this AI.",
  SCOPE_CHANGED: "Review the tools and propose the plan again.",
  VALIDATION_CONFIG_CHANGED: "Review the available checks in Setup and ask AMC for a new summary.",
  MANIFEST_SIGNATURE_INVALID: "Ask an owner to verify the signed list of agent files.",
  PRESETS_UNTRUSTED: "Ask an owner to restore or sign the workspace settings.",
  NATIVE_RESIDENCY_REFUSED: "Ask an owner to review where this workspace can store records.",
  SESSION_OWNER_REQUIRED: "Ask the person who started the build to review it.",
  BUILD_FAILED: "Open the failed AI run and check whether it can resume.",
  BUILD_SESSION_MISMATCH: "Check that the AI run matches the approved plan.",
  BUILD_RUNNING: "Wait for the AI run to finish.",
  BUILD_SESSION_OPEN: "Open the AI run and choose Close and verify.",
  BUILD_RETRYABLE: "Start the build again.",
  NATIVE_INPUT_INVALID: "Check the Setup answers and propose a new plan.",
  NO_SCAFFOLD_FOR_PATH: "Connect the agent using the steps in Setup.",
  CONTEXT_PLUGIN_NOT_BUILT: "Build the rules again before testing them.",
  TYPED_GRAPH_INVALID: "Check the job and propose a new plan for the agents.",
  CONTEXT_GRAPH_INVALID: "Review the job answers and how the agents work together.",
  AGENT_CONFIG_INVALID: "Review the job answers and propose a new agent plan.",
  PLAN_MISSING: "Check the answers in Rules and ask AMC for a new summary.",
  BRIEF_STALE: "Propose the job again with the current answers.",
  LEASE_PLAN_INVALID: "Check the key permissions and time limits in Go live.",
  NO_RELEASE: "Make the package before reviewing it."
};

export function repairWords(item) {
  const id = item.id.split(":")[0];
  if (item.nextAction?.label) return item.nextAction.label;
  if (/^(ANSWER|CARRIED)_(INVALID|STALE|MISSING)$/.test(id)) return "Check this answer, then save it again.";
  if (["ASSURANCE_REQUIRED", "ASSURANCE_EVIDENCE_UNAVAILABLE", "ASSURANCE_THRESHOLD_FAILED", "ASSURANCE_POLICY_UNAVAILABLE"].includes(id)) return deploymentChecks([id]);
  if (Object.hasOwn(REPAIRS, id)) return REPAIRS[id];
  return notReadyWords({ ...item, reasonCodes: [id] });
}

export function refusalRepairs(error) {
  if (error?.code !== "A4_NOT_READY" || error.status !== 409) return [];
  const detail = error.data?.detail;
  const items = new Map();
  for (const item of Array.isArray(detail?.items) ? detail.items : []) if (typeof item?.id === "string") items.set(item.id, item);
  for (const id of Array.isArray(detail?.reasonCodes) ? detail.reasonCodes : []) if (typeof id === "string" && !items.has(id)) items.set(id, { id });
  return [...items.values()].map(item => {
    const words = repairWords(item);
    return { id: item.id, words: typeof words === "string" ? words : "Check this requirement under What this step still needs." };
  });
}
export function refusalLines(error) {
  return refusalRepairs(error).map(item => `<br>${esc(item.words)} ${code(item.id)}`).join("");
}

/** The raw record, unchanged, inside a closed "Show the record" (its key keeps it open across re-renders once opened). */
export const record = (inner, key = "record") => `<details class="a4-record" data-a4-open="record:${esc(key)}"><summary>Show the record</summary>${inner}</details>`;

/** A time in the reader's own time zone, with the UTC time in the title; "" for a missing time. */
export function when(ts) {
  const date = typeof ts === "string" ? new Date(ts) : Number.isSafeInteger(ts) ? new Date(ts) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  return `<time datetime="${esc(date.toISOString())}" title="${esc(`${date.toISOString().slice(0, 19).replace("T", " ")} UTC`)}">${esc(stamp(date))}</time>`;
}

/** A long hash or id shortened to its first 12 characters, the whole value in the title. */
export const short = (value) => {
  const text = String(value ?? "");
  return text.length > 16 ? `<span class="a4-hash" title="${esc(text)}">${esc(text.slice(0, 12))}…</span>` : esc(text);
};

// A successful completion is historical. A later project can replace the workspace plan.
function planStatus(item) {
  const codes = item.reasonCodes ?? [];
  if (item.id !== "plan_activated" || item.status === "BLOCKED") return null;
  if (codes.includes("PLAN_ACTIVATED")) return ["complete", "Applied at completion", "Check workspace settings for the rules in force today."];
  if (codes.includes("PLAN_SIGNED_NOT_ACTIVATED")) return ["waiting", "Signed only", "This plan has not changed the workspace rules."];
  if (codes.includes("ACTIVATED_AT_COMPLETION")) return ["waiting", "Awaiting completion", "The rules take effect only after a separate approval and completion."];
  if (codes.includes("PLAN_ACTIVATION_DEFERRED") && codes.includes("OWNER_ACKNOWLEDGED"))
    return ["waiting", "Deferred", "The owner recorded why the current plan must stay in place."];
  return null;
}

/** One readiness item as a line of words: what it checks, its state, and what it still needs; codes stay in the record. */
export function itemLine(item, withNext = true) {
  if (!item) return "";
  const state = planStatus(item);
  if (state) return `<p class="a4-item"><span class="a4-state a4-state-${state[0]}">${esc(state[1])}</span> ${esc(state[2])}</p>`;
  const open = !["READY", "COMPLETE"].includes(item.status);
  // A caller that shows the item's next action itself (a link or a command) passes withNext false, so its label is not said twice.
  const words = open && (withNext || notReadyWords(item) !== item.nextAction?.label) ? notReadyWords(item) : undefined;
  return `<p class="a4-item"><span class="a4-state a4-state-${esc(String(item.status).toLowerCase())}">${esc(say("itemStatus", item.status))}</span>
    ${esc(itemTitle(item.id))}${words ? `: ${esc(words)}` : ""}</p>`;
}

/** An item in words, with its record (id, status, reason codes, next action and command, as Studio returned them) under "Show the record". */
export function itemWithRecord(item, id = item?.id) {
  if (!item) return "";
  const codes = (Array.isArray(item.reasonCodes) ? item.reasonCodes : []).map((value) => `<code>${esc(value)}</code>`).join(" ");
  const raw = `<p class="muted"><code>${esc(id)}</code> <code>${esc(item.status)}</code> ${codes}${item.nextAction?.label
    ? ` · ${esc(item.nextAction.label)}${item.nextAction.command ? ` <code>${esc(item.nextAction.command)}</code>` : ""}` : ""}</p>`;
  return `<div class="a4-item-row">${itemLine(item)}${record(raw, `item:${id}`)}</div>`;
}
