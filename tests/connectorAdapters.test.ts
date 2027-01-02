import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildConnectorRequest,
  connectorMetadata,
  connectorMetadataSchema,
  isConnectorChannel,
  isConnectorFollowup,
  isConnectorResourceId
} from "../src/integrations/connectorAdapters.js";
import {
  connectorChannelSchema,
  integrationChannelSchema,
  type ConnectorChannel
} from "../src/integrations/integrationSchema.js";

const incidentId = "incident_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const approvalRequestId = "apprreq_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const digest = "b".repeat(64);
const eventId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const ts = 1_800_000_000_123;
const secret = `ghp_${"Fake".repeat(9)}`;
const prompt = "PLANTED_PROMPT_MARKER";
const common = {
  id: "notify",
  enabled: true,
  secretRef: "vault:integrations/notify/credential",
  linkBaseUrl: "https://amc.example/w/regulatory"
};
const channels: Record<ConnectorChannel["type"], ConnectorChannel> = {
  jira: { ...common, type: "jira", url: "https://jira.example", projectKey: "AMC", issueTypeId: "10001" },
  servicenow: { ...common, type: "servicenow", url: "https://now.example" },
  teams: { ...common, type: "teams", url: "https://teams.example" },
  slack: { ...common, type: "slack", url: "https://hooks.slack.example" },
  web: { ...common, type: "web", url: "https://news.example" },
  splunk_hec: { ...common, type: "splunk_hec", url: "https://splunk.example:8088", port: 8088 },
  https_json: { ...common, type: "https_json", url: "https://sink.example/amc/events" }
};

function metadata(eventName: string, details: Record<string, unknown>, agentId = "default") {
  const result = connectorMetadata({ eventName, ts, agentId, details, summary: prompt });
  if (!result) throw new Error("Test event did not produce connector metadata");
  return result;
}

const approval = { approvalRequestId, requestDigestSha256: digest, actionClass: "WRITE_LOW", status: "PENDING" };
const incident = { incidentId, incidentHash: digest, severity: "WARN", state: "OPEN" };
const golden = JSON.parse(readFileSync(new URL("./fixtures/c17-connectors/requests.json", import.meta.url), "utf8")) as Record<string, unknown>;

// Jira Cloud v3 Issues, “Create issue”, and Issue comments, “Add comment”.
// ServiceNow Table API, “Table - POST /now/table/{tableName}” and “Table - PATCH /now/table/{tableName}/{sys_id}”.
// Microsoft Teams Create an Incoming Webhook, “Create Webhooks using Workflows” and “Example”.
// Splunk Format events for HTTP Event Collector, “Example 4: cURL statement with authorization header”.
describe("connector request shapes", () => {
  it.each([
    ["jiraCreate", "jira", "APPROVAL_REQUEST_CREATED", approval, undefined],
    ["jiraComment", "jira", "APPROVAL_QUORUM_MET", { ...approval, status: "QUORUM_MET" }, "AMC-12"],
    ["serviceNowCreate", "servicenow", "INCIDENT_CREATED", incident, undefined],
    ["serviceNowUpdate", "servicenow", "INCIDENT_CLOSED", { ...incident, state: "RESOLVED" }, "a".repeat(32)],
    ["teams", "teams", "APPROVAL_REQUEST_CREATED", approval, undefined],
    ["splunk", "splunk_hec", "GUARD_DENIED", { eventId, eventHash: digest, actionClass: "SECURITY" }, undefined],
    ["httpsJson", "https_json", "PASSPORT_VERIFICATION_FAILED", { auditEventId: eventId }, undefined]
  ] as const)("%s matches its request golden", (fixture, kind, eventName, details, target) => {
    const request = buildConnectorRequest(channels[kind], metadata(eventName, details), target);
    expect({ ...request, body: JSON.parse(request.body) as unknown }).toEqual(golden[fixture]);
  });

  it.each([
    ["WORKSPACE_STOPPED", "Home", "home"],
    ["AGENT_QUIET", "Agents", "fleet"],
    ["PROJECT_WAITING", "Approvals", "approvals"]
  ])("directs a Teams reader to the right page for %s", (name, label, path) => {
    const event = metadata(name, { sinceTs: ts - 60000, text: prompt }, "@everyone");
    const teams = { ...common, type: "teams" as const, url: "https://teams.example" };
    const plain = buildConnectorRequest({ ...teams, linkBaseUrl: undefined }, event);
    expect(plain.body).toContain("Open " + label + " in AMC.");
    expect(plain.body).not.toContain("@everyone");
    expect(plain.body).not.toContain(prompt);
    expect(buildConnectorRequest(teams, event).body).toContain(common.linkBaseUrl + "/console/" + path);
  });

  it.each(Object.values(channels))("omits secrets and prompt text in $type", channel => {
    const event = metadata("APPROVAL_REQUEST_CREATED", {
      ...approval, reviewPath: `https://elsewhere.example/${prompt}`, eventId: prompt,
      prompt, toolArgs: { secret, prompt }, contents: prompt, passphrase: secret
    }, secret);
    const request = buildConnectorRequest(channel, event);
    expect(event.agentId).toBeNull();
    expect(request.body).not.toContain(secret);
    expect(request.body).not.toContain(prompt);
    expect(request.body).not.toContain("elsewhere.example");
    expect(request.url).not.toContain(secret);
    expect(request.url).not.toContain(prompt);
    expect(Object.keys(request.headers)).toEqual(["content-type", "accept"]);
    const previouslyQueued = connectorMetadataSchema.parse({ ...event, agentId: secret });
    expect(buildConnectorRequest(channel, previouslyQueued).body).toContain("[REDACTED_KEY]");
    expect(buildConnectorRequest(channel, previouslyQueued).body).not.toContain(secret);
  });

  it("rejects ticket follow-ups without a validated remote record", () => {
    const decided = metadata("APPROVAL_DECISION_RECORDED", approval);
    const closed = metadata("INCIDENT_CLOSED", incident);
    expect(() => buildConnectorRequest(channels.jira, decided)).toThrow("DELIVERY_CONNECTOR_RESOURCE_REQUIRED");
    expect(() => buildConnectorRequest(channels.jira, decided, "../other")).toThrow("DELIVERY_CONNECTOR_RESOURCE_REQUIRED");
    expect(() => buildConnectorRequest(channels.jira, decided, "OTHER-12")).toThrow("DELIVERY_CONNECTOR_RESOURCE_REQUIRED");
    expect(() => buildConnectorRequest(channels.servicenow, closed, "a".repeat(31))).toThrow("DELIVERY_CONNECTOR_RESOURCE_REQUIRED");
    expect(() => buildConnectorRequest(channels.servicenow, closed)).toThrow("DELIVERY_CONNECTOR_RESOURCE_REQUIRED");
    expect(isConnectorFollowup("APPROVAL_DENIED")).toBe(true);
    expect(isConnectorFollowup("INTEGRATION_TEST")).toBe(false);
    expect(isConnectorResourceId(channels.https_json, "AMC-12")).toBe(false);
  });

  it.each(["APPROVAL_CANCELLED", "APPROVAL_EXPIRED", "APPROVAL_CONSUMED"])("uses the existing ticket for %s", name => {
    const event = metadata(name, approval);
    expect(buildConnectorRequest(channels.jira, event, "AMC-12").url).toContain("/rest/api/3/issue/AMC-12/comment");
    expect(buildConnectorRequest(channels.servicenow, event, "a".repeat(32)).method).toBe("PATCH");
  });

  it("returns the stable ServiceNow ticket identifier in the request body", () => {
    const deliveryId = `int_iq_${"a".repeat(32)}`;
    const request = buildConnectorRequest(channels.servicenow, metadata("INCIDENT_CREATED", incident), undefined, deliveryId);
    expect(JSON.parse(request.body)).toMatchObject({ correlation_id: deliveryId, description: expect.stringContaining(deliveryId) });
  });

  it("validates event fields by name and never consumes a generic details object", () => {
    const base = { ts, agentId: "default", summary: prompt };
    expect(connectorMetadata({ ...base, eventName: prompt })).toBeNull();
    expect(connectorMetadata({ ...base, eventName: "GUARD_DENIED", ts: Infinity })).toBeNull();
    expect(connectorMetadata({ ...base, eventName: "GUARD_DENIED", details: {
      approvalRequestId, incidentId, eventId: prompt, digest: prompt, actionClass: prompt, status: prompt
    } })).toEqual({ eventName: "GUARD_DENIED", ts, agentId: "default", eventId: null, subjectId: null, digest: null, actionClass: null,
      status: null, severity: null });
    expect(connectorMetadataSchema.safeParse({ ...metadata("VERIFICATION_FAILED", {}), contents: prompt }).success).toBe(false);
    expect(metadata("UPDATE_POLICY_REFUSED", { eventId, eventHash: digest, status: "REFUSED" })).toMatchObject({ eventId, digest, status: "REFUSED" });
    expect(metadata("APPROVAL_REQUEST_CREATED", { approvalRequestId: incidentId }).subjectId).toBeNull();
    expect(metadata("INCIDENT_CREATED", { incidentId: approvalRequestId }).subjectId).toBeNull();
  });
});

describe("signed connector channel shape", () => {
  it.each(Object.values(channels))("accepts a vault reference for $type", channel => {
    expect(connectorChannelSchema.parse(channel)).toEqual(channel);
    expect(isConnectorChannel(integrationChannelSchema.parse(channel))).toBe(true);
    expect(connectorChannelSchema.safeParse({ ...channel, secretRef: secret }).success).toBe(false);
    expect(connectorChannelSchema.safeParse({ ...channel, secret }).success).toBe(false);
  });

  it.each([
    "http://teams.example",
    "https://u:p@teams.example",
    "https://teams.example/#secret",
    "https://teams.example/?secret=token",
    "https://teams.example/workflows/callback",
    " https://teams.example",
    "https://teams.example/?",
    "https://teams.example\\path"
  ])("rejects unsafe or credential-bearing Teams destination %s", url => {
    expect(connectorChannelSchema.safeParse({ ...channels.teams, url }).success).toBe(false);
  });

  it("preserves the existing webhook schema", () => {
    const channel = { id: "legacy", type: "webhook", url: "http://localhost:8888", secretRef: "vault:x", enabled: true };
    expect(isConnectorChannel(integrationChannelSchema.parse(channel))).toBe(false);
  });

  it("rejects known credentials and URL encodings in configured HTTPS sink paths", () => {
    expect(connectorChannelSchema.safeParse({ ...channels.https_json, url: `https://sink.example/${secret}` }).success).toBe(false);
    expect(connectorChannelSchema.safeParse({ ...channels.https_json, url: "https://sink.example/%67hp_fixture" }).success).toBe(false);
  });
});
