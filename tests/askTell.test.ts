/** `amc ask --tell`: a message when the question has ended. It never holds words of the question or the answer. */
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import YAML from "yaml";
import { tellOrQuestion } from "../src/cli/ask/tellReady.js";
import { events } from "../src/console/assets/connections/addChannel.js";
import { buildConnectorRequest, connectorEventNames, connectorMetadata } from "../src/integrations/connectorAdapters.js";
import type { ConnectorChannel } from "../src/integrations/integrationSchema.js";
import { initIntegrationsConfig, integrationsConfigPath, signIntegrationsConfigAsync } from "../src/integrations/integrationStore.js";
import { setMode } from "../src/mode/mode.js";
import { localVaultPassphrasePath } from "../src/vault/localPassphrase.js";
import { setVaultSecret } from "../src/vault/vault.js";
import { askFolder, asNewProcess } from "./helpers/askFolder.js";

const here = askFolder();
let got: string[] = [], refuses = false, server: Server, url = "";
beforeEach(async () => {
  got = []; refuses = false;
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (part: Buffer) => { body += part.toString("utf8"); });
    request.on("end", () => { got.push(body); response.writeHead(refuses ? 500 : 200).end("words of another program"); });
  });
  await new Promise<void>(done => { server.listen(0, "127.0.0.1", done); });
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
});
afterEach(async () => { server.closeAllConnections(); await new Promise<void>(done => { server.close(() => { done(); }); }); });

const teams: ConnectorChannel = { id: "clinic", type: "teams", url: "https://teams.example", secretRef: "vault:integrations/clinic/credential", enabled: true };
/** An owner's channels, signed: an own web address `own`, a second one that is off, and a Teams channel of the page. */
async function channels(routed: readonly string[] = []): Promise<void> {
  const { folder } = here;
  vi.stubEnv("AMC_VAULT_PASSPHRASE", readFileSync(localVaultPassphrasePath(folder), "utf8").trim());
  initIntegrationsConfig(folder);
  setVaultSecret(folder, "integrations/own", "a-made-up-signing-secret");
  const path = integrationsConfigPath(folder), config = YAML.parse(readFileSync(path, "utf8")) as { integrations: Record<string, unknown> };
  const own = { id: "own", type: "webhook", url, secretRef: "vault:integrations/own", enabled: true, delivery: { maxRounds: 1, retry: { maxAttempts: 1 } } };
  config.integrations.channels = [own, { ...own, id: "quiet", enabled: false }, teams];
  config.integrations.routing = routed.length === 0 ? {} : { ANSWER_READY: routed };
  writeFileSync(path, YAML.stringify(config));
  await signIntegrationsConfigAsync(folder);
  asNewProcess(folder);
}

describe("amc ask --tell", () => {
  it("sends the end and the number of the record to a channel by its name, and no words", async () => {
    await channels();
    here.ai.replies = ["PLANTED_ANSWER"];
    const { out, errors, code, record } = await here.ask("PLANTED_QUESTION", { tell: "own" });
    expect([out, code]).toEqual(["PLANTED_ANSWER\n", 0]);
    expect(errors).toContain("AMC sent a message to own.");
    expect(got).toHaveLength(1);
    expect(JSON.parse(got[0]!)).toMatchObject({ eventName: "ANSWER_READY", ts: expect.any(Number), agentId: "default", details: { eventId: record, status: "ANSWERED" } });
    expect(got[0]).not.toContain("PLANTED");
  }, 60_000);

  it("without a name takes the channels that are switched on for this moment, and says when an answer failed", async () => {
    await channels(["own", "quiet"]);
    here.ai.replies = [{ status: 401 }];
    const { code } = await here.ask("Hello", { tell: true, quiet: true });
    expect(code).toBe(1);
    expect(got.map(body => (JSON.parse(body) as { details: { status: string } }).details.status)).toEqual(["FAILED"]);
  }, 60_000);

  it("refuses before the question goes out when there is no such channel", async () => {
    expect((await here.ask("Hello", { tell: true })).errors).toBe("AMC has no channel for messages yet. Add one under Connections, Messages.");
    await channels();
    expect((await here.ask("Hello", { tell: "ownn" })).errors).toBe("AMC has no channel with the name ownn that is switched on. It has: own, clinic.");
    expect((await here.ask("Hello", { tell: "quiet" })).errors).toContain("no channel with the name quiet that is switched on");
    expect((await here.ask("Hello", { tell: true })).errors).toContain("No channel gets a message when a question has ended.");
    const path = integrationsConfigPath(here.folder);
    writeFileSync(path, readFileSync(path, "utf8").replace("/hook", "/other"));
    expect(await here.ask("Hello", { tell: "own" })).toMatchObject({ code: 1, errors: expect.stringContaining("does not match its signature") });
    expect(here.ai.sent).toEqual([]);
    expect(got).toEqual([]);
  }, 60_000);

  it("a message that does not go out changes nothing about the answer", async () => {
    await channels();
    refuses = true;
    const { out, errors, code } = await here.ask("Hello", { tell: "own" });
    expect([out, code]).toEqual(["OK\n", 0]);
    expect(errors).toMatch(/The message to own did not go out\./);
    expect(errors).not.toContain("words of another program");
  }, 60_000);

  it("leaves the channels of the page out in agent mode, and says so", async () => {
    await channels(["own", "clinic"]);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", readFileSync(localVaultPassphrasePath(here.folder), "utf8").trim()); // In agent mode the folder does not open by itself.
    setMode(here.folder, "agent");
    const { out, errors, code } = await here.ask("Hello", { tell: true });
    expect([out, code]).toEqual(["OK\n", 0]);
    expect(errors).toContain("This folder is in agent mode, so no message goes to: clinic.");
    expect(got).toHaveLength(1);
  }, 60_000);

  it("has words on the page and a card for Teams with the end and the number, and nothing else", () => {
    expect(Object.keys(events).sort()).toEqual(connectorEventNames.filter(name => name !== "INTEGRATION_TEST").sort());
    const eventId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", event = connectorMetadata({ eventName: "ANSWER_READY", ts: 1_800_000_000_000, agentId: "default", summary: "PLANTED", details: { eventId, status: "STOPPED", answer: "PLANTED" } })!;
    const { body } = buildConnectorRequest(teams, event);
    for (const words of ["A question to an AI has ended", eventId, "STOPPED", "Open Evidence in AMC."]) expect(body).toContain(words);
    expect(body).not.toContain("PLANTED");
  });

  it("takes words with a space behind --tell as the question", () => {
    expect(tellOrQuestion("Why did it fail?", [])).toEqual({ tell: true, words: ["Why did it fail?"] });
    expect(tellOrQuestion("own", ["Why?"])).toEqual({ tell: "own", words: ["Why?"] });
    expect(tellOrQuestion("own", [])).toEqual({ tell: "own", words: [] });
  });
});
