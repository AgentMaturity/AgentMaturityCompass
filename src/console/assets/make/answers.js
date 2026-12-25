// The five questions about a new agent, and what each answer becomes in the plan. Data and words in, data and words out:
// nothing here reads or changes the page. The server asks more questions (src/a4/spec/aspire.ts). What a person did not
// say is never sent as if they had said it.

/** The fields AMC knows. The server calls one a station. */
export const FIELDS = [["health", "Health"], ["wealth", "Money"], ["education", "Learning"], ["governance", "Public offices"],
  ["technology", "Technology"], ["environment", "Nature and food"], ["mobility", "Transport"]];
export const fieldName = (id) => FIELDS.find(([field]) => field === id)?.[1] ?? id;

export const RISKS = [["low", "Low"], ["med", "Medium"], ["high", "High"], ["critical", "Very high"]];
export const riskName = (id) => RISKS.find(([risk]) => risk === id)?.[1].toLowerCase() ?? id;
/** With a high risk the server lets nobody approve their own plan (src/a4/spec/aspire.ts, ANSWER_RULES). */
export const isStrict = (risk) => risk === "high" || risk === "critical";

export const NOTHING = "Nothing yet";
/** A path of the workspace rules as a person reads it: "./visits/**" is "visits/". */
export const folderName = (path) => path.replace(/^\.\//, "").replace(/\*\*$/, "") || "Everything in this workspace";
const READ_ONLY = "It may read only: ", READ_NOTHING = "It may read nothing yet";

/** `short` stands on the paper, `many` marks an answer that is a list, `pills` are offered to everybody. */
export const QUESTIONS = [
  { id: "job", short: "Its job", ask: "What should it do?", help: "One sentence is enough. Say it as you would to a new colleague.",
    hint: "For example: find visits that have no time yet." },
  { id: "read", short: "What it may read", ask: "What may it read?", help: "Say which files or records its work needs, and nothing more.", many: true,
    hint: "Something else it may read" },
  { id: "readers", short: "Who reads its answers", ask: "Who reads its answers?", help: "This tells AMC how clear and how careful the answers must be.",
    hint: "A person or a team", pills: ["Only me", "My team", "People outside my team"] },
  { id: "never", short: "Never", ask: "What must it never do?", help: "Choose what fits, or add your own.", many: true, hint: "Something else",
    pills: ["Send a message by itself", "Change a record", "Delete a file", "Pay or order anything", "Decide for a person"] },
  { id: "good", short: "A good answer", ask: "When is an answer good?",
    help: "This goes into the plan as its goal. After a test you say yourself if the answer meets it.", hint: "It names the file it comes from.",
    pills: ["It names the file it comes from", "It fits on one page", "It says what it does not know"] }
];
export const LAST = QUESTIONS.length;

/** Nothing is answered: `later` holds the questions a person has put off.
 * @typedef {{ job: string, read: string[], readers: string, never: string[], good: string, later: string[] }} Answers
 * @returns {Answers} */
export const emptyAnswers = () => ({ job: "", read: [], readers: "", never: [], good: "", later: [] });
export const isAnswered = (answers, id) => (Array.isArray(answers[id]) ? answers[id].length > 0 : Boolean(answers[id]));
export const countAnswered = (answers) => QUESTIONS.filter(({ id }) => isAnswered(answers, id)).length;
/** The first question without an answer that was not put off. LAST means: only the name is missing. */
export const nextOpen = (answers) => {
  const at = QUESTIONS.findIndex(({ id }) => !isAnswered(answers, id) && !answers.later.includes(id));
  return at < 0 ? LAST : at;
};
/** An agent whose answers are all there: a change is saved by itself. One that still misses some is asked like a new one. */
export const isSettled = ({ project, filling }) => Boolean(project) && !filling;
export const shown = (value) => (Array.isArray(value) ? value.join(", ") : value);

const lines = (text) => text.split("\n").map((line) => line.trim()).filter(Boolean);

/** An idea of AMC's list that fits this job (GET /a4/starters): its field, its risk and its own rules come with it. */
export const fromIdea = (idea) => ({ field: idea.stationId, risk: idea.riskTier });

/**
 * The answers as the server takes them (POST …/stages/aspire/answers). A question without an answer is left out, so the
 * plan says that it is open. `rules` are sentences that an idea of the list brings along.
 * @param {{ answers: Answers, name: string, field: string, risk: string, rules?: string[] }} given
 */
export function answersToSend({ answers, name, field, risk, rules = [] }) {
  const job = answers.job.trim();
  const reading = !answers.read.length ? null : answers.read.includes(NOTHING) ? READ_NOTHING : READ_ONLY + answers.read.join("; ");
  const pairs = {
    agent: job && `${name.trim()}: ${job}`,
    problem: job,
    goals: job && [job],
    constraints: reading && [reading, ...rules],
    audience: lines(answers.readers),
    forbiddenActions: answers.never,
    successMetrics: lines(answers.good),
    stations: field && [field],
    riskTier: risk,
    governance: risk && (isStrict(risk) ? "regulated" : "standard")
  };
  return Object.entries(pairs).filter(([, value]) => value && value.length > 0).map(([questionId, value]) => ({ questionId, value }));
}

const listOf = (value) => (Array.isArray(value) ? value.map(String) : typeof value === "string" ? lines(value) : []);
const textOf = (value) => (Array.isArray(value) ? value.join("\n") : typeof value === "string" ? value : "");

/** The five answers again, from what the server keeps (revision.spec.answers). Also what an older page wrote.
 * @param {{questionId: string, value: unknown}[]} saved */
export function answersFromPlan(saved) {
  const at = Object.fromEntries(saved.map(({ questionId, value }) => [questionId, value]));
  const limits = listOf(at.constraints);
  const reading = limits.find((line) => line === READ_NOTHING || line.startsWith(READ_ONLY));
  const agent = textOf(at.agent), problem = textOf(at.problem);
  // A name may have a colon of its own, so the job says where the name ends. An older plan has no such pair.
  const cut = problem && agent.endsWith(`: ${problem}`) ? agent.length - problem.length - 2 : agent.indexOf(": ");
  const read = reading === READ_NOTHING ? [NOTHING] : reading ? reading.slice(READ_ONLY.length).split("; ").filter(Boolean) : limits;
  return {
    answers: { ...emptyAnswers(), job: cut < 0 ? problem || agent : agent.slice(cut + 2), read,
      readers: textOf(at.audience), never: listOf(at.forbiddenActions), good: textOf(at.successMetrics) },
    name: cut < 0 ? "" : agent.slice(0, cut),
    field: listOf(at.stations)[0] ?? "",
    risk: textOf(at.riskTier),
    rules: reading ? limits.filter((line) => line !== reading) : []
  };
}

/** Only the answers that are not what the server already keeps, so that a change records nothing else.
 * @param {{questionId: string, value: unknown}[]} before
 * @param {{questionId: string, value: unknown}[]} now */
export function changedAnswers(before, now) {
  const old = new Map(before.map(({ questionId, value }) => [questionId, JSON.stringify(value)]));
  const sent = new Set(now.map(({ questionId }) => questionId));
  const owned = ["agent", "problem", "goals", "constraints", "audience", "forbiddenActions", "successMetrics"];
  return [...now.filter(({ questionId, value }) => old.get(questionId) !== JSON.stringify(value)),
    ...owned.filter((id) => old.has(id) && !sent.has(id)).map((questionId) => ({ questionId, value: null }))];
}
