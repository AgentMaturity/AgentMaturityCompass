import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { captureIntegrationConfiguration } from "../src/integrations/integrationQueueEnqueue.js";
import {
  initIntegrationsConfig, initIntegrationsConfigAsync, integrationsConfigPath, integrationsConfigSigPath,
  signIntegrationsConfigAsync, updateIntegrationsConfigAsync
} from "../src/integrations/integrationStore.js";
import { initWorkspace } from "../src/workspace.js";

let temp: string | undefined;

async function signedConnector() {
  temp = mkdtempSync(join(tmpdir(), "amc-connector-generation-"));
  const workspace = join(temp, "workspace");
  vi.stubEnv("AMC_HOME", join(temp, "home"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  initIntegrationsConfig(workspace);
  const path = integrationsConfigPath(workspace), sigPath = integrationsConfigSigPath(workspace);
  const config = YAML.parse(readFileSync(path, "utf8"));
  config.integrations.channels.push({
    id: "ops", type: "https_json", url: "https://collector.example.com/events", enabled: true,
    linkBaseUrl: "https://amc.example.com", secretRef: "vault:integrations/ops/credential"
  });
  writeFileSync(path, YAML.stringify(config));
  await signIntegrationsConfigAsync(workspace);
  const originalBody = readFileSync(path), originalSignature = readFileSync(sigPath);
  return { workspace, restore() { writeFileSync(path, originalBody); writeFileSync(sigPath, originalSignature); } };
}

afterEach(() => {
  vi.unstubAllEnvs();
  if (temp) rmSync(temp, { recursive: true, force: true });
  temp = undefined;
});

test("a later signed config disable closes the previous generation before either config sends", async () => {
  const { workspace, restore } = await signedConnector();
  await updateIntegrationsConfigAsync(workspace, ({ integrations }) => ({
    integrations: { ...integrations, channels: integrations.channels.map(channel =>
      channel.id === "ops" ? { ...channel, enabled: false } : channel) }
  }));
  restore();

  const restored = captureIntegrationConfiguration(workspace);
  expect(restored.config.integrations.channels.find(channel => channel.id === "ops")?.enabled).toBe(true);
  expect(() => restored.assertConnectorCurrent()).toThrow("DELIVERY_CONFIGURATION_ROLLBACK");
  expect(() => restored.assertCurrent()).not.toThrow();
  await expect(updateIntegrationsConfigAsync(workspace, config => config)).rejects.toThrow("DELIVERY_CONFIGURATION_ROLLBACK");

  await signIntegrationsConfigAsync(workspace);
  const resealed = captureIntegrationConfiguration(workspace);
  expect(() => resealed.assertConnectorCurrent()).not.toThrow();
});

test("starting again after the file was moved away removes the previous connector generation", async () => {
  const { workspace, restore } = await signedConnector();
  const moveAway = () => { rmSync(integrationsConfigPath(workspace)); rmSync(integrationsConfigSigPath(workspace)); };
  await expect(initIntegrationsConfigAsync(workspace)).rejects.toThrow("so AMC left it as it is.");
  moveAway();
  await initIntegrationsConfigAsync(workspace);
  await initIntegrationsConfigAsync(workspace); // its own text again
  restore();
  expect(() => captureIntegrationConfiguration(workspace).assertConnectorCurrent()).toThrow("DELIVERY_CONFIGURATION_ROLLBACK");
  await signIntegrationsConfigAsync(workspace);
  const later = { body: readFileSync(integrationsConfigPath(workspace)), signature: readFileSync(integrationsConfigSigPath(workspace)) };
  moveAway();
  initIntegrationsConfig(workspace);
  writeFileSync(integrationsConfigPath(workspace), later.body);
  writeFileSync(integrationsConfigSigPath(workspace), later.signature);
  expect(() => captureIntegrationConfiguration(workspace).assertConnectorCurrent()).toThrow("DELIVERY_CONFIGURATION_ROLLBACK");
});

test("competing config publishers cannot install two changes from the same generation", async () => {
  const { workspace } = await signedConnector();
  const update = (eventName: string) => updateIntegrationsConfigAsync(workspace, ({ integrations }) => ({
    integrations: { ...integrations, routing: { ...integrations.routing, [eventName]: ["ops"] } }
  }));
  const results = await Promise.allSettled([update("INCIDENT_OPENED"), update("INCIDENT_CLOSED")]);
  expect(results.map(result => result.status).sort()).toEqual(["fulfilled", "rejected"]);
  const installed = captureIntegrationConfiguration(workspace);
  expect(installed.config.integrations.connectorGeneration).toBe(2);
  expect(() => installed.assertConnectorCurrent()).not.toThrow();
});
