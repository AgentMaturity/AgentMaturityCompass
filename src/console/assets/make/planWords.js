// What the page of a plan says at every point of its way: one headline, one box, one press. The order in which things
// are looked at is nextMove's (a4Start.js). This file only finds the words, from what the server says. Unknown is said.
import { itemTitle } from "../a4Plain.js";
import { retryMove } from "../a4PlanStep.js";
import { answerText } from "../a4View.js";
import { FIELDS, isStrict } from "./answers.js";
import { listed } from "./needs.js";

export const QUARTERS = { aspire: "Job", assemble: "Setup", adapt: "Rules", activate: "Go live" };
const AFTER = { aspire: "assemble", assemble: "adapt", adapt: "activate" };
const list = (value) => (Array.isArray(value) ? value : []);
export const codesOf = (readiness, id) => list(list(readiness?.items).find((item) => item.id === id)?.reasonCodes);
const after = (codes, prefix) => codes.filter((code) => String(code).startsWith(prefix)).map((code) => String(code).slice(prefix.length));
export const day = (ts) => new Date(ts).toLocaleString("en-GB", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

/** The question that is open at this step: about the plan, or the sign-off. Joined with its votes. */
export function openGate(ctx) {
  const kind = { proposed: "direction", reviewed: "completion" }[ctx.project.step];
  const seen = kind && ctx.stage === ctx.project.stage && ctx.readiness?.gates?.[kind];
  return seen ? { ...list(ctx.gates).find((row) => row.gateId === seen.gateId), ...seen, kind } : null;
}
const isMine = ({ me }, gate) => list(gate?.excludedKeys).some((key) => String(key).endsWith(`:${me?.userId}`));
export const askedByMe = ({ me }, gate) => Boolean(me?.userId) && String(gate?.requestedByKey).endsWith(`:${me.userId}`);
/** Who saved the version that is shown, and when. The version itself does not say it, only the list of versions does. */
export const savedAs = ({ revisions, stageRevision }) => list(revisions).find((row) => row.revisionNo === stageRevision?.revisionNo);
export const iWrote = (ctx) => Boolean(ctx.me?.userId) && String(savedAs(ctx)?.createdByKey).endsWith(`:${ctx.me.userId}`);
export const nameOf = (ctx, key) => [...list(ctx.project.members), ...list(ctx.members?.candidates)].find((row) => row.principalKey === key)?.username;

/** Everybody whose place in this plan is to say yes, without the person who looks at it. Whether the workspace lets each of
 * them, only the server knows: it says how many (nextGate.eligible). */
export const voters = ({ project, me }) => [...new Set(list(project.members).filter((row) => list(row.projectRoles ?? row.roles).some((role) => role === "approver" || role === "owner")
  && row.username !== me?.username && row.username).map((row) => row.username))];

/** May this person check what AMC understood? Then the page asks about the three things that decide what follows. */
export const checksOpen = (ctx) => ctx.stage === "aspire" && ctx.project.stage === "aspire" && ctx.project.step === "asked" && !ctx.project.hold && Boolean(ctx.reflection || ctx.understandingCurrent)
  && codesOf(ctx.readiness, "ask_complete").every((code) => !/^(ANSWER_MISSING|ANSWER_INVALID|ANSWER_STALE):/.test(code)) && ctx.allowed?.understand?.allowed === true;
/** One answer in words: a list without its brackets, and everything with a structure as a4View shows it. */
export const answerWords = (row) => (Array.isArray(row.value) && row.value.every((value) => typeof value !== "object") ? row.value.join(", ") || "none" : answerText([row], row.questionId));
export const answerOf = (ctx, id) => list(ctx.answers).find((row) => row.questionId === id)?.value;

const ASK_YES = ["confirm", "explain", "propose", "request-direction"];
/** Presses that belong together: one press of a person, one signed record after the other. */
export const CHAINS = { confirm: ASK_YES, explain: ASK_YES, propose: ASK_YES, "request-direction": ASK_YES, review: ["review", "request-completion"], "request-completion": ["request-completion"] };

/** What the one button of the page says, and which records it makes. null: keep the button that a4.js offers. */
export function pressOf(ctx, move) {
  const press = move.act?.press, stage = ctx.stage;
  if (press === "understand" && !ctx.stageRevision) return { label: "Take over what AMC knows", chain: ["understand"] };
  if (press === "understand") return { label: "Show me what AMC understood", chain: ["understand"] };
  if (ASK_YES.includes(press)) return { label: "Ask for approval", chain: ASK_YES };
  if (press === "complete" && ctx.project.step === "proposed") return stage === "assemble" ? { label: "Go on to the build", chain: ["complete"] } : { label: "Carry out the plan", chain: ["complete", "build"] };
  if (press === "build") return { label: stage === "assemble" ? "Start the AI run" : "Carry out the plan", chain: ["build"] };
  if (press === "probe") return { label: "Test that the text arrives", chain: ["probe"] };
  if (press === "review" || press === "request-completion") return { label: "Ask for the sign-off", chain: CHAINS[press] };
  return null;
}

const QUIET = {
  retired: () => ["This agent has ended.", "You can still read its records."],
  away: ({ stage, project }) => [`This is ${QUARTERS[stage]}.`, `The agent now stands at ${QUARTERS[project.stage]}.`],
  hold: ({ project }) => ["This agent is paused.", project.holdReason || "An owner can start it again."]
};
const PENDING = (ctx, gate) => {
  const own = isMine(ctx, gate), refusals = list(ctx.allowed?.decide?.reasonCodes), alone = ctx.readiness?.selfApprovalAllowed === true && gate.required <= 1;
  if (refusals.includes("A4_DUPLICATE_DECISION")) return ["You have answered.", "Now the others decide."];
  if (own && !alone) return [gate.kind !== "direction" ? "The sign-off is asked for." : askedByMe(ctx, gate) ? "You asked for approval." : "You worked on this plan.", "Someone else decides next."];
  if (ctx.allowed?.decide?.allowed !== true) return ["This plan waits for an answer.", "You do not have to do anything."];
  return ["It is your turn.", gate.kind === "direction" ? "Is this plan right?" : "Is the work right?"];
};
const CLOSED = {
  DENIED: ["Somebody said no.", "Change an answer to make a new plan."], CHANGES_REQUESTED: ["Somebody wants a change.", "Read the reason first."],
  EXPIRED: ["The time to answer is over.", "Ask again."], STALE: ["The plan has changed.", "So the question must be asked again."], CANCELLED: ["The question was taken back.", "You can ask again."]
};

function atStep(ctx, move) {
  const { project, stage } = ctx, gate = openGate(ctx), last = lastClosed(ctx);
  switch (project.step) {
    case "asked": return !ctx.stageRevision && move.act?.press === "understand" ? [`${QUARTERS[stage]} comes next.`, "Start with what AMC knows."] : checksOpen(ctx) ? ["This is how AMC understood you.", "Is it right?"]
      : move.act?.press === "understand" ? ["You have answered everything.", "Now see what AMC understood."] : gapsOf(ctx).length ? [`${QUARTERS[stage]} starts with questions.`, "Some answers are still missing."] : ["The questions are answered.", "Now somebody checks the answers."];
    case "understood": case "explained": return ["AMC understood you.", "Now somebody else reads it."];
    case "proposed": case "reviewed":
      if (gate?.status === "PENDING") return PENDING(ctx, gate);
      if (gate?.status === "QUORUM_MET") return project.step === "proposed" ? ["They said yes to the plan.", "Now carry it out."] : move.effect || stage === "assemble" && move.act?.press !== "complete"
        ? ["The work is signed off.", "It needs one more yes."] : ["The work is signed off.", `Now finish ${QUARTERS[stage]}.`];
      if (last) return CLOSED[last.status];
      if (move.also) return ["The plan is ready.", "AMC needs one more word from you."];
      return project.step === "proposed" ? ["The plan is ready.", "Now somebody else reads it."] : ["The work is checked.", "Now other people sign it off."];
    case "direction_approved": return ["The plan is agreed.", "Now carry it out."];
    case "built": return move.act?.press === "review" || move.act?.press === "probe" ? ["AMC has written it.", "Look at it once more."] : ["The AI run is open.", "Close it before you go on."];
    default: return [`${QUARTERS[stage]} is done.`, stage === "activate" ? "The live key is made." : `${QUARTERS[AFTER[stage]]} comes next.`];
  }
}
/** Answers that the server misses, does not take, or asks again. */
const gapsOf = (ctx) => codesOf(ctx.readiness, "ask_complete").filter((code) => /^(ANSWER_|CARRIED_)/.test(code));
/** The last question of this step when it was answered with no, with a wish, or not in time. */
export function lastClosed({ project, stage, gates }) {
  const kind = { proposed: "direction", reviewed: "completion" }[project.step];
  const row = list(gates).filter((gate) => gate.gate === kind && (gate.stage ?? stage) === stage).at(-1);
  return row && Object.hasOwn(CLOSED, row.status) ? row : null;
}
/** Switching the rules on failed, and the agent stands at the next part already. The way to try again is still on this part. */
export const tryAgain = (ctx) => ctx.stage !== ctx.project.stage && ctx.project.stage !== "retired" && !ctx.project.hold ? retryMove(ctx) : null;
/** The two lines at the top. */
export function headline(ctx, move) {
  if (ctx.project.stage === "retired") return QUIET.retired();
  if (tryAgain(ctx)) return ["The plan is signed off.", "Its rules are not switched on yet."];
  if (ctx.stage !== ctx.project.stage) return QUIET.away(ctx);
  if (ctx.project.hold) return QUIET.hold(ctx);
  return atStep(ctx, move);
}

const yes = (count) => (count === 1 ? "One yes is enough." : `${count} different people must say yes.`);
/** What happens after the press, in the words of a person. "" when a4.js says it better (nextMove's own sentence). */
export function boxText(ctx, move) {
  const { project, stage, readiness } = ctx, gate = openGate(ctx), press = move.act?.press;
  if (gate?.status === "PENDING") return [Number.isSafeInteger(gate.required) && `${gate.approvals ?? 0} of ${gate.required} said yes.`,
    gate.expiresTs && `The request ends on ${day(gate.expiresTs)}.`, "A change ends the request, and you ask again."].filter(Boolean).join(" ");
  if (ASK_YES.includes(press)) return askText(ctx, readiness?.nextGate);
  if (press === "review" || press === "request-completion") return `${stage === "activate" ? "AMC checks the pack and what is written down about the test place." : "AMC checks once more what it wrote."} ${readiness?.nextGate?.required ? yes(readiness.nextGate.required) : ""} Nobody signs off their own work.`;
  if (press === "understand" && !ctx.stageRevision) return "AMC brings over what you answered before. Then it asks what is new in this part.";
  if (project.step === "asked" && !gapsOf(ctx).length && ctx.allowed?.understand?.allowed === false) return "Nothing is needed from you now. An owner or a builder of this agent checks what AMC understood, and then asks for approval.";
  if (press === "complete" && project.step === "proposed" || press === "build") return CARRY[stage] + (stage === "assemble" ? withTools(ctx) : "");
  if (move.act?.label === "Answer the first question") return `${missing(ctx).ids.length} questions of this part still need an answer. They stand below. Then press Save answers.`;
  if (press === "probe") return "AMC sends one short message to a stand-in and looks whether the text of these rules arrives. It costs nothing, and it says nothing about a real AI.";
  if (press === "complete" && stage === "adapt" && codesOf(readiness, "plan_activated").includes("ACTIVATED_AT_COMPLETION")) return "This press switches the rules on. They then count for every agent in this workspace.";
  return "";
}
const withTools = ({ stageRevision }) => (stageRevision?.spec?.session?.tools === "none" ? " It only gives advice and uses no tool." : " It asks before it uses a tool, and other people answer in Approvals.");
const CARRY = {
  aspire: "AMC writes the job down as the plan says. Nothing runs, and nothing goes live.",
  assemble: "This starts the AI that the plan names, and an AI company can charge for it.",
  adapt: "AMC writes these rules down for this agent. Nothing goes live. The rules in force stay until other people have signed off."
};
/** Names only when the server counts as many people as there are names. */
function whoCan(names, count) {
  if (!names.length) return "Nobody else belongs to this agent yet.";
  if (count === names.length) return `${listed(names.length > 3 ? [...names.slice(0, 3), `${names.length - 3} more`] : names, "or")} can decide.`;
  return Number.isSafeInteger(count) ? `${count === 1 ? "One person" : `${count || "None"} of the people`} of this plan can decide now.` : "";
}
function askText(ctx, next) {
  if (ctx.readiness?.selfApprovalAllowed === true) return "You are the only person here, so you may approve it yourself. The record shows that.";
  return ["Somebody else must read it.", next?.required && yes(next.required), whoCan(voters(ctx), next?.eligible)].filter(Boolean).join(" ");
}

/* ---- the three checks of a job ---- */

const PLACES = { US: "the United States", "US-CA": "California", "US-CO": "Colorado", "US-NYC": "New York City", "US-NY": "New York", "US-TX": "Texas", "US-IL": "Illinois", EU: "the European Union", IN: "India", INT: "more than one country" };
export const placeName = (id) => PLACES[id] ?? id;
export const RISK_WORDS = { low: "low", med: "medium", high: "high", critical: "very high" };
/** The marked words of the paper: what each says, and whether AMC misses it. */
export function marks(ctx) {
  const risk = answerOf(ctx, "riskTier"), lands = list(answerOf(ctx, "markets")), strict = isStrict(risk);
  return [{ words: RISK_WORDS[risk] ?? "not named", gap: !risk }, { words: strict ? "strict" : "simple", gap: false },
    { words: lands.length ? listed(lands.map(placeName)) : "a country you have not named", gap: !lands.length }];
}
/** Answers that hang on each other go out together: the server asks again about the second when only the first is new. */
export function riskAnswers(risk) {
  return [{ questionId: "riskTier", value: risk }, { questionId: "governance", value: isStrict(risk) ? "regulated" : "standard" }];
}
export function landAnswers(ctx, lands) {
  return [{ questionId: "markets", value: lands.length ? lands : null }, { questionId: "stations", value: answerOf(ctx, "stations") }, { questionId: "governance", value: answerOf(ctx, "governance") }]
    .filter(({ questionId, value }) => questionId === "markets" || value !== undefined);
}
/** Which of the five questions of the brief are open? Only when all that is missing stands there, the way leads there. */
const IN_BRIEF = { agent: 1, problem: 1, goals: 1, audience: 1, constraints: 1, forbiddenActions: 1, successMetrics: 1 };
export function missing(ctx) {
  const ids = after(codesOf(ctx.readiness, "ask_complete"), "ANSWER_MISSING:");
  return { ids, brief: ctx.stage === "aspire" && ids.length > 0 && ids.every((id) => Object.hasOwn(IN_BRIEF, id)) };
}
export const fieldOf = (ctx) => list(answerOf(ctx, "stations")).map((id) => FIELDS.find(([field]) => field === id)?.[1] ?? id);
/** Items that stop this step, as short names. */
export const stops = (readiness) => list(readiness?.items).filter((item) => item.mandatory && item.status === "BLOCKED").map((item) => itemTitle(item.id));
