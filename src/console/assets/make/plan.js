// The plan of an agent as a paper with one question beside it. a4.js reads, sends and draws again. It calls `dress` with
// what it knows, and puts the result in place of its own first panel. The job checks stay local until one confirmation records them.
import { planDecision, planStep } from "../a4PlanStep.js";
import { apiNativeRequest } from "../api.js";
import { startSwitch, switchActs } from "./switchBox.js";
import { aiPaper } from "./switchView.js";
import { onYourOwn, others, safetyWords } from "../a4Plain.js";
import { ASKS, inRow, toolsInWords } from "../a4Choices.js";
import { QUESTION_LABELS } from "../a4Questions.js";
import { chatWith } from "../home/facts.js";
import { fill, html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { show } from "../look/boxes.js";
import { btn, cmd, face } from "../look/kit.js";
import { instructions, slip } from "../people/forms.js";
import { chatRole } from "../self/facts.js";
import { NOTHING, RISKS, answersFromPlan, isStrict, riskName } from "./answers.js";
import { originOf } from "./chatBrief.js";
import { backTo, briefAddress, lead, sayWhy } from "./briefView.js";
import { listed, named } from "./needs.js";
import { CHAINS, KNOWN, QUARTERS, UNWRITTEN, approvalRules, answerOf, answerWords, askedByMe, boxText, checksOpen, codesOf, day, fieldOf, headline, heldBack, iWrote, landAnswers, lastClosed, marks, mayAlone, missing, nameOf, openGate, outOfDate, savedAs, placeName, pressOf, riskAnswers, runWords, secondAsk, tryAgain, whoCan, whoReads } from "./planWords.js";
import { pic } from "./pics.js";
import { partAddress, partOf, ruleRow } from "./partQuestions.js";
import { dressRelease } from "./release.js";
export { knownBefore, mayAlone } from "./planWords.js";

const list = (value) => (Array.isArray(value) ? value : []);
const root = () => document.getElementById("app");
/** A finished piece of a4.js inside a template of the new look. a4.js escapes every value in it itself (a4Html.esc). */
const slot = (name) => html`<div data-m-slot="${name}"></div>`;
const put = (page, pieces) => Object.entries(pieces).reduce((text, [name, piece]) => text.replace(`<div data-m-slot="${name}"></div>`, () => piece ?? ""), String(page));

/* ---- the paper ---- */

const MARK = html`<svg class="m-logo" viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M12 2.4 3 21l9-5.2Z" fill="currentColor"/><path d="M12 2.4 21 21l-9-5.2Z" class="m-logo-2"/></svg>`;
const says = (who, title, text) => html`<section class="m-says"><span class="m-who">${who ? face(who, 32) : MARK}</span><div><h3>${title}</h3><p dir="auto">${text}</p></div></section>`;
const part = (label, value) => value && html`<i>${label}</i> ${value.replace(/[.\s]+$/, "")}. `;
const small = (value) => (value ? value[0].toLowerCase() + value.slice(1) : "");
/** A name keeps its capital, "My team" does not. */
const whom = (value) => (/^(only|my|our|the|an?|people|every|everybody|all|each|some|any|no)\b/i.test(value) ? small(value) : value);
/** Several answers as the end of one sentence: "it names the file it comes from and it says what it does not know". */
const joined = (values, last = "and") => {
  const all = values.map((value) => value.trim().replace(/[.\s]+$/, "")).filter(Boolean);
  return all.length > 1 && all.some((value) => value.includes(` ${last} `)) ? `${all.slice(0, -1).join(", ")}, ${last} ${all.at(-1)}` : listed(all, last);
};

/** Everything the person confirms with the next press stands here, also what an older page or a command wrote. */
function said(ctx) {
  const { answers: a, rules } = answersFromPlan(list(ctx.answers)), older = !String(answerOf(ctx, "constraints")).includes("It may read "), more = (id) => list([answerOf(ctx, id)].flat()).filter((value) => value && value !== a.job), all = (id) => inRow(more(id));
  return html`${part("Its job:", a.job)}${part("The problem:", all("problem"))}${part("Its goals:", all("goals"))}${part("Today:", all("currentWorkflow"))}${
    part("Its field:", joined(fieldOf(ctx)))}${!older && part("It may read", a.read[0] === NOTHING ? "nothing yet" : joined(a.read))}${
    part("Its answers go to", joined(a.readers.split("\n").map(whom)))}${part("It must never", joined(a.never.map(small), "or"))}${
    part("It must respect:", inRow(older ? a.read : rules))}${part("An answer is good when", joined(a.good.split("\n").map(small)))}`;
}
function marked(ctx, at, words, { live, ok, now }) {
  const cls = `m-hot${ok[at] ? " m-ok" : ""}${words.gap && !ok[at] ? " m-gap" : ""}`;
  return live ? html`<button type="button" class="${cls}" data-act="m-look" data-val="${at}"${now === at && html` aria-current="true"`}>${words.words}${ok[at] && html`${ico("check", 16)}<span class="sr"> checked</span>`}</button>`
    : html`<span class="${cls} m-flat">${words.words}</span>`;
}
const works = (ctx, look) => {
  const [risk, strict, land] = marks(ctx), high = isStrict(answerOf(ctx, "riskTier"));
  return html`The risk is ${marked(ctx, 0, risk, look)}. Approvals are ${marked(ctx, 1, strict, look)}, ${!high ? mayAlone(ctx) || ctx.agentKnown ? "so a person who is alone here may approve this part" : "so one yes from another person is enough for this part"
    : mayAlone(ctx) || ctx.agentKnown ? "but you practise alone here, so you may approve it" : "so nobody approves their own plan"}${ctx.agentKnown && ", unless the agent had a higher risk before"}. It works in ${marked(ctx, 2, land, look)}.`;
};
/** Setup, Rules and Go live: every answer of the quarter, in the words of its question. */
const rows = (ctx) => html`<dl class="m-rows">${list(ctx.answers).map(answer => {
  const row = ctx.stage === "adapt" ? ruleRow(answer) : null;
  return html`<dt>${row?.ask ?? QUESTION_LABELS[answer.questionId]?.[0] ?? answer.questionId}</dt><dd dir="auto">${row?.answer ?? answerWords(answer, ctx)}</dd>`;
})}</dl>`;

const WRITES = {
  assemble: ({ stageRevision, answers, project }) => {
    // New answers keep the run of the plan before, until AMC writes the new plan.
    if (!stageRevision || project.stage === "assemble" && UNWRITTEN.includes(project.step)) return "";
    const run = stageRevision.spec?.session;
    if (!run) return ["", undefined, "native"].includes(answerOf({ answers }, "path")) ? "" : "The agent is built outside AMC. The steps for that stand under Everything else.";
    return `It uses ${named(run.provider)}${run.model ? `, model ${run.model}` : ""}. ${run.tools === "none" ? "It only gives advice and uses no tool." : `It may ${toolsInWords(run.toolNames)}. ${ASKS}`}`;
  },
  adapt: ({ readiness }) => {
    const [count] = codesOf(readiness, "plan_compiled").filter((code) => code.startsWith("REQUIREMENTS:")).map((code) => Number(code.slice(13)));
    return `${Number.isSafeInteger(count) ? `AMC found ${count} rules for this agent.` : "AMC has not worked out the rules yet."} One set of rules counts for every agent in this workspace.`;
  }
};

function foot(ctx) {
  if (!ctx.stageRevision) return "This part has no answers yet.";
  const no = ctx.stageRevision.revisionNo > 0 ? `Record ${ctx.stageRevision.revisionNo}. ` : "", status = openGate(ctx)?.status;
  if (status === "PENDING") return `${no}It waits for an answer now.`;
  if (["direction_approved", "built", "reviewed", "completion_approved"].includes(ctx.project.step) || status === "QUORUM_MET") return `${no}This version does not change. A change starts a new one.`;
  return `${no}Nothing here is real until it has its yes.`;
}
function sheet(ctx, look) {
  const { stage, stageRevision, project, me } = ctx, saved = savedAs(ctx);
  const author = iWrote(ctx) ? "you" : nameOf(ctx, saved?.createdByKey), when = saved?.ts ? `, ${day(saved.ts)}` : "";
  const extra = WRITES[stage]?.(ctx);
  return html`<article class="paper m-sheet" aria-label="The plan"><header><h2 class="a4-project-name" dir="auto">${project.name ?? "Agent plan"}</h2><p>${stageRevision
    ? `${planNumber(saved) || "The plan"} for ${stage === "activate" ? "going live" : `its ${QUARTERS[stage].toLowerCase()}`}. Saved by ${author ?? "a person AMC cannot name"}${when}.` : `Nothing is written for ${QUARTERS[stage]} yet.`}</p></header>
    ${list(ctx.answers).length > 0 && says(author === "you" ? me?.username : author ?? "?", author === "you" ? "You said" : `${author ?? "Somebody"} said`, stage === "aspire" ? said(ctx) : rows(ctx))}
    ${stage === "aspire" && list(ctx.answers).length > 0 && says(null, "AMC works with this", works(ctx, look))}${extra && says(null, "What AMC will do", extra)}
    <p class="tiny">${safetyWords(project.safetyTest)}</p>
    <p class="paper-foot">${pic("file", 16)}<span>${foot(ctx)}</span></p></article>`;
}

/* ---- the question beside it ---- */

/** What a person has looked at, for this page only. A new record of the same agent keeps the ticks of what did not change. */
const FRESH = { seen: [], later: false, at: null, change: false };
let checks = { id: "", ...FRESH };
let last = null;
/** What the three words say now. A tick belongs to these words: a change that was refused, or that somebody else made, takes it away. */
const placesOf = (value) => JSON.stringify([...list(value)].sort());
const facts = (ctx) => [answerOf(ctx, "riskTier"), answerOf(ctx, "governance"), placesOf(answerOf(ctx, "markets"))];
function checksOf(ctx) {
  const id = ctx.project.projectId;
  if (checks.id !== id) checks = { id, ...FRESH };
  return { ...checks, ok: facts(ctx).map((fact, at) => fact != null && checks.seen[at] === fact && (at !== 2 || fact !== "[]")), later: checks.later && !list(answerOf(ctx, "markets")).length };
}
const CHECKS = ["riskTier", "governance", "markets"];
const LABELS = { riskTier: "risk", governance: "approvals", markets: "country" };
export function checkedAnswers(ctx) {
  const { ok } = checksOf(ctx);
  return CHECKS.filter((_, index) => ok[index]);
}
const openCheck = ({ ok, later, at }) => at ?? [0, 1, 2].find((index) => !ok[index] && !(index === 2 && later)) ?? null;

const question = (title, text, body, actions) => html`<h2 id="a4StartTitle" tabindex="-1">${title}</h2><p class="a4-now">${text}</p>${body}<div class="actions">${actions}</div>`;
const right = (at) => html`${btn("Yes, that is right", { act: "m-right", val: at, go: true })}${at !== 1 && btn("Change it", { act: "m-change", val: at })}`;
const bare = (name) => name.replace(/^the /, "").replace(/^./, (first) => first.toUpperCase());
const pills = (act, all, chosen) => html`<div class="pills">${all.map(([value, label]) => html`<button type="button" class="pill" data-act="${act}" data-val="${value}" aria-pressed="${String(chosen.includes(value))}">${label}</button>`)}</div>`;

function check(ctx, state) {
  const at = openCheck(state), risk = answerOf(ctx, "riskTier"), places = list(answerOf(ctx, "markets")), alone = mayAlone(ctx);
  if (at === 0) return state.change ? question("How much could go wrong?", "Think of the worst mistake it could make.", pills("m-risk", RISKS, [risk]), btn("Go back", { act: "m-look", val: 0, quiet: true }))
    : question(`Is the risk ${riskName(risk)}?`, !isStrict(risk) ? "With this risk, approvals are simple."
      : alone ? "In real work with this risk, nobody approves their own plan. You practise alone here, so you may." : ctx.agentKnown ? `In real work with this risk, nobody approves their own plan. ${KNOWN}` : "With this risk, nobody approves their own plan.", "", right(0));
  if (at === 1) return isStrict(risk) && !alone && !ctx.agentKnown ? question("Must someone else approve?", "Yes. With this risk nobody says yes to their own plan. That counts for every part.", "", right(1))
    : question("Who approves?", alone ? `You are the only person here, so you may approve this plan yourself. The record shows that. ${onYourOwn(ctx.project.gateRules)}`
      : ctx.agentKnown ? KNOWN : "Somebody else in this workspace reads each part and decides.", "", right(1));
  if (places.length && !state.change) return question(`Does it work in ${listed(places.map(placeName))}?`, "The place decides which laws count.", "", right(2));
  const known = list(ctx.options?.catalogTerms?.jurisdictions);
  return question("Where does it work?", "AMC does not know this. The place decides which laws count.", html`${pills("m-land", known.map((id) => [id, bare(placeName(id))]), state.lands ?? places)}
    <p class="tiny">AMC has law texts for these places only. For any other place it checks none.</p>${sayWhy(state)}`,
  html`${btn("Save the place", { act: "m-saveland", go: true })}${btn("I do not know yet", { act: "m-noland", quiet: true })}`);
}
function rulesOf(ctx) {
  const rules = approvalRules(ctx);
  if (!rules) return html`<p class="tiny">AMC could not read the approval rules.</p>`;
  return html`<details data-a4-open="approval-rules"><summary>${rules.summary}</summary>
    <p>Each request has its own votes and time limit.</p><ul>${rules.all.map(line => html`<li>${line}</li>`)}</ul></details>`;
}

function checked(ctx, state, move) {
  const text = `${state.ok[2] ? "" : "The place is still open. It is needed for the rules. "}${boxText(ctx, move)}`;
  return question(state.ok[2] ? "You checked all three" : "You checked two of three", text, rulesOf(ctx), html`${chainButton(pressOf(ctx, move))}${btn("Change my answers", { to: briefOf(ctx), quiet: true })}`);
}
export const briefOf = ({ project }) => briefAddress(project.projectId);
const chainButton = ({ label, chain }) => html`<button type="button" class="btn go a4-primary" data-a4-chain="${chain.join(" ")}"><span>${label}</span></button>`;
const message = ({ project, stage }) => `This is the plan for ${project.name ?? "an agent"}. Read it, then say yes or no: ${location.origin}${location.pathname}?project=${encodeURIComponent(project.projectId)}&stage=${stage}`;

const TITLES = { PENDING: "Other people decide", QUORUM_MET: "Everybody has said yes" };
const titleOf = (ctx, gate) => (heldBack(ctx, gate) ? "Why it has to wait" : gate?.status === "QUORUM_MET" && mayAlone(ctx) ? "You said yes" : TITLES[gate?.status]);
const SECOND = { ask: "Ask them once more", vote: "Say yes once more", done: "You have answered", wait: "They decide once more" };
/** An owner has to stand for something that AMC cannot see, before the request goes out. */
const oneMore = (ctx, { also }) => (also !== "#a4Missing" ? null : codesOf(ctx.readiness, "sod.self_provisioned").includes("SOD_DEGRADED_SELF_PROVISIONED") && !codesOf(ctx.readiness, "sod.self_provisioned").includes("OWNER_ACKNOWLEDGED")
  ? ["Do you know these people?", "Every account here was made in this one workspace. AMC cannot check that two names are two different people. You say that they are. Your word stays in the record for 90 days."] : ["One more thing before you ask", undefined]);
function questionBox(move) {
  return html`${question(move.title, move.now, move.why && html`<p>${move.why}</p>`,
    move.act && btn(move.act.label, { to: move.act.href, go: true }))}
    ${move.acknowledge && html`<details class="m-fold" data-a4-open="open-rules"><summary>Go on without the answer</summary>
      <p>The rules stay marked as open in the record.</p>${votePlace()}</details>`}`;
}
/** The way back to the answers of the part on this page: the job has a page of its own for them, the other parts share one. */
function editPart(ctx, go = false) {
  const { project, stage, allowed } = ctx, to = stage === "aspire" ? briefOf(ctx) : partOf(stage) && partAddress(project.projectId, stage);
  if (!to || project.hold || project.stage === "retired" || !ctx.stageRevision ||
      allowed?.[stage === project.stage ? "ask" : "reopen"]?.allowed !== true) return "";
  return btn("Change my answers", { to, go, quiet: !go });
}
/** The end of Setup. What only other people can add stands below, quieter. */
function setUp(ctx, move) {
  const chat = chatWith(ctx.project.agentId), rules = ctx.project.gateRules, last = others(rules, ["adapt", "activate"]), here = others(rules, ["assemble"]);
  const alone = ctx.readiness?.selfApprovalAllowed === true, may = ctx.allowed?.review?.allowed === true, advice = ctx.stageRevision?.spec?.session?.tools === "none";
  const next = ctx.readiness?.nextGate;
  const invite = move.people && (alone || next?.gate === "completion" && Number.isSafeInteger(next.eligible) && next.eligible < next.required);
  return html`${question("Give it something to do", advice ? "You ask in Chat, and AMC records what it answers. It gives advice only, so a chat with it opens no folder." : "You ask in Chat, and AMC records what it answers and does.", "",
    html`${btn("Talk to it", { to: chat, go: true, icon: "chat" })}${!advice && btn("Start a chat with a folder", { to: `${chat}&folder=1` })}${editPart(ctx)}`)}
    ${!alone && html`<p class="tiny">It stays set up as it is. A change of this plan needs a yes from somebody else.</p>`}
    <h3>What comes after that</h3>
    <p class="tiny">Rules finds the laws and limits that count for its work. Go live lets it work without you, on a server.
      ${last.replace(/^./, (first) => first.toUpperCase())} other people have to say yes to both, and before that ${last !== here && `${here} `}to the sign-off of Setup.</p>
    ${!alone && html`<div class="actions">${may && html`<button type="button" class="btn" data-a4-chain="${CHAINS.review.join(" ")}"><span>Ask for the sign-off</span></button>`}${btn("Open People", { to: "./users", quiet: true })}</div>`}
    ${invite ? html`<details class="m-fold" data-a4-open="invite"><summary>Invite someone</summary><div>
      ${alone && html`<p>With somebody else here, you can no longer say yes to your own plans. This agent stays set up. A change of its plan then needs their yes.</p>`}${slot("invite")}</div></details>`
      : alone && html`<div class="actions">${btn("Invite someone", { to: "./users", quiet: true })}</div>`}`;
}
/** Everything that is not one of the three checks: what the next step is, who decides, and the press. */
function step(ctx, { move, plain }) {
  if (move.end) return setUp(ctx, move);
  if (move.questions) return questionBox(move);
  if (tryAgain(ctx)) return html`<h2 id="a4StartTitle" tabindex="-1">Switch the rules on</h2><p class="a4-now">${move.now}</p>${slot("people")}<div class="actions">${slot("buttons")}</div>${slot("folds")}`;
  if (ctx.stage !== ctx.project.stage && ctx.project.stage !== "retired") return question(`Viewing ${QUARTERS[ctx.stage]}`, `The agent itself stands at ${QUARTERS[ctx.project.stage]}.`, "",
    html`${btn(`Go to ${QUARTERS[ctx.project.stage]}`, { to: `./a4Project?project=${encodeURIComponent(ctx.project.projectId)}`, go: true })}${editPart(ctx)}`);
  const gate = openGate(ctx), closed = !["PENDING", "QUORUM_MET"].includes(gate?.status) && lastClosed(ctx), press = pressOf(ctx, move), gaps = missing(ctx);
  const here = ctx.stage === ctx.project.stage && !ctx.project.hold && ctx.project.stage !== "retired";
  const decision = here && ctx.stage === "adapt" && planDecision(ctx.readiness, ctx);
  const plan = here && ctx.stage === "adapt" && planStep(ctx);
  const storage = ctx.project.planStorage;
  if (plan && gate?.kind === "completion" && gate.status === "QUORUM_MET" && !plan.id && !plan.drifted && !plan.wrongLink && !decision?.deferred &&
    !ctx.project.residencyHeld && ctx.me?.roles?.includes("OWNER") && (ctx.project.destinationRegistry === "missing" ||
    (ctx.project.destinationRegistry === "verified" && ["CONFIGURED", "PROFILE_REQUIRED"].includes(storage?.status))) &&
    (decision?.optional || plan.held || codesOf(ctx.readiness, "plan_review_opened").includes("EFFECT_GATE_NOT_OPEN"))) {
    return question(decision?.optional ? "Switch these rules on?" : "Switch the rules on",
      "The plan is signed. Say where the records stay and which AIs may be asked. Then other people say yes once more.", slot("people"),
      html`${btn(ctx.project.destinationRegistry === "verified" ? "Read and confirm" : "Answer three questions", { act: "m-switch", cls: "a4-primary", go: true })}<button type="button" hidden data-switch-refresh data-a4-action="reload"></button>`);
  }
  if (decision?.approved && move.act?.press === "complete")
    return html`<h2 id="a4StartTitle" tabindex="-1">Everybody has said yes</h2>${slot("people")}${aiPaper({ ...storage, place: storage.jurisdiction })}
      <div class="actions">${slot("buttons")}</div>`;
  const second = here && secondAsk(ctx, move), run = here && runWords(move), own = oneMore(ctx, move);
  const votes = here && (second === "vote" || Boolean(move.act?.focus?.startsWith(".a4-approvals")));
  const reason = closed && list(closed.decisions).at(-1), asks = second === "wait" || gate?.status === "PENDING" && !votes && !heldBack(ctx, gate) && askedByMe(ctx, gate);
  const paused = ctx.project.hold && ctx.project.stage !== "retired";
  const title = paused ? "Paused" : outOfDate(ctx, move) ? ctx.stage === "aspire" ? "Change an answer" : "Save an answer again" : here && (run?.title ?? SECOND[second] ?? (move.people ? "Who says yes?" : own?.[0] ?? (votes ? "Say yes or no" : titleOf(ctx, gate)) ?? (reason?.reason ? "What was said" : gaps.brief ? "These answers are still missing"
    : ctx.project.step !== "asked" ? "" : move.act?.press === "understand" && !ctx.stageRevision ? "Start this part" : move.act ? "" : "Somebody else is next")));
  const again = closed && ctx.stage === "aspire" && move.act?.focus?.startsWith("form[data-a4-answers]");
  const text = paused ? "Nothing can change until an owner starts it again, with a reason." : own?.[1] ?? (again ? "A new answer makes a new plan. Then you ask for approval again." : (here && boxText(ctx, move)) || move.now);
  const rules = here && (press?.chain.some(name => name.startsWith("request-")) || move.act?.press === "open-effect" || ctx.readiness?.nextGate) && rulesOf(ctx);
  return html`<h2 id="a4StartTitle" tabindex="-1">${title || plain}</h2>
    ${reason?.reason && html`<blockquote dir="auto"><p>${reason.reason}</p><footer>${reason.username ?? "A person"}, ${day(reason.ts)}</footer></blockquote>`}
    <p class="a4-now"${move.keep && html` data-a4-keep="${move.keep}"`}>${gaps.brief ? gaps.ids.length > 3 ? "Nobody can say yes before AMC knows more. It asks you one short question after the other."
      : `Nobody can say yes before you have said it: ${gaps.ids.map((id) => QUESTION_LABELS[id]?.[0] ?? id).join(" ")}` : text}</p>
    ${here && !press && !move.known?.length && !second && gate?.status !== "PENDING" && ctx.readiness?.deciders && html`<p>${whoCan(ctx)}</p>`}
    ${!move.people && rules}
    ${slot("saved")}${slot("access")}${slot("people")}
    ${asks && html`<p class="m-msg" dir="auto">${message(ctx)}</p><p class="tiny">AMC cannot send plan requests to Teams or by mail yet. Send this yourself.</p>`}
    ${move.people && slot("invite")}
    ${second === "vote" && plan?.current && aiPaper({ ...storage, place: storage.jurisdiction })}
    ${votes ? votePlace(second && move.act.focus) : run ? runActs(move) : html`<div class="actions">${gaps.brief || again ? btn(again ? "Change my answers" : "Answer them", { to: briefOf(ctx), go: true }) : outOfDate(ctx, move) && editPart(ctx, true) || html`${press && here ? chainButton(press)
      : asks ? btn("Copy the message", { act: "m-copy", go: true }) : slot("buttons")}${editPart(ctx)}`}</div>`}
    ${move.people && rules}${!own && slot("folds")}`;
}

/** A new account: its first password once, and how the person reaches this plan. False when there is no password to show. */
export function showFirstPassword(data, link) {
  const login = data?.user?.username;
  if (typeof data?.firstPassword !== "string" || !login) return false;
  show(html`<h2 tabindex="-1">${login} can say yes now</h2>${slip(login, data.firstPassword)}
    <p>Write it down and tell it to them yourself. At the first sign-in they choose one of their own. AMC shows this one only now. If it gets lost, make a new one under People.</p>
    <h3>Where ${login} opens this plan</h3><div id="m-where" role="status">${instructions(undefined, link)}</div><p>The question waits at the top.</p>
    <div class="actions">${btn("I wrote it down", { act: "amc-shut", go: true })}${btn("Copy the link of this plan", { act: "amc-copy", val: link, icon: "copy", quiet: true })}</div>`,
  { label: "The first password", look: "ask" });
  const at = document.getElementById("m-where");
  void apiNativeRequest("/api/v1/account/network/devices").catch(() => null).then((devices) => { if (at.isConnected) fill(at, instructions(devices, link)); });
  return true;
}

/** Where the field for the reason and the answers go. `from`: the field of a second question, in the card that owns it. */
export const votePlace = (from) => html`<div data-m-approvals${from && html` data-m-from="${from}"`}></div>`;
/** The run is read in Chat, which leads back here. Its owner closes it with one press: a4Assemble.js reads, closes and checks. */
const runActs = ({ act, session }) => html`<div class="actions">${session.state === "open" && html`<button type="button" class="btn go a4-primary" data-a4-action="close-run" data-task="${session.taskId}" data-agent="${session.agentId}"><span>Close the run</span></button>`}
  ${session.state !== "theirs" && btn(session.state === "open" ? "Read what it wrote" : "Watch it", { to: act.href, quiet: true })}</div>`;

/* ---- the page ---- */

const quarters = ({ project, stage }) => {
  const names = Object.entries(QUARTERS), at = names.findIndex(([id]) => id === project.stage);
  return html`<nav class="m-parts" aria-label="The four parts of a plan"><ol class="m-four">${names.map(([id, name], index) => html`<li><a href="./a4Project?project=${encodeURIComponent(project.projectId)}&stage=${id}"${
    id === stage && html` aria-current="page"`}>${index < at || project.stage === "retired" ? ico("check", 16) : html`<b>${index + 1}</b>`}<span>${name}</span>${index < at && html`<span class="sr"> done</span>`}</a></li>`)}</ol></nav>`;
};
function planTop(ctx, pieces) {
  const state = checksOf(ctx), asking = checksOpen(ctx) && !outOfDate(ctx, pieces.move), now = asking ? openCheck(state) : null;
  const top = asking && now === null ? ["AMC understood you.", whoReads(ctx)] : headline(ctx, pieces.move);
  return html`<div class="a4-start m-top" role="region" aria-labelledby="a4StartTitle">${backTo("./fleet", "Your agents")}${lead(top[0], top[1])}${originOf(ctx)}<div class="m-bar">${quarters(ctx)}${slot("notices")}</div>
    <div class="m-plan" data-lamp>${sheet(ctx, { live: asking, ok: asking ? state.ok : [true, true, Boolean(list(answerOf(ctx, "markets")).length)], now })}<i class="m-wire" aria-hidden="true" hidden></i>
      <section class="pane m-q a4-step-panel" data-state="${pieces.state}" aria-label="What to do now">${asking ? now === null ? checked(ctx, state, pieces.move) : check(ctx, state) : step(ctx, pieces)}${!pieces.move.end && talkNow(ctx)}${untold(ctx) && html`<p class="tiny" role="status">${untold(ctx)}</p>`}</section></div>
    ${historyOf(ctx)}${proPart(ctx)}<div class="m-tools">${slot("tools")}${slot("example")}</div></div>`;
}
/** Why the chats of this agent miss its rules now, and what writes them anew, or "". No plan of an agent that has ended is carried out any more. */
const untold = ({ project, readiness }) => project.stage !== "retired" && list(readiness?.items).find(({ id }) => id === "chats_told_rules")?.nextAction?.label || "";
/** The agent is written with the first part of its plan, so a person who may chat can try it long before it goes live. */
const WRITTEN = ["built", "reviewed", "completion_approved"];
function talkNow({ project, stage, me }) {
  if (chatRole(me) || project.hold || stage !== project.stage || !(["assemble", "adapt"].includes(stage) || stage === "aspire" && WRITTEN.includes(project.step))) return "";
  return html`<p class="tiny">You can talk to it already, in a chat of its own. It is not live yet.</p>
    <div class="actions">${btn("Talk to it", { to: chatWith(project.agentId), icon: "chat" })}</div>`;
}
const planNumber = row => Number.isSafeInteger(row?.planNo) && row.planNo > 0 ? `Plan ${row.planNo}` : "";

/** Read through the displayed head only. Keep just the job confirmations, including older ones without a checklist. */
export async function readConfirmations(detail, head) {
  const found = [];
  let cursor = 0;
  while (cursor <= head) {
    const { transitions, nextCursor } = await detail(`/transitions?cursor=${cursor}`);
    if (!Array.isArray(transitions) || !Number.isSafeInteger(nextCursor) || nextCursor <= cursor) return null;
    found.push(...transitions.filter(row => row.seq <= head && row.kind === "STEP" && row.stage === "aspire" && row.body?.to === "understood"));
    cursor = nextCursor;
  }
  return found;
}

export async function readTrials(detail, project, readiness) {
  const reasons = list(readiness?.allowed?.decide?.reasonCodes);
  if (reasons.some(reason => ["PRINCIPAL_ROLE_INSUFFICIENT", "PRINCIPAL_NOT_MEMBER", "ADMIN_TOKEN_REFUSED"].includes(reason))) return "restricted";
  const data = await detail("/trial/results");
  if (data?.projectId !== project.projectId || !Array.isArray(data?.items)) return null;
  return data.items.filter(row => row.headSeq <= project.headSeq);
}

const RESULT = { passed: "Passed", "did-not-pass": "Did not pass", unchecked: "Not checked", unfinished: "Unfinished", unavailable: "Unavailable" };

function examples({ trials, stageRevision }) {
  if (trials === "restricted") return html`<p>Only project approvers and owners can read example runs.</p>`;
  if (!Array.isArray(trials)) return html`<p>AMC could not read the example runs. Reload to try again.</p>`;
  if (!trials.length) return html`<p>No example runs yet.</p>`;
  const current = trials.filter(row => !row.earlierPack && row.revisionNo != null && row.revisionNo === stageRevision?.revisionNo);
  return html`<p>Example runs · ${current.length} ${current.length === 1 ? "run" : "runs"} for this step.</p>
    <ul>${trials.map(row => html`<li>${row.revisionNo == null ? "Unknown record" : `Record ${row.revisionNo}`} · ${day(row.createdTs)} ·
      ${row.model} · ${RESULT[row.status] ?? "Unknown result"}
      ${row.sample && html`<p>Made-up data. No AI ran.</p>`}${row.earlierPack && html`<p>Made with an earlier version of this pack</p>`}</li>`)}</ul>`;
}

function confirmation(row) {
  const labels = list(row.body.checked).filter(key => CHECKS.includes(key)).map(key => LABELS[key]);
  const person = row.actorUsername ?? "Someone";
  const words = labels.length ? `${person} marked ${listed(labels)}` : Array.isArray(row.body.checked)
    ? `${person} marked no checks` : `${person} confirmed the job. Individual checks were not recorded`;
  return html`<li>${words}. Self-reported · Record ${row.revisionNo} · ${day(row.ts)}</li>`;
}

function historyOf(ctx) {
  const revisions = list(ctx.revisions).filter(row => row.revisionNo <= ctx.project.revisionNo);
  if (!revisions.length && !list(ctx.trials).length) return "";
  return html`<details class="m-fold" data-a4-open="plan-history"><summary>Plan history</summary>
    <ol>${revisions.reverse().map(row => html`<li>${[QUARTERS[row.stage], planNumber(row), `Record ${row.revisionNo}`, row.ts && day(row.ts)].filter(Boolean).join(" · ")}</li>`)}</ol>
    ${ctx.readingDetails ? html`<p role="status">Reading job checks…</p>` : ctx.confirmations == null ? html`<p>AMC could not read the job checks. Reload to try again.</p>`
      : ctx.confirmations.length > 0 && html`<ol>${[...ctx.confirmations].reverse().map(confirmation)}</ol>`}
    ${!ctx.readingDetails && examples(ctx)}
  </details>`;
}

/** Pro: every answer with the name of the engine, and the command that shows the same. */
const FROM = { user: "A person", inferred: "AMC", carried: "An earlier part" };
const proPart = (ctx) => html`<section class="pro m-pro"><h2>All answers of this part</h2><div class="m-table"><table><thead><tr><th scope="col">Question</th><th scope="col">Name in the file</th><th scope="col">Answer</th><th scope="col">From</th></tr></thead>
  <tbody>${list(ctx.answers).map((row) => html`<tr><td>${QUESTION_LABELS[row.questionId]?.[0] ?? row.questionId}</td><td><code>${row.questionId}</code></td><td dir="auto">${row.questionId === "tools" ? list(row.value).join(", ") : answerWords(row)}</td><td>${FROM[row.source] ?? row.source}</td></tr>`)}</tbody></table></div>
  ${cmd(`amc a4 show ${ctx.project.projectId}`, "This plan, its votes and its open request")}</section>`;

/** HTML of the first part of the page, for a4Start.renderStartHere. `pieces` are finished strings of a4.js. */
export function dress(ctx, pieces) {
  last = { ctx, pieces };
  return put(ctx.stage === "activate" ? dressRelease(ctx, pieces, { quarters, proPart, step, slot, rulesOf, historyOf, votePlace, untold: untold(ctx), number: planNumber(savedAs(ctx)) }) : planTop(ctx, pieces), pieces.html);
}
/** Draws the first part again from the last answers of the server, after a press that sends nothing. */
function again(patch = {}) {
  checks = { ...checks, hint: "", ...patch };
  const top = document.querySelector(".m-top");
  if (!top || !last) return;
  const active = document.activeElement?.dataset?.act;
  top.outerHTML = dress(last.ctx, last.pieces);
  wire();
  if (active) document.getElementById("a4StartTitle")?.focus({ preventScroll: true });
}
/**
 * The card "Approvals" of a4.js moves beside the plan: one field for the reason, and the answers of a person under it.
 * Its own buttons do the work. What it says about the request stands already above the field and in the folds.
 */
const ANSWERS = { approve: "Yes, it is right", "request-changes": "Ask for a change", deny: "No", acknowledge: "Yes, I know them" };
export function placeVotes(app) {
  const place = app.querySelector("[data-m-approvals]"), card = app.querySelector(".a4-approvals");
  if (place?.dataset.mFrom) return placeSecond(app, place);
  if (!place || !card) return;
  place.append(card);
  const field = card.querySelector('[name="reason"]'), row = html`<div class="actions m-votes"></div>`;
  const rules = place.closest('[data-a4-open="open-rules"]');
  const sure = app.querySelector('#a4Missing [data-a4-action="acknowledge"]' + (rules ? '[data-item="plan_unresolved"]' : ''));
  field.closest("label").firstChild.data = rules ? "Why is that all right here? " : sure ? "How do you know that? " : "Why? One sentence is enough. ";
  field.closest("label").insertAdjacentHTML("afterend", String(row));
  const votes = card.querySelector(".m-votes");
  for (const button of [sure, ...["approve", "deny", "request-changes"].map((name) => card.querySelector(`[data-a4-action="${name}"]`))]) {
    if (!button || button.disabled) continue;
    button.textContent = rules && button === sure ? "Go on without it" : button === sure && button.dataset.item !== "sod.self_provisioned" ? "Accept it" : ANSWERS[button.dataset.a4Action];
    votes.append(button);
  }
}
const AGREE = { effect: "Yes, put it in place", activation: "Yes, switch them on", release: "Yes, pack it" };
/** The second question has its own field and answers, in a card below. They move up; a4.js still finds them by that card's name. */
function placeSecond(app, place) {
  const field = app.querySelector(place.dataset.mFrom), card = field?.closest("[data-card]");
  const row = card?.querySelector('[data-a4-action="decide-engine"]')?.closest(".row");
  if (!row) return;
  place.dataset.card = card.dataset.card;
  field.closest("label").firstChild.data = "Why? One sentence is enough. ";
  row.className = "actions m-votes";
  for (const button of row.querySelectorAll('[data-a4-action="decide-engine"]')) {
    if (button.disabled) button.remove();
    else button.textContent = button.dataset.verb === "approve" ? AGREE[card.dataset.card] : "No";
  }
  place.append(field.closest("label"), row);
}
const send = (detail) => root().dispatchEvent(new CustomEvent("a4-do", { detail }));
/** Keeps that a person has looked at one word, as it stands now or as this press makes it. */
const tick = (at, fact = facts(last.ctx)[at]) => Object.assign([...checks.seen], { [at]: fact });

export const planActs = {
  ...switchActs,
  "m-switch"() {
    const { ctx } = last;
    return startSwitch(ctx, !planDecision(ctx.readiness, ctx)?.optional, () =>
      last.ctx.project.projectId === ctx.project.projectId && last.ctx.project.headSeq === ctx.project.headSeq &&
      last.ctx.project.destinationRegistry === ctx.project.destinationRegistry &&
      last.ctx.project.planStorage?.registrySha256 === ctx.project.planStorage?.registrySha256 && last.ctx.me.userId === ctx.me.userId);
  },
  "m-look": (at) => again({ at: Number(at), change: false }),
  "m-right": (at) => again({ seen: tick(Number(at)), at: null, change: false }),
  "m-change": (at) => again({ at: Number(at), change: true, lands: undefined }),
  "m-risk"(risk) {
    checks = { ...checks, seen: tick(0, risk), at: null, change: false };
    if (risk === answerOf(last.ctx, "riskTier")) return again();
    send({ answers: riskAnswers(risk) });
  },
  "m-land"(id) {
    const chosen = checks.lands ?? list(answerOf(last.ctx, "markets"));
    again({ lands: chosen.includes(id) ? chosen.filter((other) => other !== id) : [...chosen, id] });
  },
  "m-saveland"() {
    const chosen = checks.lands ?? list(answerOf(last.ctx, "markets"));
    if (!chosen.length) return again({ hint: "Choose a place first." });
    checks = { ...checks, seen: tick(2, placesOf(chosen)), later: false, at: null, change: false, lands: undefined };
    send({ answers: landAnswers(last.ctx, chosen) });
  },
  "m-noland"() {
    const named = list(answerOf(last.ctx, "markets")).length > 0;
    checks = { ...checks, later: true, at: null, change: false, lands: undefined };
    if (named) return send({ answers: landAnswers(last.ctx, []) });
    again();
  },
  "m-copy": (_value, _button, api) => api.copy(message(last.ctx))
};

/** The line from the marked word on the paper to the question about it. Only for the eye. */
export function wire() {
  const line = document.querySelector(".m-wire"), word = document.querySelector('.m-hot[aria-current="true"]');
  if (!line) return;
  line.hidden = !word;
  if (!word) return;
  const all = line.parentElement.getBoundingClientRect(), zoom = all.width / line.parentElement.offsetWidth || 1;
  const box = (element) => { const { left, top, width, height } = element.getBoundingClientRect(); return { x: (left - all.left) / zoom, y: (top - all.top) / zoom, w: width / zoom, h: height / zoom }; };
  const mark = box(word), text = box(word.closest("p")), panel = box(document.querySelector(".m-q"));
  const x = text.x + text.w + 12, y = mark.y + mark.h / 2, end = panel.y + panel.h, up = y - end > -14;
  line.classList.toggle("m-flat", !up);
  for (const [name, value] of [["--x", x], ["--y", up ? end : y], ["--w", Math.max(0, (up ? panel.x + 20 : panel.x) - x)], ["--h", up ? Math.max(0, y - end) : 0]]) line.style.setProperty(name, `${Math.round(value)}px`);
}
