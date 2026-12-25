import type { Command } from "commander";
import { assertOwnerMode } from "../mode/mode.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { confirmRememberedUnlock } from "../vault/operatorContext.js";
import { buildConnectorRequest, connectorEventNames, connectorMetadata, isConnectorChannel } from "./connectorAdapters.js";
import { type IntegrationsConfig, type ConnectorChannel, CONNECTOR_SECRET_REF_GUIDANCE, connectorChannelSchema, hasPrivateAddress } from "./integrationSchema.js";
import { loadVerifiedIntegrationsConfig, updateIntegrationsConfigAsync } from "./integrationStore.js";

const NAMED_ONLY: ReadonlySet<string> = new Set(["QUESTION_WAITING", "SCHEDULE_ENDED", "TEST_FAILED"]);

interface AddOptions {
  type: string;
  url: string;
  secretRef: string;
  linkBaseUrl?: string;
  projectKey?: string;
  issueTypeId?: string;
  port?: number;
  event: string[];
}

async function addConnector(workspace: string, id: string, options: AddOptions): Promise<void> {
  const { event, ...settings } = options;
  const channel = connectorChannelSchema.safeParse({ id, ...settings, enabled: true });
  if (!channel.success) {
    if (channel.error.issues.some(issue => issue.path[0] === "secretRef")) throw new Error(CONNECTOR_SECRET_REF_GUIDANCE);
    throw new Error("Invalid connector settings. Check the channel ID, type, HTTPS URLs, port and provider options.");
  }
  const allowed = connectorEventNames.filter(name => name !== "INTEGRATION_TEST");
  // News about the work of one person goes only where somebody named it.
  const events = new Set(event.length > 0 ? event : allowed.filter(name => !NAMED_ONLY.has(name)));
  if ([...events].some(name => !allowed.some(value => value === name))) {
    throw new Error(`Unknown connector event. Choose from ${allowed.join(", ")}.`);
  }
  await updateIntegrationsConfigAsync(workspace, config => {
    const next = withConnector(config, channel.data, [...events]);
    const now = Date.now();
    return { integrations: { ...next.integrations, noticeSince: { ...next.integrations.noticeSince,
      [id]:Object.fromEntries([...events].map(name => [name, now])) } } };
  });
}

export function withConnector(config: IntegrationsConfig, channel: ConnectorChannel, events: string[]): IntegrationsConfig {
    const { id } = channel;
    if (config.integrations.retiredChannelIds?.includes(id)) throw new Error("Choose a new channel ID.");
    const { channels, routing } = config.integrations;
    if (channels.some(row => row.id === id)) throw new Error("A channel with that ID already exists.");
    const additions = Object.fromEntries([...events].map(name => [name, [...(routing[name] ?? []), id]]));
    return { integrations: { ...config.integrations, channels: [...channels, channel], routing: { ...routing, ...additions } } };
}

async function removeConnector(workspace: string, id: string): Promise<void> {
  await updateIntegrationsConfigAsync(workspace, config => withoutConnector(config, id));
}

export function withoutConnector(config: IntegrationsConfig, id: string): IntegrationsConfig {
    const { channels, routing } = config.integrations;
    if (!channels.some(channel => isConnectorChannel(channel) && channel.id === id)) throw new Error("Connector not found. Use `amc integrations list` to see its ID.");
    if (channels.length === 1) throw new Error("Keep at least one configured integration channel. To stop this connector, disable it and run `amc integrations sign`.");
    const remainingRoutes = Object.fromEntries(Object.entries(routing).flatMap(([name, ids]) => {
      const remaining = ids.filter(value => value !== id);
      return remaining.length > 0 || !ids.includes(id) ? [[name, remaining]] : [];
    }));
    return { integrations: { ...config.integrations, channels: channels.filter(channel => channel.id !== id), routing: remainingRoutes,
      retiredChannelIds: [...(config.integrations.retiredChannelIds ?? []), id] } };
}

function print(value: unknown): void {
  console.log(escapeTerminalControls(JSON.stringify(value, null, 2)));
}

export function printConnectorDryRun(workspace: string, channelId: string | undefined): void {
  if (channelId === undefined) throw new Error("Choose a connector with `--channel <id>`. Use `amc integrations list` to see the choices.");
  const channel = loadVerifiedIntegrationsConfig(workspace).integrations.channels.find(row => row.id === channelId);
  if (!channel || !isConnectorChannel(channel) || !channel.enabled) throw new Error("Choose an enabled connector. Use `amc integrations list` to see the choices.");
  assertOwnerMode(workspace, "integrations sign");
  const sample = connectorMetadata({ eventName: "INTEGRATION_TEST", ts: Date.now(), agentId: "system" });
  if (sample === null) throw new Error("AMC could not prepare a connector test event.");
  const request = buildConnectorRequest(channel, sample, undefined, `int_iq_${"0".repeat(32)}`);
  print({ ...request, url: hasPrivateAddress(channel.type) ? `${new URL(request.url).origin}/[vault-webhook]` : request.url });
}

export function registerConnectorCommands(integrations: Command): void {
  const confirmConfigWrite = () => confirmRememberedUnlock(process.cwd(), "integrations sign");
  integrations.command("add")
    .description("Add a connector to the signed integrations configuration")
    .argument("<id>", "connector ID")
    .requiredOption("--type <type>", "slack, teams, web, jira, servicenow, splunk_hec, or https_json")
    .requiredOption("--url <url>", "HTTPS destination origin, or an HTTPS JSON sink URL. For slack, teams and web the whole address stays in the vault")
    .requiredOption("--secret-ref <ref>", "vault:integrations/<channel-id>/<name>")
    .option("--port <number>", "authorize the explicit HTTPS destination port when it is not 443", Number)
    .option("--link-base-url <url>", "HTTPS address users open to review AMC events (slack, teams and web work without it)")
    .option("--project-key <key>", "Jira project key")
    .option("--issue-type-id <id>", "Jira issue type ID")
    .option("--event <name>", "route this event, repeat to select several (default: all connector events except QUESTION_WAITING, SCHEDULE_ENDED and TEST_FAILED)", (event: string, prior: string[]) => [...prior, event], [])
    .hook("preAction", confirmConfigWrite)
    .action(async (id: string, options: AddOptions) => {
      await addConnector(process.cwd(), id, options);
      console.log("Connector added and configuration signed.");
    });

  integrations.command("list")
    .description("List connectors and their event routes from the signed configuration")
    .action(() => {
      const { channels, routing } = loadVerifiedIntegrationsConfig(process.cwd()).integrations;
      print(channels.filter(isConnectorChannel).map(({ id, type, enabled }) => ({ id, type, enabled,
        routedEvents: Object.keys(routing).filter(name => routing[name]?.includes(id)).sort() })));
    });

  integrations.command("remove")
    .description("Remove a connector and its routes from the signed configuration")
    .argument("<id>", "connector ID")
    .hook("preAction", confirmConfigWrite)
    .action(async (id: string) => {
      await removeConnector(process.cwd(), id);
      console.log("Connector removed and configuration signed.");
    });
}
