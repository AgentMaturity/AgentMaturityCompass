/** `amc provider add`: another AI for an agent, or another address for the one it has. Asks, shows what gets signed, and changes the file of the agent and the settings of the gateway after the yes. */
import { join } from "node:path";
import chalk from "chalk";
import inquirer from "inquirer";
import YAML from "yaml";
import type { AdapterAgentProfile } from "../adapters/adapterConfigSchema.js";
import { loadAdaptersConfig } from "../adapters/adapterConfigStore.js";
import { askForAi, listAgents, loadAgentConfig, signedAgentConfig, signFirst, updateAgentProvider } from "../fleet/registry.js";
import { prepareGatewayConfigPair, resolveGatewayConfigEnv, verifyGatewayConfigSignature, type GatewayConfig } from "../gateway/config.js";
import { waitingUpstreams } from "../gateway/folderUpstreams.js";
import { isThisComputer } from "../net/companyNetwork.js";
import { captureOrgPairs, type OrgPairsSnapshot } from "../org/preparedOrgPairs.js";
import { studioStatus } from "../studio/studioSupervisor.js";
import { canonicalize } from "../utils/json.js";
import { unlockBeforeQuestions } from "../vault/operatorContext.js";
import { aiCalled, knownAis, saveKey, type AgentAi } from "./agentAdd.js";

type Upstream = GatewayConfig["upstreams"][string];

/** The first name that fits: the wished one, with the id of the agent behind it, then with a number. A path of an agent's own never stands below another path. */
function nameThatFits(wished: string, agentId: string, fits: (name: string) => boolean): string {
  const flat = wished.replace(/(?!^)\//g, "-"), own = flat.endsWith(`-${agentId}`) ? flat : `${flat}-${agentId}`;
  let name = fits(wished) ? wished : own;
  for (let next = 2; !fits(name); next += 1) name = `${own}-${next}`;
  return name;
}

/** What was set for the programs of each agent. Empty when AMC cannot read the file: no program starts then. */
function programsOf(workspace: string): Readonly<Record<string, AdapterAgentProfile>> {
  try { return loadAdaptersConfig(workspace).adapters.perAgent; } catch { return {}; }
}

/** The gateway takes the longest path that fits, so a path below another one takes its questions. */
function isAtOrBelow(path: string, other: string): boolean {
  const top = other.replace(/\/+$/, "");
  return top !== "" && (path === top || path.startsWith(`${top}/`));
}

/** The path on the gateway that this agent can have to itself: no path of another agent, signed or not, is this one or stands above it. */
function pathFor(workspace: string, agentId: string, { routes }: GatewayConfig): (wished: string) => string {
  const others = [...["default", ...listAgents(workspace).map(({ id }) => id)].flatMap((id) => {
    try { return id === agentId ? [] : [loadAgentConfig(workspace, id).provider.routePrefix]; } catch { return []; } // no file, or none that AMC can read
  }), ...Object.entries(programsOf(workspace)).flatMap(([id, { preferredProviderRoute }]) => (id === agentId ? [] : [preferredProviderRoute])),
    ...routes.flatMap(({ prefix, agentId: owner = "default" }) => (owner === agentId ? [] : [prefix]))];
  return (wished) => nameThatFits(wished, agentId, (path) => !others.some((other) => isAtOrBelow(path, other)));
}

/** The host that the gateway asks, with the names of the environment in its address filled in. */
function hostOf(config: GatewayConfig, upstream: Pick<Upstream, "baseUrl" | "auth">): string {
  const url = resolveGatewayConfigEnv({ ...config, upstreams: { one: upstream } }).upstreams.one!.baseUrl;
  return URL.canParse(url) ? new URL(url).hostname : url;
}

interface NewWay { readonly config: GatewayConfig; readonly ai: AgentAi; readonly stays: readonly string[] }
/**
 * The settings of the gateway with the AI of this agent. What anybody else uses stays as it is: with another address or key than the shared
 * upstream has, the agent gets one of its own. Every limit that counted for the agent or at this AI stays, and the host that the agent
 * leaves keeps the limits of its route. `stays` says those to the person.
 */
function wayFor(config: GatewayConfig, agentId: string, now: AgentAi, ai: AgentAi): NewWay {
  const { routes, upstreams } = config, mine = ({ prefix }: { prefix: string }) => prefix === ai.routePrefix;
  const same = ({ baseUrl, auth }: Upstream) => baseUrl === ai.baseUrl && canonicalize(auth) === canonicalize(ai.auth);
  const upstreamId = nameThatFits(ai.upstreamId, agentId, (id) => {
    const there = upstreams[id], users = routes.filter(({ upstream }) => upstream === id);
    return there === undefined || same(there) || (users.length > 0 && users.every(mine));
  });
  const host = hostOf(config, ai), idsAt = (name: string) => Object.keys(upstreams).filter((id) => hostOf(config, upstreams[id]!) === name), asked = idsAt(host);
  // What an address may lead to belongs to that host, so it comes along only when the host stays the same.
  const there = upstreams[[upstreamId, ai.upstreamId].find((id) => asked.includes(id)) ?? ""];
  const upstream: Upstream = { ...there, ...(isThisComputer(host) && { allowLocalhost: true }), baseUrl: ai.baseUrl, auth: ai.auth, providerId: ai.templateId };
  const inside = [...(upstream.allowLocalhost && !isThisComputer(host) ? ["this computer"] : []), ...(upstream.allowNonPublicAddresses ?? [])];
  const before = [routes.find(({ prefix }) => prefix === now.routePrefix)?.upstream, ai.upstreamId, upstreamId, ...asked];
  const limits = [...new Set(routes.filter((route) => mine(route) || before.includes(route.upstream)).flatMap(({ refuseRequestFields = [] }) => refuseRequestFields))];
  // The gateway keeps a limit for the whole host: every question that goes there is looked at. So the host that the agent leaves keeps its limits too.
  const own = routes.find(mine), left = own && upstreams[own.upstream], hostBefore = left ? hostOf(config, left) : host;
  const stay = routes.filter((one) => !mine(one) && hostBefore !== host && idsAt(hostBefore).includes(one.upstream));
  const lost = stay.length === 0 ? [] : (own?.refuseRequestFields ?? []).filter((limit) => stay.every(({ refuseRequestFields = [] }) => !refuseRequestFields.includes(limit)));
  const asBefore = limits.every((limit) => routes.some(({ upstream, refuseRequestFields = [] }) => asked.includes(upstream) && refuseRequestFields.includes(limit)));
  const route = { stripPrefix: true, ...own, prefix: ai.routePrefix, upstream: upstreamId, openaiCompatible: ai.openaiCompatible, agentId, ...(limits.length > 0 && { refuseRequestFields: limits }) };
  const others = routes.filter((one) => !mine(one)).map((one) => (lost.length > 0 && stay.includes(one) ? { ...one, refuseRequestFields: [...(one.refuseRequestFields ?? []), ...lost] } : one));
  return { config: { ...config, upstreams: { ...upstreams, [upstreamId]: upstream }, routes: [...others, route] }, ai: { ...ai, upstreamId }, stays: [
    ...(limits.length === 0 ? [] : [`The gateway ${asBefore ? "refuses there, as before," : "then refuses there, for every agent,"} questions that hold: ${limits.join(", ")}`]),
    ...(lost.length === 0 ? [] : [`For the agents that still ask ${hostBefore}, these limits stay: ${lost.join(", ")}`]),
    ...(inside.length === 0 ? [] : [`This address may lead to, as before: ${inside.join(", ")}`]),
    ...(own && !(left && same(left)) ? ["Every program that uses this path asks there from then on"] : [])] };
}

/** What gets signed, for a person to read before the yes: the address and its key in one line, and what stays as it is now. */
function aiPaper({ ai, stays }: NewWay, now: AgentAi): readonly string[] {
  const rows = (one: AgentAi): readonly string[] => {
    const { auth } = one, way = auth.type === "header_env" ? `the header ${auth.header}` : auth.type === "query_env" ? "the web address" : "the usual place";
    return [`Its AI: ${aiCalled(one)}`, `Where AMC asks it: ${one.baseUrl}, ${auth.type === "none" ? "without a key" : `with the key ${auth.env} in ${way}`}`, `Its path on the AMC gateway: ${one.routePrefix}`];
  };
  const before = rows(now);
  return [...rows(ai).map((row, at) => `${row}${row === before[at] ? ", as before" : ""}`), ...stays].map((row) => `  ${row}`);
}

/** The settings of the gateway as they were signed. Others are refused: this command signs them again, and somebody else's change must not come along. */
function signedGateway(workspace: string, agentId: string): { readonly config: GatewayConfig; readonly seen: OrgPairsSnapshot } {
  const file = join(workspace, ".amc", "gateway.yaml"), seen = captureOrgPairs([file]);
  let config: GatewayConfig | undefined;
  const { reason } = verifyGatewayConfigSignature(workspace, undefined, (signed) => { config = signed; });
  if (config === undefined) throw new Error(reason === "gateway config missing" ? "This folder has no settings for the AMC gateway yet. Type: amc gateway init" : signFirst(workspace, file, agentId));
  return { config, seen };
}

/** Returns what the person reads at the end. */
export async function changeAi(workspace: string, agentId: string, details = false): Promise<readonly string[]> {
  const unchanged = "The AI of this agent was not changed.";
  if (!process.stdin.isTTY) throw new Error(`${unchanged} AMC asks which one it uses, so type this command yourself in a terminal.`);
  const { agentName, provider: now } = signedAgentConfig(workspace, agentId).config, { config } = signedGateway(workspace, agentId);
  await unlockBeforeQuestions(workspace, "provider add", unchanged);
  const next = wayFor(config, agentId, now, await askForAi({ ...await knownAis(workspace, true), now, details, pathFor: pathFor(workspace, agentId, config) }));
  for (const line of [`What AMC saves for ${agentName}:`, ...aiPaper(next, now)]) console.log(line);
  if (!(await inquirer.prompt<{ go: boolean }>([{ type: "confirm", name: "go", message: "Save this?", default: true }])).go) return [unchanged];

  const { config: still, seen } = signedGateway(workspace, agentId);
  if (canonicalize(still) !== canonicalize(config)) throw new Error("AMC changed nothing. The settings of the gateway changed while you answered. Type the command again.");
  const gateway = await prepareGatewayConfigPair(workspace, Buffer.from(YAML.stringify(next.config)), { previous: seen });
  const { configPath } = updateAgentProvider(workspace, agentId, next.ai);
  gateway.publish();
  const programs = programsOf(workspace)[agentId], path = next.ai.routePrefix;
  return [chalk.green(`Saved for ${agentName} (${agentId})`), ...saveKey(next.ai),
    ...(waitingUpstreams(workspace, next.config).has(next.ai.upstreamId) ? ["AMC sends this key only when you trust this folder. If it is yours, type: amc trust workspace"] : []),
    ...(studioStatus(workspace).running ? ["AMC is open and uses this after a new start. Type amc down, then amc up."] : []),
    ...(programs && programs.preferredProviderRoute !== path ? [`Its programs still take the path ${programs.preferredProviderRoute}. To change that: amc adapters configure --agent ${agentId} --adapter ${programs.preferredAdapter} --route ${path} --model <model>`]
      : path === now.routePrefix ? [] : [`Its path is new. To start its programs with it: amc connect --agent ${agentId}`]),
    details ? `Agent config: ${configPath}` : "AMC filled in the rest. To choose it yourself: amc provider add --details"];
}
