/** `amc provider add`: another AI for an agent, or another address for the one it has. Asks, shows what gets signed, and changes the file of the agent and the settings of the gateway after the yes. */
import { join, relative } from "node:path";
import chalk from "chalk";
import inquirer from "inquirer";
import YAML from "yaml";
import type { AdapterAgentProfile } from "../adapters/adapterConfigSchema.js";
import { loadAdaptersConfig } from "../adapters/adapterConfigStore.js";
import { getAgentPaths } from "../fleet/paths.js";
import { askForAi, listAgents, loadAgentConfig, signedAgentConfig, signFirst, updateAgentProvider } from "../fleet/registry.js";
import { prepareGatewayConfigPair, resolveGatewayConfigEnv, verifyGatewayConfigSignature, type GatewayConfig } from "../gateway/config.js";
import { waitingUpstreams } from "../gateway/folderUpstreams.js";
import { selectRoute } from "../gateway/textDestination.js";
import { isThisComputer } from "../net/companyNetwork.js";
import { assertOrgPairsCurrent, captureOrgPairs, type OrgPairsSnapshot } from "../org/preparedOrgPairs.js";
import { studioStatus } from "../studio/studioSupervisor.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { canonicalize } from "../utils/json.js";
import { unlockBeforeQuestions } from "../vault/operatorContext.js";
import { aiCalled, knownAis, saveKey, type AgentAi } from "./agentAdd.js";

type Upstream = GatewayConfig["upstreams"][string];

/** The first name that fits: the wished one, with the id of the agent behind it, then with a number. A path of an agent's own never stands below another path. */
function nameThatFits(wished: string, agentId: string, fits: (name: string) => boolean): string {
  const flat = wished.replace(/(?!^)\//g, "-"), own = flat === "/" ? `/${agentId}` : flat.endsWith(`-${agentId}`) ? flat : `${flat}-${agentId}`;
  let name = fits(wished) ? wished : own;
  for (let next = 2; !fits(name); next += 1) name = `${own}-${next}`;
  return name;
}

/** What was set for the programs of each agent. Empty when AMC cannot read the file: no program starts then. */
function programsOf(workspace: string): Readonly<Record<string, AdapterAgentProfile>> {
  try { return loadAdaptersConfig(workspace).adapters.perAgent; } catch { return {}; }
}

/** The gateway takes the longest path that fits, so a path below another one takes its questions. Every path stands below "/", which takes what nobody else does. */
function isAtOrBelow(path: string, other: string): boolean {
  const top = other.replace(/\/+$/, "");
  return path === other || (top !== "" && (path === top || path.startsWith(`${top}/`)));
}

/** The path on the gateway that this agent can have to itself: no path of another agent, signed or not, is this one or stands above it. */
function pathFor(workspace: string, agentId: string, { routes }: GatewayConfig): (wished: string) => string {
  const others = [...["default", ...listAgents(workspace).map(({ id }) => id)].flatMap((id) => {
    try { return id === agentId ? [] : [loadAgentConfig(workspace, id).provider.routePrefix]; } catch { return []; } // no file, or none that AMC can read
  }), ...Object.entries(programsOf(workspace)).flatMap(([id, { preferredProviderRoute }]) => (id === agentId ? [] : [preferredProviderRoute])),
    ...routes.flatMap(({ prefix, agentId: owner = "default" }) => (owner === agentId ? [] : [prefix]))];
  return (wished) => nameThatFits(wished, agentId, (path) => !others.some((other) => isAtOrBelow(path, other)));
}

/** The host that the gateway asks, with the names of the environment in its address filled in. Empty when AMC cannot tell, for example because such a name has no value here. */
function hostOf(config: GatewayConfig, { baseUrl, auth }: Pick<Upstream, "baseUrl" | "auth">): string {
  const url = resolveGatewayConfigEnv({ ...config, upstreams: { one: { baseUrl, auth } } }).upstreams.one!.baseUrl;
  const open = [...baseUrl.matchAll(/\$\{(\w+)(?::-)?\}/g)].some(([, name = ""]) => !process.env[name]);
  return !open && URL.canParse(url) ? new URL(url).hostname : "";
}

/**
 * The limits on the path of this agent that its new AI would leave behind. The gateway finds the host of a limit at each question, by its addresses,
 * and nobody who writes the file can do that. So AMC moves none, and a path with limits stays at its host: another spelling counts as another host.
 * For the entry that this command writes anew a name of the environment in the address is no answer either: it can have another value where AMC runs.
 */
function limitsLeftBehind(config: GatewayConfig, now: AgentAi, ai: AgentAi): readonly string[] {
  const { routes, upstreams } = config, host = hostOf(config, ai), own = routes.find(({ prefix }) => prefix === ai.routePrefix);
  const guarded = [own, selectRoute(now.routePrefix, config)].flatMap(route => {
    if (!route) return [];
    const there = upstreams[route.upstream], from = there && hostOf(config, there);
    if (there && (there.baseUrl === ai.baseUrl || (host && from === host && ![there, ai].some(one => one.baseUrl.includes("${"))))) return [];
    // The gateway applies the union to all routes to this upstream or host.
    return routes.filter(other => other.upstream === route.upstream || (from && upstreams[other.upstream] && hostOf(config, upstreams[other.upstream]!) === from))
      .flatMap(other => other.refuseRequestFields ?? []);
  });
  return [...new Set(guarded)];
}

interface NewWay { readonly config: GatewayConfig; readonly ai: AgentAi; readonly stays: readonly string[] }
/**
 * The settings of the gateway with the AI of this agent. What anybody else uses stays as it is: with another address or key than the shared
 * upstream has, the agent gets one of its own. Every limit that counts at this AI stands at the path of the agent too. `stays` says it to the person.
 */
function wayFor(config: GatewayConfig, agentId: string, ai: AgentAi, details: boolean): NewWay {
  const { routes, upstreams } = config, mine = ({ prefix }: { prefix: string }) => prefix === ai.routePrefix;
  const same = ({ baseUrl, auth }: Upstream) => baseUrl === ai.baseUrl && canonicalize(auth) === canonicalize(ai.auth);
  const upstreamId = nameThatFits(ai.upstreamId, agentId, (id) => {
    const there = upstreams[id], users = routes.filter(({ upstream }) => upstream === id);
    return there === undefined || same(there) || (users.length > 0 && users.every(mine));
  });
  const host = hostOf(config, ai), atHost = Object.keys(upstreams).filter((id) => {
    const upstream = upstreams[id]!;
    return upstream.baseUrl === ai.baseUrl || (host !== "" && ![ai, upstream].some(one => one.baseUrl.includes("${")) && hostOf(config, upstream) === host);
  });
  // What an address may lead to belongs to that host, so it comes along only when the host stays the same.
  const there = upstreams[[upstreamId, ai.upstreamId].find((id) => atHost.includes(id)) ?? ""];
  // An address on this computer that the person named says so itself. One that a name of the environment fills in does not.
  const here = !ai.baseUrl.includes("${") && isThisComputer(host);
  const upstream: Upstream = { ...there, ...(here && { allowLocalhost: true }), baseUrl: ai.baseUrl, auth: ai.auth, providerId: ai.templateId };
  const inside = [...(upstream.allowLocalhost && !here ? ["this computer"] : []), ...(upstream.allowNonPublicAddresses ?? [])];
  const limits = [...new Set(routes.filter((route) => atHost.includes(route.upstream)).flatMap(({ refuseRequestFields = [] }) => refuseRequestFields))];
  const own = routes.find(mine), left = own && upstreams[own.upstream];
  const route = { stripPrefix: true, ...own, prefix: ai.routePrefix, upstream: upstreamId, openaiCompatible: ai.openaiCompatible, agentId, ...(limits.length > 0 && { refuseRequestFields: limits }) };
  return { config: { ...config, upstreams: { ...upstreams, [upstreamId]: upstream }, routes: [...routes.filter((one) => !mine(one)), route] }, ai: { ...ai, upstreamId }, stays: [
    ...(details ? [`In .amc/gateway.yaml: upstream ${upstreamId}, the prefix ${route.stripPrefix ? "is taken off" : "stays on"}, ${route.openaiCompatible ? "in" : "not in"} the format of OpenAI`] : []),
    ...(limits.length === 0 ? [] : [`The gateway refuses there, as before, questions that hold: ${limits.join(", ")}`]),
    ...(inside.length === 0 ? [] : [`This address may lead to, as before: ${inside.join(", ")}`]),
    ...(own && !(left && same(left)) ? ["Every program that uses this path asks there from then on"] : [])] };
}

/** An address as a person reads it: `${NAME:-https://…}` takes what NAME says where AMC runs, and the address behind it else. */
const addressWords = (baseUrl: string): string => baseUrl.replace(/^\$\{(\w+):-([^}]+)\}/, (_all, name: string, usual: string) => `${usual} (or the address in ${name}, where that is set)`);

/** What gets signed, for a person to read before the yes: the address and its key in one line, and what stays as it is now. */
function aiPaper({ ai, stays }: NewWay, now: AgentAi): readonly string[] {
  const rows = (one: AgentAi): readonly string[] => {
    const { auth } = one, way = auth.type === "header_env" ? `the header ${auth.header}` : auth.type === "query_env" ? `the web address as ${auth.param}` : "the usual place";
    return [`Its AI: ${aiCalled(one)}`, `Where AMC asks it: ${addressWords(one.baseUrl)}, ${auth.type === "none" ? "without a key" : `with the key ${auth.env} in ${way}`}`, `Its path on the AMC gateway: ${one.routePrefix}`];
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
  const { config: { agentName, provider: now }, seen: agentSeen } = signedAgentConfig(workspace, agentId), { config } = signedGateway(workspace, agentId);
  await unlockBeforeQuestions(workspace, "provider add", unchanged);
  const ai = await askForAi({ ...await knownAis(workspace, true), now, details, pathFor: pathFor(workspace, agentId, config) }), limits = limitsLeftBehind(config, now, ai);
  if (limits.length > 0) throw new Error(`${unchanged} Its path on the AMC gateway has limits (${limits.join(", ")}), and ${ai.baseUrl === now.baseUrl
    ? "its address there takes a name of the environment, so AMC cannot tell where they count" : "AMC does not move limits to another address"}. `
    + `Change .amc/gateway.yaml and ${relative(workspace, getAgentPaths(workspace, agentId).agentConfig)} yourself, then sign them: amc fix-signatures --agent ${agentId}`);
  const next = wayFor(config, agentId, ai, details);
  for (const line of [`What AMC saves for ${agentName}:`, ...aiPaper(next, now)]) console.log(escapeTerminalControls(line));
  if (!(await inquirer.prompt<{ go: boolean }>([{ type: "confirm", name: "go", message: "Save this?", default: true }])).go) return [unchanged];

  const { config: still, seen } = signedGateway(workspace, agentId);
  if (canonicalize(still) !== canonicalize(config)) throw new Error("AMC changed nothing. The settings of the gateway changed while you answered. Type the command again.");
  const gateway = await prepareGatewayConfigPair(workspace, Buffer.from(YAML.stringify(next.config)), { previous: seen });
  assertOrgPairsCurrent(agentSeen);
  if (pathFor(workspace, agentId, config)(ai.routePrefix) !== ai.routePrefix) throw new Error("The path of another agent changed. Type the command again.");
  gateway.assertCurrent();
  const { configPath } = updateAgentProvider(workspace, agentId, next.ai);
  gateway.publish();
  const programs = programsOf(workspace)[agentId], path = next.ai.routePrefix;
  const saved = [chalk.green(escapeTerminalControls(`Saved for ${agentName} (${agentId})`)), ...saveKey(next.ai),
    ...(waitingUpstreams(workspace, next.config).has(next.ai.upstreamId) ? ["AMC sends this key only when you trust this folder. If it is yours, type: amc trust workspace"] : []),
    ...(studioStatus(workspace).running ? ["AMC is open and uses this after a new start. Type amc down, then amc up."] : []),
    ...(programs && programs.preferredProviderRoute !== path ? [`Its programs still take the path ${programs.preferredProviderRoute}. To change that: amc adapters configure --agent ${agentId} --adapter ${programs.preferredAdapter} --route ${path} --model <model>`]
      : path === now.routePrefix ? [] : [`Its path is new. To start its programs with it: amc connect --agent ${agentId}`]),
    details ? `Agent config: ${configPath}` : "AMC filled in the rest. To choose it yourself: amc provider add --details"];
  return saved.map((line, index) => index === 0 ? line : escapeTerminalControls(line));
}
