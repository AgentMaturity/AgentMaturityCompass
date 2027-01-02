import { z } from "zod";
import { applyRedaction, getBuiltInRedactionRules } from "../compliance/privacyRedaction.js";
import type { ConnectorChannel, IntegrationsConfig } from "./integrationSchema.js";

export const connectorEventNames = [
  "APPROVAL_REQUEST_CREATED", "APPROVAL_DECISION_RECORDED", "APPROVAL_QUORUM_MET", "APPROVAL_DENIED",
  "APPROVAL_CANCELLED", "APPROVAL_EXPIRED", "APPROVAL_CONSUMED",
  "INCIDENT_CREATED", "INCIDENT_CLOSED", "GUARD_DENIED", "PASSPORT_VERIFICATION_FAILED", "VERIFICATION_FAILED",
  "UPDATE_POLICY_REFUSED", "PROJECT_WAITING", "WORKSPACE_STOPPED", "AGENT_QUIET", "ANSWER_READY", "QUESTION_WAITING", "SCHEDULE_ENDED", "TEST_FAILED",
  "INTEGRATION_TEST"
] as const;

export const CONNECTOR_RESOURCE_REQUIRED = "DELIVERY_CONNECTOR_RESOURCE_REQUIRED";

const eventNameSchema = z.enum(connectorEventNames);
const timestamp = z.number().int().min(0).max(8_640_000_000_000_000);
const agentId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const eventId = z.string().regex(/^(?:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}|i?tr_[a-f0-9]{32})$/i);
const subjectId = z.string().regex(/^(?:apprreq|incident)_[a-f0-9]{32}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const actionClass = z.enum([
  "READ_ONLY", "WRITE_LOW", "WRITE_HIGH", "DEPLOY", "SECURITY", "FINANCIAL", "NETWORK_EXTERNAL", "DATA_EXPORT", "IDENTITY"
]);
const status = z.enum([
  "PENDING", "QUORUM_MET", "DENIED", "EXPIRED", "CANCELLED", "CONSUMED", "OPEN", "INVESTIGATING",
  "MITIGATED", "RESOLVED", "POSTMORTEM", "CLOSED", "FAILED", "REFUSED", "ANSWERED", "STOPPED"
]);
const severity = z.enum(["low", "medium", "high", "critical", "INFO", "WARN", "CRITICAL"]);
const privacyRules = getBuiltInRedactionRules();

export const connectorMetadataSchema = z.object({
  eventName: eventNameSchema,
  ts: timestamp,
  agentId: agentId.nullable(),
  eventId: eventId.nullable(),
  subjectId: subjectId.nullable(),
  digest: digest.nullable(),
  actionClass: actionClass.nullable(),
  status: status.nullable(),
  sinceTs: timestamp.optional(), untilTs: timestamp.optional(), pendingCount: z.number().int().positive().optional(),
  severity: severity.nullable(),
  /** The chat that a notice is about. It stands in the link only, and only its person can open it. */
  chatId: digest.optional()
}).strict();

export type ConnectorMetadata = z.infer<typeof connectorMetadataSchema>;

function validated(schema: z.ZodType<string>, value: unknown): string | null {
  const result = schema.safeParse(value);
  return result.success ? result.data : null;
}

export function isConnectorChannel(channel: IntegrationsConfig["integrations"]["channels"][number]): channel is ConnectorChannel {
  return channel.type !== "webhook" && channel.type !== "slack_webhook";
}

export function isConnectorFollowup(eventName: string): boolean {
  return eventName === "APPROVAL_DECISION_RECORDED" || eventName === "APPROVAL_QUORUM_MET"
    || eventName === "APPROVAL_DENIED" || eventName === "APPROVAL_CANCELLED" || eventName === "APPROVAL_EXPIRED"
    || eventName === "APPROVAL_CONSUMED" || eventName === "INCIDENT_CLOSED";
}

export function isConnectorResourceId(channel: ConnectorChannel, value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (channel.type === "jira") {
    return /^[A-Z][A-Z0-9_]{1,9}-[1-9][0-9]{0,15}$/.test(value) && value.startsWith(`${channel.projectKey}-`);
  }
  return channel.type === "servicenow" && /^[a-f0-9]{32}$/i.test(value);
}

function eventSubject(eventName: string, details: Record<string, unknown>): string | null {
  const candidate = eventName.startsWith("APPROVAL_") ? validated(subjectId, details.approvalRequestId)
    : eventName.startsWith("INCIDENT_") ? validated(subjectId, details.incidentId) : null;
  if (candidate?.startsWith("apprreq_") && eventName.startsWith("APPROVAL_")) return candidate;
  if (candidate?.startsWith("incident_") && eventName.startsWith("INCIDENT_")) return candidate;
  return null;
}

export function connectorMetadata(event: {
  eventName: string;
  ts: number;
  agentId: string;
  summary?: string;
  details?: Record<string, unknown>;
}): ConnectorMetadata | null {
  const details = event.details ?? {};
  const candidateAgentId = validated(agentId, event.agentId);
  const safeAgentId = candidateAgentId !== null && applyRedaction(candidateAgentId, privacyRules) === candidateAgentId
    ? candidateAgentId : null;
  const result = connectorMetadataSchema.safeParse({
    eventName: event.eventName,
    ts: event.ts,
    ...(typeof details.sinceTs === "number" && { sinceTs: details.sinceTs }),
    ...(typeof details.untilTs === "number" && { untilTs: details.untilTs }),
    ...(typeof details.pendingCount === "number" && { pendingCount: details.pendingCount }),
    ...(digest.safeParse(details.chatId).success && { chatId: details.chatId }),
    agentId: safeAgentId,
    eventId: validated(eventId, details.eventId) ?? validated(eventId, details.auditEventId),
    subjectId: eventSubject(event.eventName, details),
    digest: validated(digest, details.requestDigestSha256) ?? validated(digest, details.incidentHash)
      ?? validated(digest, details.eventHash) ?? validated(digest, details.digest),
    actionClass: validated(actionClass, details.actionClass),
    status: validated(status, details.status) ?? validated(status, details.state),
    severity: validated(severity, details.severity) ?? validated(severity, details.riskTier)
  });
  return result.success ? result.data : null;
}

const titles: Record<ConnectorMetadata["eventName"], string> = {
  APPROVAL_REQUEST_CREATED: "AMC approval requested",
  APPROVAL_DECISION_RECORDED: "AMC approval decision recorded",
  APPROVAL_QUORUM_MET: "AMC approval quorum met",
  APPROVAL_DENIED: "AMC approval denied",
  APPROVAL_CANCELLED: "AMC approval cancelled",
  APPROVAL_EXPIRED: "AMC approval expired",
  APPROVAL_CONSUMED: "AMC approval consumed",
  INCIDENT_CREATED: "AMC incident opened",
  INCIDENT_CLOSED: "AMC incident closed",
  GUARD_DENIED: "AMC guard denied an action",
  PASSPORT_VERIFICATION_FAILED: "AMC passport verification failed",
  VERIFICATION_FAILED: "AMC verification failed",
  UPDATE_POLICY_REFUSED: "AMC update policy refused an action",
  PROJECT_WAITING: "A project needs a decision",
  WORKSPACE_STOPPED: "Work through AMC was stopped",
  AGENT_QUIET: "An agent missed its expected record",
  ANSWER_READY: "A question to an AI has ended",
  QUESTION_WAITING: "An AI waits for you",
  SCHEDULE_ENDED: "A question by plan has ended",
  TEST_FAILED: "Tests by plan did not pass",
  INTEGRATION_TEST: "AMC integration test"
};

const noticePages: Partial<Record<ConnectorMetadata["eventName"], { path: string; label: string }>> = {
  WORKSPACE_STOPPED: { path: "home", label: "Home" },
  AGENT_QUIET: { path: "fleet", label: "Agents" },
  ANSWER_READY: { path: "evidence", label: "Evidence" },
  QUESTION_WAITING: { path: "chat", label: "Chat" },
  SCHEDULE_ENDED: { path: "schedules", label: "Schedules" },
  TEST_FAILED: { path: "fleet", label: "Agents" },
  PROJECT_WAITING: { path: "approvals", label: "Approvals" }
};

const pageOf = (event: ConnectorMetadata) => event.chatId ? { path: "chat", label: "Chat" } : noticePages[event.eventName];

function linkBack(baseUrl: string, event: ConnectorMetadata): string {
  const link = new URL(baseUrl);
  const page = pageOf(event);
  if (page) link.pathname = link.pathname.replace(/\/$/, "") + "/console/" + page.path;
  if (event.eventName.startsWith("APPROVAL_") && event.subjectId?.startsWith("apprreq_")) {
    link.pathname = `${link.pathname.replace(/\/$/, "")}/console/approvals`;
    link.searchParams.set("approval", event.subjectId);
  }
  if (event.chatId) for (const [key, value] of [["agent", event.agentId], ["chat", event.chatId]] as const) if (value) link.searchParams.set(key, value);
  return link.toString();
}

function facts(event: ConnectorMetadata): Array<{ title: string; value: string }> {
  const pairs = [
    ["Event", event.eventName], ["Time (UTC)", new Date(event.ts).toISOString()], ["Agent ID", event.agentId],
    ["Event ID", event.eventId], ["Record ID", event.subjectId], ["SHA-256", event.digest], ["Action class", event.actionClass],
    ["Status", event.status], ["Severity", event.severity]
  ] as const;
  const fields: Array<{ title: string; value: string }> = pairs.flatMap(([title, value]) => value === null ? [] : [{ title, value }]);
  if (event.sinceTs !== undefined) fields.push({ title: "Since (UTC)", value: new Date(event.sinceTs).toISOString() });
  if (event.sinceTs !== undefined && event.untilTs !== undefined)
    fields.push({ title: "Minutes waiting at dispatch", value: String(Math.max(0, Math.floor((event.ts - event.sinceTs) / 60_000))) });
  if (event.untilTs !== undefined) fields.push({ title: "Until (UTC)", value: new Date(event.untilTs).toISOString() });
  if (event.pendingCount && event.pendingCount > 1) fields.push({ title: "Waiting", value: String(event.pendingCount) });
  return fields;
}

function jiraRequest(channel: Extract<ConnectorChannel, { type: "jira" }>, event: ConnectorMetadata, text: string, resourceId?: string, deliveryId?: string) {
  // Jira Cloud REST v3 Issues, “Create issue”, and Issue comments, “Add comment”.
  const description = { type: "doc", version: 1, content: text.split("\n").map(line => ({
    type: "paragraph", content: [{ type: "text", text: line }]
  })) };
  if (isConnectorFollowup(event.eventName)) {
    if (!isConnectorResourceId(channel, resourceId)) throw new Error(CONNECTOR_RESOURCE_REQUIRED);
    return { path: `/rest/api/3/issue/${resourceId}/comment`, body: { body: description } };
  }
  return {
    path: "/rest/api/3/issue",
    body: { fields: { project: { key: channel.projectKey }, issuetype: { id: channel.issueTypeId },
      summary: titles[event.eventName], description, ...(deliveryId ? { labels: [deliveryId] } : {}) } }
  };
}

function serviceNowRequest(channel: Extract<ConnectorChannel, { type: "servicenow" }>, event: ConnectorMetadata, text: string, resourceId?: string, deliveryId?: string) {
  // ServiceNow Table API, “Table - POST /now/table/{tableName}” and “Table - PATCH /now/table/{tableName}/{sys_id}”.
  if (isConnectorFollowup(event.eventName)) {
    if (!isConnectorResourceId(channel, resourceId)) throw new Error(CONNECTOR_RESOURCE_REQUIRED);
    return { path: `/api/now/table/incident/${resourceId}`, method: "PATCH" as const, body: { work_notes: text } };
  }
  return { path: "/api/now/table/incident", method: "POST" as const, body: {
    short_description: titles[event.eventName],
    description: text,
    ...(deliveryId || event.subjectId ? { correlation_id: deliveryId ?? event.subjectId } : {})
  } };
}

const whereTo = (event: ConnectorMetadata): string => pageOf(event)?.label ?? (event.eventName.startsWith("APPROVAL_") ? "Approvals" : "Home");
const openIt = (event: ConnectorMetadata, link: string): string => link ? `Open AMC: ${link}` : `Open ${whereTo(event)} in AMC.`;

/** Slack incoming webhooks, “Sending messages using incoming webhooks”. These three characters begin a link or a mention there. */
function slackText(event: ConnectorMetadata, link: string): string {
  const plain = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return [`*${titles[event.eventName]}*`, ...facts(event).map(({ title, value }) => plain(`${title}: ${value}`)), plain(openIt(event, link))].join("\n");
}

function teamsCard(event: ConnectorMetadata, link: string) {
  // Microsoft Teams Create an Incoming Webhook, “Create Webhooks using Workflows” and “Example”.
  return { type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", contentUrl: null, content: {
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    type: "AdaptiveCard",
    version: "1.2",
    body: [
      { type: "TextBlock", text: titles[event.eventName], weight: "Bolder", wrap: true },
      { type: "FactSet", facts: facts(event) },
      ...(!link ? [{ type: "TextBlock", text: "Open " + whereTo(event) + " in AMC.", wrap: true }] : [])
    ],
    actions: link ? [{ type: "Action.OpenUrl", title: "Open AMC", url: link }] : []
  } }] };
}

export function buildConnectorRequest(channel: ConnectorChannel, event: ConnectorMetadata, resourceId?: string, deliveryId?: string): {
  url: string;
  method: "POST" | "PATCH";
  body: string;
  headers: Record<string, string>;
} {
  const link = channel.linkBaseUrl ? linkBack(channel.linkBaseUrl, event) : "";
  const { chatId: _inTheLink, ...told } = event, details = { ...told, link };
  let url = new URL(channel.url).toString(), method: "POST" | "PATCH" = "POST", body: object;
  switch (channel.type) {
    case "jira": {
      const request = jiraRequest(channel, event, ticketText(event, link, deliveryId), resourceId, deliveryId);
      url = new URL(request.path, url).toString();
      body = request.body;
      break;
    }
    case "servicenow": {
      const request = serviceNowRequest(channel, event, ticketText(event, link, deliveryId), resourceId, deliveryId);
      url = new URL(request.path, url).toString();
      method = request.method;
      body = request.body;
      break;
    }
    case "teams":
      url = new URL(url).origin;
      body = teamsCard(event, link);
      break;
    case "slack":
      url = new URL(url).origin;
      body = { text: slackText(event, link) };
      break;
    case "web":
      // `text` is what most services that take a web address show as the message.
      url = new URL(url).origin;
      body = { type: "AMC_OPS_EVENT", text: `${titles[event.eventName]}. ${openIt(event, link)}`, ...details };
      break;
    case "splunk_hec":
      // Splunk Format events for HTTP Event Collector, “Example 4: cURL statement with authorization header”.
      url = new URL("/services/collector/event", url).toString();
      body = { time: event.ts / 1000, source: "amc", sourcetype: "amc:ops", event: details };
      break;
    case "https_json":
      body = { type: "AMC_OPS_EVENT", ...details };
      break;
  }
  return {
    url, method,
    body: JSON.stringify(body, (_key, value: unknown) => typeof value === "string" ? applyRedaction(value, privacyRules) : value),
    headers: { "content-type": "application/json", accept: "application/json" }
  };
}

function ticketText(event: ConnectorMetadata, link: string, deliveryId?: string): string {
  return [titles[event.eventName], ...facts(event).map(({ title, value }) => `${title}: ${value}`),
    ...(deliveryId ? [`Delivery ID: ${deliveryId}`] : []), `Open AMC: ${link}`].join("\n");
}
