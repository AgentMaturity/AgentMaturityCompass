/** /api/v1/schedules and the tests by plan in Studio's API description. src/api/schedulesRouter.ts and src/api/nightTestsRouter.ts answer it and docs/HELPERS.md explains it. */
import { flag, full, integer, list, object, only, protectedEndpoints, text, type Paths } from "./protectedOpenapi.js";

const orNull = (type: string, description: string) => ({ type: [type, "null"], description });
const day = { ...text, pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, time = { ...text, pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" };
const ms = (description: string) => ({ ...integer, description: `${description} In milliseconds since 1970.` });
const digest = { ...text, description: "The fingerprint of the signed list that the person saw. A list that changed since then is refused." };
const run = full({ taskId: orNull("string", "The chat with the answer. Null when it is the chat of another owner."), at: ms("When it asked."), result: { ...text, enum: ["asking", "answered", "stopped", "failed"] } });
const plan = full({
  id: text, question: text, agentId: text, ownerUserId: { ...text, description: "The owner who signed it." }, provider: text, model: orNull("string", "Null for the usual one of this AI."),
  when: { oneOf: [full({ kind: { const: "once" }, at: integer }), full({ kind: { const: "days" }, days: { ...list(integer), description: "0 is Sunday." }, hour: integer, minute: integer }), full({ kind: { const: "every" }, ms: integer })] },
  timeZone: orNull("string", "Null for a plan that counts hours."), until: ms("The end of its last day."), times: { ...integer, description: "How many times it may ask." }, maxTokens: integer,
  reads: { oneOf: [full({ toolsDigest: { ...text, description: "The fingerprint of the signed list of tools that counted when an owner signed. Another list needs a new signature." }, maxSteps: { ...integer, description: "The most steps for one answer." } }), { type: "null" }],
    description: "Set when the plan may read the files of this folder. It never changes a file, runs a command or uses the web. Null when it opens no file." },
  state: { ...text, enum: ["on", "paused", "asking", "over", "failed", "look"] }, next: orNull("integer", "The next time, or null."), why: orNull("string", "What stops it now though it is on."),
  runs: { oneOf: [list(run), { type: "null" }], description: "What it did since it was signed, the last one first. Null when the record does not read." },
  editable: { ...flag, description: "False for a plan from the terminal that the form cannot show." }, signed: { ...text, description: "The signed text." }, fingerprint: text
});
const listed = { digest, plans: list(plan) };
const refused = {
  "400": { description: "AMC cannot use one of the values, or the password is missing. The error says which one." },
  "403": { description: "Not an owner who signed in at this computer, a wrong password, or records that do not verify." },
  "409": { description: "The list changed meanwhile, or something stops plans here. The error says what." }
};
const lastTests = { ...ms("When they began."), type: ["integer", "null"] };
const own = full({ id: text, state: { ...text, enum: ["on", "paused", "over", "damaged"] }, last: orNull("integer", "When it ran last."), next: orNull("integer", "When it runs next."), result: orNull("string", "How the last run ended: OK, ERROR or SKIPPED."), words: text });
const outcome = { ...text, enum: ["running", "passed", "failed", "unfinished", "stopped"] }, why = { ...text, enum: ["night", "change"] };
const everything = full({ studio: list(own), online: list(own), tests: full({ damaged: flag, seen: { ...digest, description: "The fingerprint of the signed list of tests by plan, empty when there is none." },
  plans: list(full({ agentId: text, name: { ...text, description: "What people call the agent." }, on: flag, next: orNull("integer", "When it tests next."), waits: orNull("string", "Why it waits, or null."),
    last: { oneOf: [object({ startedTs: integer, endedTs: lastTests, why, result: outcome, words: text }), { type: "null" }] } })) }) });
const which = { ...text, enum: ["score", "short", "all"], description: "The score alone, the score and three attack tests, or the score and all attack tests." };
const nightly = full({ damaged: flag, seen: digest, missing: orNull("string", "Why AMC cannot test this agent by itself yet."),
  last: { oneOf: [full({ at: integer, why, result: outcome, words: text }), { type: "null" }] },
  plan: { oneOf: [full({ on: flag, hour: { oneOf: [full({ time, timeZone: text }), { type: "null" }] }, afterChange: flag, tests: which, model: orNull("string", "The AI that the attack tests ask."),
    next: orNull("integer", "When it tests next."), waits: orNull("string", "Why it waits, or null.") }), { type: "null" }] } });
const fall = { type: ["number", "null"], minimum: 0.1, maximum: 5 };
const limits = { oneOf: [only({ overall: { ...fall, description: "How far the score may fall. Null when it does not count." }, area: { ...fall, description: "How far one area may fall." },
  evidence: { type: ["number", "null"], minimum: 1, maximum: 100, description: "How many points of 100 the evidence may fall." } }), { type: "null" }], description: "Null when nobody watches the score." };
const watched = full({ damaged: flag, seen: { ...digest, description: "The fingerprint of the signed rules, empty when there are none." }, limits, tell: { ...flag, description: "Whether a message place hears of a drop too." },
  places: { ...list(text), description: "The message places that an owner set up." }, others: { ...integer, description: "Other signed rules for scores." }, usual: limits, scores: { ...integer, description: "How many scores the next one can be compared with." },
  warning: orNull("string", "The open warning about this agent.") });
const write = { method: "POST" as const, sessionOnly: true, nativeIntent: true, responses: refused };

export function schedulesOperations(): Paths {
  return protectedEndpoints("Schedules", [
    { method: "GET", path: "/schedules", sessionOnly: true, summary: "Read the plans that ask an AI at set times, with their answers",
      data: full({ ...listed, off: orNull("string", "Why no plan starts in this workspace, or null."), mostTimes: integer, mostTokens: integer,
        files: { ...full({ folder: { ...text, description: "The name of the folder." }, why: orNull("string", "Why no plan can read the files of this folder now, or null."), usualSteps: integer, mostSteps: integer }), description: "Whether a plan can read the files of this folder, and how many steps one answer may take." },
        ais: { ...list(full({ id: text, needsModel: { ...flag, description: "Whether the plan has to name a model." }, models: list(full({ id: text, name: text })), usualTokens: integer })), description: "The AIs that can answer while nobody is there." } }) },
    { ...write, path: "/schedules", summary: "Sign a new or changed plan and switch it on", description: "AMC checks the plan first and the password last. The answer is the new list.", data: full({ ...listed, id: text }),
      body: object({ digest, id: { ...text, description: "The plan that changes. Leave it out for a new one." }, agentId: text, question: text, provider: text, model: orNull("string", "Null for the usual one."),
        maxTokens: orNull("integer", "The longest answer. Null for the usual one."), timeZone: { ...text, description: "Like Europe/Berlin." },
        when: { oneOf: [only({ kind: { const: "once" }, day, time }), only({ kind: { const: "days" }, days: list(integer), time }), only({ kind: { const: "hours" }, hours: integer })] },
        until: orNull("string", "The last day. Null for a single question."), times: orNull("integer", "How many times, 32 at most. Null for a single question."), password: text,
        readsFolder: { const: true, description: "The plan may read the files of this folder, and nothing more. Leave it out for a plan that opens no file." }, maxSteps: orNull("integer", "The most steps for one answer of such a plan. Null for the usual number.") },
      ["digest", "agentId", "question", "provider", "model", "maxTokens", "timeZone", "when", "until", "times", "password"]) },
    { ...write, path: "/schedules/step", summary: "Pause a plan, let it go on, remove it, or ask now", description: "Going on needs the password. The answer is the new list, or the chat of the question that AMC asks now.",
      data: { oneOf: [full({ ...listed, id: text }), full({ taskId: text })] },
      body: { ...object({ id: text, what: { ...text, enum: ["pause", "go-on", "remove", "start"] }, digest, password: text }, ["id", "what", "digest"]), additionalProperties: false } },
    { method: "GET", path: "/schedules/all", sessionOnly: true, summary: "Read what else AMC does by itself: the plans of Studio, the tests by plan and the online tests", data: everything },
    { ...write, path: "/schedules/all", summary: "Pause a plan of Studio, or let it go on", data: everything, body: only({ id: { ...text, enum: ["forecast", "prompt", "assurance", "audit", "value"] }, on: flag }) },
    { method: "GET", path: "/agents/{id}/tests-plan", sessionOnly: true, summary: "Read when AMC tests this agent by itself, and what came out last", data: nightly },
    { ...write, path: "/agents/{id}/tests-plan", summary: "Sign a plan for the tests of this agent, or pause it", description: "Attack tests ask the AI and can cost money, so a plan needs the password. An agent without a score is refused.", data: nightly,
      body: { oneOf: [only({ what: { const: "save" }, seen: digest, time: { ...time, type: ["string", "null"] }, timeZone: text, afterChange: flag, tests: which, model: orNull("string", "Needed for attack tests."), password: text }), only({ what: { const: "pause" }, seen: digest })] } },
    { method: "GET", path: "/agents/{id}/score-limits", sessionOnly: true, summary: "Read which drop of a score counts, and the open warning about this agent", data: watched },
    { ...write, path: "/agents/{id}/score-limits", summary: "Look at limits for a drop of the score, or sign them", description: "Without approve AMC writes nothing and answers with the text and its fingerprint. The limits hold for all agents of the workspace.",
      data: { oneOf: [full({ saved: flag, fingerprint: text, text }), watched] }, body: { ...object({ limits, tell: flag, seen: digest, approve: { ...text, description: "The fingerprint of the text that the person looked at." } }, ["limits", "tell", "seen"]), additionalProperties: false } }
  ]);
}
