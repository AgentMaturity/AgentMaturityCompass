// What the page of a plan says at every point of its way: one headline, one box, one press. The order in which things
// are looked at is nextMove's (a4Start.js). This file only finds the words, from what the server says. Unknown is said.
import { clock, day as date } from "../look/dates.js";
import { STAGE_SHORT as QUARTERS, itemTitle } from "../a4Plain.js";
import { filesChanged, missingText } from "./partQuestions.js";
import { retryMove } from "../a4PlanStep.js";
import { answerSummary, choiceLabel, inRow, labelFor } from "../a4Choices.js";
import { answerText } from "../a4View.js";
import { FIELDS, fieldName, isStrict } from "./answers.js";
import { aiWords, listed } from "./needs.js";
import { onThisComputer } from "../chat/ais.js";

export { QUARTERS };
const AFTER = { aspire: "assemble", assemble: "adapt", adapt: "activate" };
const list = (value) => (Array.isArray(value) ? value : []);
export const codesOf = (readiness, id) => list(list(readiness?.items).find((item) => item.id === id)?.reasonCodes);
const after = (codes, prefix) => codes.filter((code) => String(code).startsWith(prefix)).map((code) => String(code).slice(prefix.length));
export const day = (ts) => `${date(ts, { year: false })} at ${clock(ts)}`;

/** The question that is open at this step: about the plan, or the sign-off. Joined with its votes. */
export function openGate(ctx) {
  const kind = { proposed: "direction", reviewed: "completion" }[ctx.project.step];
  const seen = kind && ctx.stage === ctx.project.stage && ctx.readiness?.gates?.[kind];
  return seen ? { ...list(ctx.gates).find((row) => row.gateId === seen.gateId), ...seen, kind } : null;
}
const isMine = ({ me }, gate) => list(gate?.excludedKeys).some((key) => String(key).endsWith(`:${me?.userId}`));
/** The person who looks said yes to this question, alone or with others. */
const saidYes = ({ me }, gate) => Boolean(me?.username) && list(gate?.decisions).some(({ username, decision }) => username === me.username && String(decision).startsWith("APPROVE"));
export const askedByMe = ({ me }, gate) => Boolean(me?.userId) && String(gate?.requestedByKey).endsWith(`:${me.userId}`);
/** Who saved the version that is shown, and when. The version itself does not say it, only the list of versions does. */
export const savedAs = ({ revisions, stageRevision }) => list(revisions).find((row) => row.revisionNo === stageRevision?.revisionNo);
export const iWrote = (ctx) => Boolean(ctx.me?.userId) && String(savedAs(ctx)?.createdByKey).endsWith(`:${ctx.me.userId}`);
export const nameOf = (ctx, key) => [...list(ctx.project.members), ...list(ctx.members?.candidates)].find((row) => row.principalKey === key)?.username;

// Names are a viewer-specific answer. Never reconstruct a hidden list from project members.
function deciders(ctx) {
  const { deciders: row } = ctx.readiness ?? {};
  const gate = openGate(ctx), pending = gate?.status === "PENDING";
  const kind = pending ? gate.kind : ctx.project.step === "reviewed" || ctx.project.step === "built" ? "completion" : "direction";
  return ctx.project.stage === ctx.stage && row?.gate === kind && row.gateId === (pending ? gate.gateId : null) ? row : null;
}

export function voters(ctx, subject = false) {
  const row = deciders(ctx), people = list(row?.people), me = ctx.me?.username;
  if (row?.count !== people.length) return [];
  if (subject && people.includes(me)) return ["You", ...people.filter(name => name !== me)];
  return people.map(name => name === me ? "you" : name);
}

/** May this person check what AMC understood? Then the page asks about the three things that decide what follows. */
export const checksOpen = (ctx) => ctx.stage === "aspire" && ctx.project.stage === "aspire" && ctx.project.step === "asked" && !ctx.project.hold && Boolean(ctx.reflection || ctx.understandingCurrent)
  && codesOf(ctx.readiness, "ask_complete").every((code) => !/^(ANSWER_MISSING|ANSWER_INVALID|ANSWER_STALE):/.test(code)) && ctx.allowed?.understand?.allowed === true;
/** Answers that the file keeps as a short sign. The page says them as a person does. */
const first = (words) => words.charAt(0).toUpperCase() + words.slice(1);
const tongue = (code) => (/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(code) ? new Intl.DisplayNames(["en"], { type: "language" }).of(code) : code);
const lands = (value) => first(list(value).map(placeName).join(", "));
const SPOKEN = {
  riskTier: (value) => first(RISK_WORDS[value] ?? value),
  languages: (value) => list(value).map(tongue).join(", "),
  markets: lands,
  jurisdictions: lands,
  stations: (value) => list(value).map(fieldName).join(", "),
  autonomy: labelFor,
  path: labelFor,
  tools: (value) => list(value).map((name) => choiceLabel("tools", name, true)).join(", "),
  providers: aiWords
};
/** One answer in words: a choice by its name, a list without its brackets, and everything with a structure as a4View shows it. */
export function answerWords(row, ctx = {}) {
  if (row.value != null && Object.hasOwn(SPOKEN, row.questionId)) return SPOKEN[row.questionId](row.value) || "none";
  if (list(ctx.questions).some(({ id }) => id === row.questionId)) return answerSummary({ ...ctx, answers: list(ctx.answers) }, row) || "none";
  return Array.isArray(row.value) && row.value.every((value) => typeof value !== "object") ? inRow(row.value.map(String)) || "none" : answerText([row], row.questionId);
}
export const answerOf = (ctx, id) => list(ctx.answers).find((row) => row.questionId === id)?.value;
export const UNWRITTEN = ["asked", "understood", "explained"];
/** May the only person here say yes to their own plan? The server counts a job as strict until its plan is written, because it does not
 *  know the risk before. Until then the answers of the person say it, also when they make an earlier plan strict. For an agent that AMC
 *  knew before (agentKnown), its earlier risk counts too, and only the written plan says who approves it. */
export function mayAlone(ctx) {
  const { project, readiness, stageRevision, options } = ctx, risk = answerOf(ctx, "riskTier"), unwritten = UNWRITTEN.includes(project.step);
  if (unwritten && (ctx.agentKnown || isStrict(risk) && project.practiceActive !== true)) return false;
  return readiness?.selfApprovalAllowed === true || unwritten && !stageRevision?.spec?.brief && ["low", "med"].includes(risk)
    && list(project.members).length < 2 && options?.workspace?.start?.practiceAvailable === true;
}
/** Had this agent files of its own when its answers were saved? `read` gets their record. It is asked only where the page would say that the
 *  person may approve alone. What cannot be read counts as yes. */
export async function knownBefore(ctx, read) {
  const { project, stage, stageRevision } = ctx;
  if (stage !== "aspire" || project.stage !== stage || !UNWRITTEN.includes(project.step) || !stageRevision || !mayAlone(ctx)) return false;
  const files = (await read(`/revisions/${stageRevision.revisionNo}`))?.resourceDigests?.brief;
  return files?.agentConfigSha256 !== null || files.contextGraphSha256 !== null;
}
export const KNOWN = "If AMC knew this agent before, its earlier risk counts too. The plan will say whether you may approve it yourself.";
/** The head of the page before the plan is written: who approves it. */
export const whoReads = (ctx) => (mayAlone(ctx) ? "You may approve it yourself." : ctx.agentKnown ? "The plan will say who approves it." : "Somebody else has to say yes.");
/** No question is out yet, so nobody reads the plan: who has not been asked, by name where the server gives the names. */
function notAsked(ctx) {
  const names = voters(ctx, true);
  return names.length ? `${listed(names)} ${names.length > 1 || names[0] === "You" ? "have" : "has"} not been asked yet.` : "Nobody has been asked yet.";
}

const ASK_YES = ["confirm", "explain", "propose", "request-direction"];
/** Presses that belong together: one press of a person, one signed record after the other. */
export const CHAINS = { confirm: ASK_YES, explain: ASK_YES, propose: ASK_YES, "request-direction": ASK_YES, review: ["review", "request-completion"], "request-completion": ["request-completion"] };

/** What the one button of the page says, and which records it makes. null: keep the button that a4.js offers. */
export function pressOf(ctx, move) {
  const press = move.act?.press, stage = ctx.stage;
  if (press === "understand" && !ctx.stageRevision) return { label: "Take over what AMC knows", chain: ["understand"] };
  if (press === "understand") return { label: stage === "aspire" ? "Show me what AMC understood" : "Write the plan", chain: ["understand"] };
  if (ASK_YES.includes(press)) return { label: "Ask for approval", chain: ASK_YES };
  if (press === "complete" && ctx.project.step === "proposed") return stage === "assemble" ? { label: "Go on to the build", chain: ["complete"] } : { label: "Carry out the plan", chain: ["complete", "build"] };
  if (press === "build") return { label: stage === "assemble" ? "Start the AI run" : "Carry out the plan", chain: ["build"] };
  if (press === "open-effect" && secondAsk(ctx, move)) return { label: "Ask them once more", chain: ["open-effect"] };
  if (press === "probe") return { label: "Test that the text arrives", chain: ["probe"] };
  if (press === "review" || press === "request-completion") return { label: "Ask for the sign-off", chain: CHAINS[press] };
  return null;
}

/** Setup and Rules ask the same people twice: first about the work, then about using it. Which side of the second question is this? */
export function secondAsk({ stage }, move) {
  if (!move.effect || !["assemble", "adapt"].includes(stage)) return null;
  if (move.act?.press === "open-effect") return "ask";
  return move.decided ? "done" : move.act?.focus?.endsWith('[name="engine-reason"]') ? "vote" : "wait";
}
const USES = { assemble: "puts the setup in place", adapt: "switches these rules on, for every agent in this workspace" };
const ENDED = { DENIED: "Somebody said no. ", EXPIRED: "The time to answer was over. ", CANCELLED: "The question was taken back. " };
function secondText({ project, stage }, move) {
  const minutes = list(project.gateRules).find((row) => row.stage === stage && row.gate === "completion")?.second?.minutes;
  const time = minutes ? ` They have ${minutes} minutes for it` : "";
  switch (secondAsk({ stage }, move)) {
    case "ask": return `${ENDED[move.ended] ?? ""}The same people say yes once more. That yes ${USES[stage]}.${time && `${time}, so tell them first.`}`;
    case "vote": return `This yes ${USES[stage]}. The yes before it was for the work, and does not count here.`;
    case "done": return "Now the others decide.";
    default: return `This yes ${USES[stage]}. The yes before it does not count for it.${time && `${time}.`}`;
  }
}

/** The AI run of Setup, between the press that starts it and the check of its result. */
const RUN = {
  running: { lead: ["The AI is working.", "This page goes on when it stops."], title: "It takes a moment", text: "The AI tries the first task now. You can watch it." },
  open: { lead: ["The AI has finished.", "Read it, then close it."], title: "Is this good enough?", text: "Read what the AI wrote. Then close the run, and AMC checks its record. A closed run cannot go on." },
  theirs: { lead: ["The AI run is open.", "Its owner closes it."], title: "Somebody else is next" }
};
export function runWords({ session }) {
  const words = session && RUN[session.state];
  if (!words || session.state !== "theirs") return words ?? null;
  return { ...words, text: `Only ${session.owner ?? "the person who started it"} can read this run. They close it, and then the work is checked.` };
}

const QUIET = {
  retired: () => ["This agent has ended.", "You can still read its records."],
  away: ({ stage, project }) => [`This is ${QUARTERS[stage]}.`, `The agent now stands at ${QUARTERS[project.stage]}.`],
  hold: ({ project }) => ["This agent is paused.", project.holdReason || "An owner can start it again."]
};
const decidesAlone = (ctx, gate) => ctx.readiness?.selfApprovalAllowed === true && gate.required <= 1;
/** The only person here decides, and something holds the answer back: a locked safe, or a request that is about to end. */
export const heldBack = (ctx, gate) => gate?.status === "PENDING" && decidesAlone(ctx, gate) && ctx.allowed?.decide?.allowed !== true;
const PENDING = (ctx, gate) => {
  const own = isMine(ctx, gate), refusals = list(ctx.allowed?.decide?.reasonCodes);
  if (refusals.includes("A4_DUPLICATE_DECISION")) return ["You have answered.", "Now the others decide."];
  if (heldBack(ctx, gate)) return ["Your answer is asked for.", "You cannot give it yet."];
  if (own && !decidesAlone(ctx, gate)) return [gate.kind !== "direction" ? "The sign-off is asked for." : askedByMe(ctx, gate) ? "You asked for approval." : "You worked on this plan.", deciders(ctx)?.count === 0 ? "Nobody can decide it yet." : "Someone else decides next."];
  if (ctx.allowed?.decide?.allowed !== true) return ["This plan waits for an answer.", "You do not have to do anything."];
  return ["It is your turn.", gate.kind === "direction" ? "Is this plan right?" : "Is the work right?"];
};
const CLOSED = {
  DENIED: ["The answer was no.", "Change an answer to make a new plan."], CHANGES_REQUESTED: ["A change was asked for.", "Read the reason first."],
  EXPIRED: ["The time to answer is over.", "Ask again."], STALE: ["The plan has changed.", "So the question must be asked again."], CANCELLED: ["The question was taken back.", "You can ask again."]
};

function atStep(ctx, move) {
  const { project, stage } = ctx, gate = openGate(ctx), last = lastClosed(ctx), theirs = move.waits && !move.act?.press;
  if (move.end) return ["Your agent is set up.", "You can use it here."];
  switch (project.step) {
    case "asked": return !ctx.stageRevision && move.act?.press === "understand" ? [`${QUARTERS[stage]} comes next.`, "Start with what AMC knows."] : checksOpen(ctx) ? ["This is how AMC understood you.", "Is it right?"]
      : move.act?.press === "understand" ? ["You have answered everything.", "Now see what AMC understood."] : gapsOf(ctx).length ? [`${QUARTERS[stage]} starts with questions.`, "Some answers are still missing."] : ["The questions are answered.", mayAlone(ctx) ? "Read them once more." : "Now somebody checks the answers."];
    case "understood": case "explained": return ["AMC understood you.", whoReads(ctx)];
    case "proposed": case "reviewed":
      if (gate?.status === "PENDING") return PENDING(ctx, gate);
      if (gate?.status === "QUORUM_MET") return project.step === "proposed" ? [`${mayAlone(ctx) || saidYes(ctx, gate) ? "You" : "They"} said yes to the plan.`, theirs ? "Its maker goes on." : "Now carry it out."] : move.effect || stage === "assemble" && move.act?.press !== "complete"
        ? ["The work is signed off.", "It needs one more yes."] : ["The work is signed off.", theirs ? "Its maker goes on." : `Now finish ${QUARTERS[stage]}.`];
      if (last) return CLOSED[last.status];
      if (move.open) return ["The plan is nearly ready.", move.open === 1 ? "AMC asks one more thing." : `AMC asks ${move.open} more things.`];
      if (move.also) return ["The plan is ready.", "AMC needs one more word from you."];
      return project.step === "proposed" ? ["The plan is ready.", mayAlone(ctx) ? "You may approve it yourself." : notAsked(ctx)] : ["The work is checked.", mayAlone(ctx) && ctx.readiness?.nextGate?.required === 1 ? "You may sign it off yourself." : notAsked(ctx)];
    case "direction_approved": return ["The plan is agreed.", "Now carry it out."];
    case "built": return runWords(move)?.lead ?? (move.act?.press === "review" || move.act?.press === "probe" ? ["AMC has written it.", "Look at it once more."] : [stage === "assemble" ? "The AI run stopped." : "AMC has written it.", "Look at it before you go on."]);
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
/** The next move is a new version, because a rule or a file is another one now. */
export const outOfDate = ({ readiness }, move) => move.act?.label === "Change an answer" && filesChanged(readiness);
/** The two lines at the top. */
export function headline(ctx, move) {
  if (ctx.project.stage === "retired") return QUIET.retired();
  if (tryAgain(ctx)) return ["The plan is signed off.", "Its rules are not switched on yet."];
  if (ctx.stage !== ctx.project.stage) return QUIET.away(ctx);
  if (ctx.project.hold) return QUIET.hold(ctx);
  if (outOfDate(ctx, move)) return ["A rule or a file has changed.", "Make a new version."];
  return atStep(ctx, move);
}

const yes = (count) => (count === 1 ? "One yes is enough." : `${count} different people must say yes.`);
/** What happens after the press, in the words of a person. "" when a4.js says it better (nextMove's own sentence). */
export function boxText(ctx, move) {
  const { project, stage, readiness } = ctx, gate = openGate(ctx), press = move.act?.press;
  if (secondAsk(ctx, move)) return secondText(ctx, move);
  if (runWords(move)) return runWords(move).text;
  if (outOfDate(ctx, move)) return `${stage === "aspire" ? "" : "It can stay as it is. "}AMC then makes a new version with the rules and files of today. You go through its steps once more.`;
  if (heldBack(ctx, gate)) return ""; // the move says what is missing
  if (gate?.status === "PENDING") return [Number.isSafeInteger(gate.required) && `${gate.approvals ?? 0} of ${gate.required} said yes.`,
    gate.expiresTs && `The request ends on ${day(gate.expiresTs)}.`, whoCan(ctx, gate), "A change ends the request, and you ask again."].filter(Boolean).join(" ");
  if (ASK_YES.includes(press)) return askText(ctx, readiness?.nextGate);
  if (press === "review" || press === "request-completion") return `${stage === "activate" ? "AMC checks the pack and what is written down about the test place." : "AMC checks once more what it wrote."} ${readiness?.nextGate?.required ? yes(readiness.nextGate.required) : ""} ${whoCan(ctx)}`.trim();
  if (press === "understand" && !ctx.stageRevision) return "AMC brings over what you answered before. Then it asks what is new in this part.";
  if (!press && project.step === "asked" && !gapsOf(ctx).length && ctx.allowed?.understand?.allowed === false) return "Nothing is needed from you now. An owner or a builder of this agent checks what AMC understood, and then asks for approval.";
  if (press === "complete" && project.step === "proposed" || press === "build") return CARRY[stage] + (stage === "assemble" ? costs(ctx) + withTools(ctx) : "");
  if (move.act?.label === "Answer the first question") return missingText(missing(ctx).ids.length);
  if (move.waits && !press && move.now.endsWith("nothing is needed from you now.")) return "Nothing is needed from you now. An owner or a builder of this agent goes on.";
  if (press === "probe") return "AMC sends one short message to a stand-in and looks whether the text of these rules arrives. It costs nothing, and it says nothing about a real AI.";
  if (press === "complete" && stage === "adapt" && codesOf(readiness, "plan_activated").includes("ACTIVATED_AT_COMPLETION")) return "This press switches the rules on. They then count for every agent in this workspace.";
  return "";
}
const costs = ({ stageRevision }) => (onThisComputer({ provider: stageRevision?.spec?.session?.provider }) ? "." : ", and an AI company can charge for it.");
const withTools = ({ stageRevision }) => (stageRevision?.spec?.session?.tools === "none" ? " It only gives advice and uses no tool." : " It reads without a question, and asks before it changes something. The question stands in Approvals.");
const CARRY = {
  aspire: "AMC writes the job down as the plan says. Nothing runs, and nothing goes live.",
  assemble: "This starts the AI that the plan names",
  adapt: "AMC writes these rules down for this agent. Nothing goes live. The rules in force stay until other people have signed off."
};
/** A count of eligible people can be larger or smaller than the number of votes still needed. */
export function whoCan(ctx, gate = null) {
  const row = deciders(ctx);
  if (!row) return "";
  const { count } = row;
  if (!Number.isSafeInteger(count)) return "AMC cannot say who may decide here right now.";
  if (!count) return "Nobody can decide here right now.";
  const left = gate ? gate.required - gate.approvals : ctx.readiness.nextGate?.required;
  const names = listed(voters(ctx), left === count ? "and" : "or");
  if (gate && names && left > 0 && left <= count) {
    const need = left === 1 ? "One person still has" : `${left === 2 ? "Two" : left} people still have`;
    return `${need} to say yes: ${names}.`;
  }
  if (names) return names === "you" ? "You can decide." : `${names} can decide.`;
  return count === 1 ? "One person can decide." : `${count} people can decide.`;
}
function askText(ctx, next) {
  return [mayAlone(ctx) ? "You may approve your own work here. The record shows that." : ctx.agentKnown ? KNOWN : "Somebody else must read it.",
    next?.required && yes(next.required), whoCan(ctx)].filter(Boolean).join(" ");
}

const roles = rule => listed(list(rule.rolesAllowed).map(role => role.toLowerCase()), "or") || "no eligible role";
const peopleNeeded = rule => `${rule.required} ${rule.required === 1 ? "person" : "people"} (${roles(rule)})`;
const secondWords = rule => rule.second
  ? `A second yes${rule.second.when === "strict" ? " for strict plans" : ""} from ${peopleNeeded(rule.second)} within ${rule.second.minutes} ${rule.second.minutes === 1 ? "minute" : "minutes"}.`
  : "No second request.";

export function approvalRules({ stage, project }) {
  const rules = list(project.gateRules);
  const kind = ["built", "reviewed", "completion_approved"].includes(project.step) ? "completion" : "direction";
  const active = rules.find(row => row.stage === stage && row.gate === kind);
  if (!active) return null;
  const line = row => {
    const role = row.roleVote?.toLowerCase();
    const include = role ? `, including ${/^[aeiou]/.test(role) ? "an" : "a"} ${role}` : "";
    return `${peopleNeeded(row)}${include} · ${row.days} ${row.days === 1 ? "day" : "days"}.`;
  };
  // Every other step stands in the list below this line, with its own second yes.
  const twice = active.second && (active.second.when !== "strict" || project.regulated !== false);
  return {
    summary: `${line(active)}${twice ? " Then a second yes." : ""}`,
    all: rules.map(row => `${QUARTERS[row.stage]} ${row.gate === "direction" ? "plan" : "sign-off"} · ${line(row)} ${secondWords(row)}`)
  };
}

/* ---- the three checks of a job ---- */

const PLACES = { US: "the United States", "US-CA": "California", "US-CO": "Colorado", "US-NYC": "New York City", "US-NY": "New York", "US-TX": "Texas", "US-IL": "Illinois", EU: "the European Union", IN: "India", INT: "more than one country" };
const REGION = new Intl.DisplayNames(["en"], { type: "region" });
export const placeName = (id) => PLACES[id] ?? (/^[A-Z]{2}$/.test(id) ? REGION.of(id) : id);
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
/** Which questions of the brief are open? Only when all that is missing stands there, the way leads there. */
const IN_BRIEF = { agent: 1, problem: 1, goals: 1, audience: 1, constraints: 1, forbiddenActions: 1, successMetrics: 1, stations: 1, riskTier: 1, governance: 1 };
export function missing(ctx) {
  const ids = after(codesOf(ctx.readiness, "ask_complete"), "ANSWER_MISSING:");
  return { ids, brief: ctx.stage === "aspire" && ids.length > 0 && ids.every((id) => Object.hasOwn(IN_BRIEF, id)) };
}
export const fieldOf = (ctx) => list(answerOf(ctx, "stations")).map((id) => FIELDS.find(([field]) => field === id)?.[1] ?? id);
/** Items that stop this step, as short names. */
export const stops = (readiness) => list(readiness?.items).filter((item) => item.mandatory && item.status === "BLOCKED").map((item) => itemTitle(item.id));
