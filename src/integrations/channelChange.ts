import { join } from "node:path";
import { z } from "zod";
import { a4Fail } from "../a4/a4RouterError.js";
import { A4StoreError } from "../a4/a4Store.js";
import { archive, changed, fileState, incomplete, invalid, type ChangePlan } from "../a4/reviewedChange.js";
import { isNonPublicAddress } from "../enforce/egressAllowlist.js";
import { checkWayOut } from "../net/outgoing.js";
import { getVaultSecret, setVaultSecret } from "../vault/vault.js";
import { connectorChannelSchema, hasPrivateAddress, integrationsConfigSchema, PRIVATE_ADDRESSES, type IntegrationsConfig, type PrivateAddress } from "./integrationSchema.js";
import { connectorEventNames } from "./connectorAdapters.js";
import { withConnector, withoutConnector } from "./connectorCli.js";
import { resolveConnectorDestination } from "./connectorTransport.js";
import { integrationsConfigPath, prepareIntegrationEdit } from "./integrationStore.js";
import { dispatchIntegrationTestWithAuthority } from "./integrationDispatcher.js";
import { channelRecovery, startChannelWrite, finishChannelWrite } from "./channelRecovery.js";
import { listIntegrationDeliveries } from "./integrationDeliveryStore.js";
import { sha256Hex } from "../utils/hash.js";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const event = z.enum(connectorEventNames).exclude(["INTEGRATION_TEST"]);
const changeSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("add"), kind: z.enum(PRIVATE_ADDRESSES).default("teams"), id, address: z.string().max(4096), events: z.array(event).max(40), test: z.boolean(), linkBaseUrl: z.string().optional() }),
  z.strictObject({ op: z.literal("event"), id, event, on: z.boolean() }),
  z.strictObject({ op: z.enum(["disable", "remove"]), id })
]);

const COMPANIES: Readonly<Record<PrivateAddress, string>> = { teams: "Microsoft Teams", slack: "Slack", web: "Web address" };

/** The parts of a pasted address that nobody may see, or null when it is no address of this kind. */
function secretParts(kind: PrivateAddress, url: URL): string[] | null {
  if (url.protocol !== "https:" || url.username || url.password || (kind !== "web" && url.port)) return null;
  if (kind === "teams") {
    const signatures = url.searchParams.getAll("sig");
    return /^(?:[a-z0-9-]+\.)+(?:logic\.azure\.com|environment\.api\.powerplatform\.com)$/.test(url.hostname) && signatures.length === 1 && signatures[0]
      && /^(?:\/powerautomate\/automations\/direct)?\/workflows\/[a-zA-Z0-9-]+\/triggers\/[^/]+\/paths\/invoke\/?$/.test(url.pathname) ? ["/workflows/", signatures[0]] : null;
  }
  if (kind === "slack") return url.search === "" && /^hooks\.slack(?:-gov)?\.com$/.test(url.hostname) && /^\/services\/T[A-Za-z0-9]+\/B[A-Za-z0-9]+\/[A-Za-z0-9]{8,}$/.test(url.pathname) ? url.pathname.split("/").slice(2) : null;
  return [...url.pathname.split("/"), ...url.searchParams.values()].filter(part => part.length >= 8);
}

function routes(config: IntegrationsConfig, name: string): string[] {
  return Object.keys(config.integrations.routing).filter(key => config.integrations.routing[key]?.includes(name)).sort();
}

export function planChannel(workspace: string, input: unknown, reviewId: string): ChangePlan {
  const change = changeSchema.parse(input);
  const recovery = channelRecovery(workspace);
  if (recovery) return recovery;
  const name = change.id, slot = "integrations/" + name + "/credential";
  const path = integrationsConfigPath(workspace);
  const states = () => [fileState(workspace, path), fileState(workspace, path + ".sig")];
  const identities = states();
  const disconnect = change.op === "disable" || change.op === "remove";
  const test = change.op === "add" && change.test;
  const stored = getVaultSecret(workspace, slot);
  let credential: string | undefined;
  let host = "", port = 443, company = "";
  let before: string[] = [];
  let owns = false;
  const update = (config: IntegrationsConfig | null): IntegrationsConfig => {
    const current = config?.integrations;
    const matching = current?.channels.filter(row => row.id === name) ?? [];
    const target = matching[0];
    if (matching.length > 1 || current?.channels.some(row => row.id !== name &&
        ("secretRef" in row ? row.secretRef : row.webhookUrlRef) === "vault:" + slot)) return invalid();
    if (config) before = routes(config, name);
    const since = { ...current?.noticeSince };
    const now = Date.now();
    if (change.op === "add") {
      if (target || stored !== null || before.length || current?.retiredChannelIds?.includes(name) ||
          listIntegrationDeliveries(workspace, Number.MAX_SAFE_INTEGER).some(row => row.channelId === name)) return invalid();
      if (change.address !== change.address.trim() || /[\\#\s]/.test(change.address)) return invalid();
      const url = new URL(change.address);
      host = url.hostname;
      company = COMPANIES[change.kind];
      port = Number(url.port || 443);
      const secrets = secretParts(change.kind, url);
      // What stands in the signed settings, in the review and in every message must not hold the address.
      if (secrets === null || secrets.some(part => name.includes(part) || host.includes(part.toLowerCase()) || change.linkBaseUrl?.includes(part))) return invalid();
      const channel = connectorChannelSchema.parse({ id: name, type: change.kind, enabled: true, url: url.origin, ...(port !== 443 && { port }),
        secretRef: "vault:" + slot, ...(change.linkBaseUrl !== undefined && { linkBaseUrl: change.linkBaseUrl }) });
      credential = JSON.stringify({ origin: url.origin, value: change.address });
      resolveConnectorDestination(channel, credential);
      const events = [...new Set(change.events)];
      const next = config ? withConnector(config, channel, events) : integrationsConfigSchema.parse({ integrations: {
        version: 1, channels: [channel], routing: Object.fromEntries(events.map(key => [key, [name]])) } });
      return { integrations: { ...next.integrations, noticeSince: { ...since, [name]: Object.fromEntries(events.map(key => [key, now])) } } };
    }
    if (!config || !current || !target) throw a4Fail(404, "NOT_FOUND", "This channel is not in the settings.");
    if (!hasPrivateAddress(target.type)) return invalid();
    company = COMPANIES[target.type];
    owns = "secretRef" in target && target.secretRef === "vault:" + slot;
    if (change.op === "remove") {
      if (current.channels.length === 1) throw a4Fail(409, "LAST_CHANNEL", "Switch it off instead.");
      return withoutConnector(config, name);
    }
    if (change.op === "disable") return { integrations: { ...current,
      channels: current.channels.map(row => row.id === name ? { ...row, enabled: false } : row) } };
    if (change.op !== "event" || !target.enabled) return invalid();
    const ids = (current.routing[change.event] ?? []).filter(value => value !== name);
    if (change.on) ids.push(name);
    const times = { ...since[name] };
    if (change.on && !before.includes(change.event)) times[change.event] = now;
    return { integrations: { ...current, noticeSince: { ...since, [name]: times }, routing: { ...current.routing, [change.event]: ids } } };
  };
  let edit: ReturnType<typeof prepareIntegrationEdit>;
  try { edit = prepareIntegrationEdit(workspace, update); }
  catch (error) {
    if (error instanceof A4StoreError) throw error;
    if (error instanceof TypeError || error instanceof z.ZodError || host) return invalid();
    throw a4Fail(409, "UNTRUSTED", "AMC cannot check these settings. Ask an owner to repair them.");
  }
  const routedEvents = routes(edit.next, name);
  const originals = edit.previous.members.map(row => ({ mode: row.mode, bytes: row.bytes?.toString("base64") ?? null }));
  const display = { id: name, company, op: change.op, routedEvents, test,
    files: edit.previous.members.map(row => ({ path: row.path, operation: row.bytes ? "update" : "create",
      beforeSha256: row.bytes ? sha256Hex(row.bytes) : null, afterSha256: row.path === path ? edit.digest : null,
      diff: row.path === path ? JSON.stringify({ op: change.op, id: name, before, routedEvents, company,
        ...(change.op === "add" && { linkBaseUrl: change.linkBaseUrl, test }) }) : "Sign these settings." })),
    warnings: ["When somebody stops every agent, this place hears about it after AMC may send again.", ...(disconnect ? ["AMC cancels waiting messages. To connect again, use a new channel ID and address."] : [])] };
  display.files.push({ path: join(workspace, ".amc", "connection-history", reviewId, "original"), operation: "create", beforeSha256: null, afterSha256: null, diff: "Keep encrypted copies of the old settings." });
  function current() {
    try { if (JSON.stringify(states()) !== JSON.stringify(identities) || getVaultSecret(workspace, slot) !== stored) changed(); }
    catch { changed(); }
  }
  current();
  return { display, identities, async publish(check) {
    check(); current();
    if (credential) {
      const resolved = await checkWayOut(host, port, { allowHosts: [host] });
      check(); current();
      if (!resolved.decision.allowed || (!resolved.addresses.length && !resolved.throughProxy) || resolved.addresses.some(isNonPublicAddress)) return invalid();
    }
    archive(workspace, reviewId, originals);
    check(); current();
    const hash = (pathName: string) => {
      const bytes = edit.previous.members.find(member => member.path === pathName)?.bytes;
      return bytes ? sha256Hex(bytes) : null;
    };
    const currentWrite = startChannelWrite(workspace, {id:name, reviewId, before:hash(path), oldSignature:hash(path + ".sig"),
      after:edit.digest, disconnect, added:credential ? sha256Hex(credential) : null,
      detach:disconnect && owns && stored ? sha256Hex(stored) : null});
    try {
      check(); current(); currentWrite();
      if (credential) setVaultSecret(workspace, slot, credential, null);
      await edit.publish(() => {
        check(); currentWrite();
        if (getVaultSecret(workspace, slot) !== (credential ?? stored)) changed();
      });
    } catch (error) {
      try { finishChannelWrite(workspace, reviewId, check); } catch { return incomplete(); }
      if (error instanceof A4StoreError) throw error;
      return incomplete();
    }
    if (!finishChannelWrite(workspace, reviewId, check)) return incomplete();
    let outcome: "accepted" | "queued" | "failed" | "unknown" | null = null;
    if (test) {
      try {
        const sent = await dispatchIntegrationTestWithAuthority({workspace, channelId: name}, check);
        outcome = sent.dispatched.some(row => row.channelId === name) ? "accepted"
          : sent.queued.some(row => row.channelId === name) ? "queued"
          : sent.skipped.some(reason => /status-missing|artifacts-missing|finalization|timeout/i.test(reason)) ? "unknown" : "failed";
      } catch { outcome = "unknown"; }
    }
    return { id: name, enabled: !disconnect, removed: change.op === "remove", routedEvents, test: outcome };
  } };
}
