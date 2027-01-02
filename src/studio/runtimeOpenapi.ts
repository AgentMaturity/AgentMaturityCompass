import { flag, integer, object, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const id = { ...text, pattern: "^[A-Za-z0-9._:-]{1,128}$" };
const time = { type: "string", format: "date-time" };
const amount = { type: ["number", "null"] };
const cost = { requests: integer, usd: amount, estimate: flag, unknownRequests: integer };
const buckets = { type: "array", items: object({ key: text, ...cost }) };
const alive = { enum: [true, false, "unknown"] };
const hours = { type: ["integer", "null"], minimum: 1, maximum: 168 };
const agent = { agentId: text };
const dayCount = { ...integer, minimum: 1, maximum: 3650 };
const details = object({ name: { ...text, maxLength: 60 }, endDays: { ...dayCount, description: "A new note ends after this many days." }, reviewDays: { ...dayCount, description: "A person looks at a new note again after this many days. Fewer than endDays." },
  seen: { ...text, pattern: "^[a-f0-9]{64}$", description: "The fingerprint of the signed file that the person saw." } }, ["name", "endDays", "reviewDays", "seen"]);
const limit = { ...integer, default: 25 };
const orgRun = { redacted: { ...flag, default: true } };
const lifecycle = { ...agent, redacted: { ...flag, default: false, description: "Set true to receive a redacted artifact." } };
const notFound = { "404": { description: "No matching record." } };
const reason = { ...text, pattern: "\\S", minLength: 1, maxLength: 500 };
const list = (items: object) => ({ type: "array", items });
const freeze = object({ active: flag, incidentIds: stringList,
  incidents: list(object({ incidentId: id, createdTs: integer, reason: text, frozenBy: text })) });
const stop = { killId: id, scope: object({ kind: text, id }), mode: text, reason: text, issuedBy: text, issuedTs: integer };
const release = { incidentId: id, releasedBy: text, releasedTs: integer };

export function runtimeOperations(): Paths {
  return {
    ...protectedEndpoints("Runtime controls", [
      { method: "GET", path: "/usage", summary: "Read recorded AI spending by local day, company, model and agent",
        description: "From local month start to now by default. Excludes trials and questions from your own programs. Unknown prices stay null. Check the window for the time of the last calculation.",
        query: { since: time, until: time }, data: object({ known: flag, reason: text, note: text, window: object({ since: time, until: time, dayBasis: { const: "local" } }),
          total: object(cost), company: buckets, model: buckets, agent: buckets, day: buckets, leftOut: integer,
          pairs: { type: "array", items: object({ ...agent, provider: text, ...cost }) } }, ["known"]) },
      { method: "GET", path: "/runtime/now", summary: "Check open work and actions with no recorded end",
        data: object({ generatedTs: integer, complete: flag, working: integer, unknownEnds: integer,
          tasks: { type: "array", items: object({ ...agent, alive, state: text, mine: flag, chat: flag, startedTs: { type: ["integer", "null"] }, sinceTs: { type: ["integer", "null"] },
            helpers: { type: "array", items: object({ startedTs: integer, id: text, name: text }, ["startedTs"]) }, taskId: text, detached: flag },
            ["agentId", "alive", "state", "mine", "chat", "startedTs", "sinceTs", "helpers"]) },
          actions: { type: "array", items: object({ ...agent, toolName: text, actionClass: text, state: text, startedTs: integer, heartbeatTs: { type: ["integer", "null"] }, alive, command: flag, taskId: text },
            ["agentId", "toolName", "actionClass", "state", "startedTs", "heartbeatTs", "alive", "command"]) } }) },
      { method: "GET", path: "/console/today", summary: "See work recorded since local midnight or a time in milliseconds",
        description: "until ends the window. Without it the window ends now.",
        query: { since: integer, until: integer }, data: object({ agents: { type: "array", items: object({ ...agent, changes: integer, asked: integer, refused: integer,
          lastSeenTs: integer, spans: { type: "array", items: object({ from: integer, to: integer, kind: text }) } }) },
          last: { type: "array", items: object({ ...agent, ts: integer, what: text, by: text }) }, complete: flag,
          problems: { type: "array", items: object({ sessionId: text, code: text, reason: text }) } }) },
      { method: "GET", path: "/console/limits-today", summary: "Read use of this agent's limits, kept for up to a minute",
        query: agent, requiredQuery: ["agentId"], data: object({ ...agent, generatedTs: integer, ok: flag, reasons: stringList, usage: object({ daily: {}, minute: {} }) }) },
      { method: "POST", path: "/fleet/quiet", summary: "Set how often an agent should have a record, or clear the interval with null",
        sessionOnly: true, nativeIntent: true, body: { ...object({ ...agent, everyHours: hours }, ["agentId", "everyHours"]), additionalProperties: false },
        data: object({ ...agent, everyHours: hours }), responses: { "409": { description: "AMC could not sign the change." } } },
      { method: "GET", path: "/approvals/standing", summary: "List the steps that run without a question in a chat of yours",
        description: "Each one stands on a signed yes for the whole chat. Owners read all of them.", query: { sessionId: text },
        data: object({ smallChanges: { ...object({ id: text, givenBy: text, from: time }), type: ["object", "null"], description: "The owner who lets people allow small changes for a chat in this folder, or null." },
          noSmallChanges: { ...text, description: "Only where nobody can allow them, for example in a folder for regulated work: the reason in words." },
          steps: list(object({ id: text, covers: { enum: ["step", "small-changes", "commands"] }, sessionId: text, ...agent, agentName: text, command: { type: ["string", "null"] }, folder: { type: ["string", "null"] }, tool: { type: ["string", "null"], description: "The tool of a tool program that this yes covers, or null for a command." },
          givenBy: text, mine: flag, from: time, until: time })),
          others: { ...list(object({ id: { type: ["string", "null"] }, covers: { enum: ["exception", "note", "rule"] }, words: text, until: { ...time, type: ["string", "null"] } })), description: "Owners only, and only without sessionId: signed exceptions from a rule, the notes that work in a terminal was started with, and the commands that a signed rule lets run. A note has no id, because it ends with that work. A rule has no id and no last day: an owner takes it out of the signed list." } }) },
      { method: "GET", path: "/approvals/standing/earlier", summary: "Read what earlier answers of the last 30 days say", query: { ...agent, approvalRequestId: text },
        description: "With agentId and approvalRequestId: line, one sentence about earlier answers to the same step, or null. Without them: for owners, ideas for fewer questions, and how the reader answered. Owners and auditors read everybody. It writes nothing.",
        data: object({ line: { type: ["string", "null"] }, ideas: { ...object({ shown: list(object({ command: text, folder: text, words: text, mayRule: { type: "boolean", description: "A signed rule can let exactly this command run in every chat." } })), others: integer, unread: integer }), type: ["object", "null"] },
          answers: list(object({ who: { type: ["string", "null"], description: "null: the reader." }, words: text })), partly: flag }) },
      { method: "POST", path: "/approvals/standing", summary: "Let small changes run without a question in a chat of yours", nativeIntent: true, sessionOnly: true,
        description: "For the person whose chat it is, when they may say yes to such a change alone and an owner allowed it for this folder. It ends with the chat, when the signed rules change, and after 8 hours. A stopped answer does not end it. A signed record names the chat and the person.",
        body: { ...object({ sessionId: text }, ["sessionId"]), additionalProperties: false }, data: object({ id: text, until: time }), responses: { "409": { description: "The reason in words: nobody allowed it here, the rules ask more people, or the chat asks before every step." } } },
      { method: "POST", path: "/approvals/standing/small-changes", summary: "Let people allow small changes for a chat in this folder", nativeIntent: true,
        description: "Owners only. It runs nothing by itself.", body: { ...object({ weaker: { const: true } }, ["weaker"]), additionalProperties: false }, data: object({ id: text, givenBy: text, from: time }),
        responses: { "409": { description: "This folder is for regulated work, so AMC asks before each change." } } },
      { method: "POST", path: "/approvals/standing/{id}/end", summary: "Ask again before this step", nativeIntent: true, responses: notFound,
        description: "It works at once. The id can also be one of a signed exception, for owners. With the id of smallChanges, an owner ends that permission and every yes that stands on it. signed is false when AMC could not sign the end.", data: object({ ended: { const: true }, signed: flag }) },
      { method: "GET", path: "/agents/{id}/details", sessionOnly: true, summary: "Read the name of an agent and how long its notes last", data: details, responses: notFound },
      { method: "POST", path: "/agents/{id}/details", sessionOnly: true, nativeIntent: true, summary: "Change the name of an agent and how long its new notes last",
        description: "AMC signs the file of the agent again. The inner name and all old records and notes stay as they are.",
        body: { ...details, additionalProperties: false }, data: details,
        responses: { ...notFound, "409": { description: "Another agent has the name, the file changed meanwhile, or its signature does not fit." } } },
      { method: "GET", path: "/agents/{id}/counts", summary: "Count work since the latest recorded production deployment or rollback",
        query: { since: { const: "release" } }, requiredQuery: ["since"], responses: notFound,
        data: object({ since: integer, sessions: integer, actions: integer, asked: integer, refused: integer, unknownEnds: integer, complete: flag }) },
      { method: "GET", path: "/agents/{id}/day", summary: "Read one agent's records between two times in milliseconds or ISO format",
        query: { from: text, to: text }, requiredQuery: ["from", "to"],
        data: object({ strengths: stringList, marks: { type: "array", items: object({ ts: integer, kind: text }) }, first: { type: ["integer", "null"] },
          last: { type: ["integer", "null"] }, count: integer, complete: flag }) },
      { method: "GET", path: "/runtime/kill-switch", summary: "Check active stops and unverifiable records",
        query: { ended: { ...integer, minimum: 1, maximum: 100 } },
        data: object({ active: flag, kills: list(object({ ...stop, signature: text, incidentId: { anyOf: [id, { type: "null" }] } })),
          ended: list(object({ ...stop, ...release, releaseReason: text })), unverifiable: integer }, ["active", "kills", "unverifiable"]),
        responses: { "400": { description: "KILL_HISTORY_LIMIT" }, "503": { description: "KILL_UNAVAILABLE" } } },
      { method: "POST", path: "/runtime/kill-switch", summary: "Stop new effects or all work in a chosen scope", status: 201,
        description: "Omitting scope applies the stop to the workspace. Name an incident to bind the stop to that record. stop_new_effects still allows model calls and read-only tools, even in provider scope. Use stop_all to block model calls in scope.",
        data: object({ killId: id, mode: text, reason, incidentId: { anyOf: [id, { type: "null" }] } }, ["killId", "mode", "reason"]),
        body: object({ scope: object({ kind: { enum: ["workspace", "agent", "tool_class", "provider"] }, id }, ["kind", "id"]),
          mode: { enum: ["stop_new_effects", "stop_all"] }, reason, incidentId: id }, ["mode", "reason"]),
        responses: { "400": { description: "KILL_REASON_REQUIRED or KILL_INVALID. A stop is refused when no action could ever match its scope." } } },
      { method: "POST", path: "/runtime/kill-switch/release", summary: "Release an active stop against its incident",
        sessionOnly: true, status: 201, description: "Sign in as an owner. Use the incident linked to the stop if one was recorded. Releasing an agent stop_all does not resume a suspended agent. Check its lifecycle before starting more work.",
        data: object({ killId: id, ...release, reason, release: { const: true } }, ["killId", "incidentId", "release"]),
        body: object({ killId: id, incidentId: id, reason }, ["killId", "incidentId"]),
        responses: { "400": { description: "KILL_REASON_REQUIRED, KILL_NOT_ACTIVE, KILL_REPORT_MISMATCH or KILL_NOT_SIGNED." } } },
      { method: "GET", path: "/runtime/tool-rates", summary: "Measure observed tool use in a time window",
        query: { ...agent, window: { ...text, default: "24h", description: "A positive count of minutes, hours or days, for example 30m." } } },
      { method: "GET", path: "/fleet/inventory", summary: "List agents with cost and status",
        data: object({ agents: list(object({ ...agent, freeze: { anyOf: [freeze, { type: "null" }] } })) }),
        query: { light: { const: "1", description: "Leave out costs. Use without CSV options." }, window: { ...text, description: "A positive duration such as 30s, 45m, 12h or 30d." },
          format: { const: "csv", description: "Download a CSV file." }, include: { const: "csv", description: "Include CSV in JSON." } },
        successContent: { "text/csv": { schema: text } } },
      { method: "POST", path: "/fleet/freeze", summary: "Freeze one agent", status: 201,
        description: "Keep the returned stop ID. An owner can lift the freeze in Studio or at the terminal.",
        body: object({ agentId: reason, reason }, ["agentId", "reason"]) },
      { method: "GET", path: "/fleet/freeze/status", summary: "Check an agent's active stops", query: agent, data: freeze },
      ...["fleet", "drift"].map(area => ({ method: "POST" as const, path: "/" + area + "/freeze/lift", sessionOnly: true,
        summary: "Lift an agent's manual stops or a specific rule stop",
        body: object({ ...agent, incidentId: id, reason }, ["agentId", "incidentId", "reason"]),
        data: object({ lifted: flag, liftedIds: stringList }),
        responses: { ...notFound, "409": { description: "FREEZE_NOT_ACTIVE" }, "503": { description: "FREEZE_LIFT_INCOMPLETE. Some stops ended. Read the status again." } } })),
      { method: "GET", path: "/governor/outcomes", summary: "Inspect action policy outcomes for an agent", query: agent,
        responses: { "409": { description: "PLAN_UNCHECKED. The plan of this agent does not check out, so it gets no tools." } } }
    ]),
    ...protectedEndpoints("Run history", [
      { method: "GET", path: "/imports/{importId}", summary: "Inspect an imported evidence manifest", responses: notFound },
      { method: "GET", path: "/lifecycle/surfaces", summary: "List the stages of a lifecycle run" },
      { method: "GET", path: "/lifecycle/runs", summary: "List recent lifecycle runs", query: { ...agent, limit } },
      { method: "GET", path: "/lifecycle/latest", summary: "Read the latest lifecycle run, if any", query: lifecycle },
      { method: "GET", path: "/lifecycle/runs/{selector}", summary: "Read a selected lifecycle run", query: lifecycle, responses: notFound },
      { method: "GET", path: "/org/roles", summary: "List roles available for an organization run" },
      { method: "GET", path: "/org/runs", summary: "List recent organization runs", query: { ...orgRun, limit } },
      { method: "GET", path: "/org/runs/{selector}", summary: "Read an organization run and its summary", query: orgRun, responses: notFound },
      { method: "POST", path: "/org/runs", summary: "Run the organization workflow for selected roles", status: 201,
        body: object({ roles: { oneOf: [text, stringList] }, goal: text, orgRunId: text,
          heartbeatPolicy: object({ intervalMinutes: integer, maxStaleMinutes: integer, plateauAfterHeartbeats: integer }) }) }
    ])
  };
}
