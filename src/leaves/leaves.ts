/**
 * What leaves this computer (docs/WHAT_LEAVES.md): every way out that AMC knows, as it is set up at this moment. Each line reads
 * its own signed file or its own environment and says so when it cannot. A line never carries a key, a header or a whole
 * address. An area of AMC that opens a new way out adds a line to WAYS.
 */
import { loadVerifiedHosts } from "../acp/client/hostsConfig.js";
import { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { ownerKey } from "../identity/chatgpt/keptSignIn.js";
import { integrationsConfigPath, integrationsConfigSigPath, loadVerifiedIntegrationsConfig } from "../integrations/integrationStore.js";
import { listScopedMcpConfigs, scopedMcpDirs } from "../mcp/mcpScopes.js";
import { resolveOtelEnvConfig } from "../observability/otelEnvConfig.js";
import { resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import { readPostgresUrl } from "../persistence/postgres/syncPgClient.js";
import { reachesOnlyAis } from "../residency/onlyAis.js";
import { searchWay } from "../llm/web/searchQuestion.js";
import { agentKeys, AIS_BROKEN, AIS_UNTRUSTED, AisUntrusted, ownAddresses, placeOf, readAis, searchCompany } from "../llm/workspaceAis.js";
import { managedShellEgressHosts } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { proxyHere } from "../studio/firmProxy.js";
import { STUDIO_KEY_PROVIDERS } from "../studio/nativeTaskTypes.js";
import { searchState } from "../tools/webSearchService.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { loadTrustConfig, trustConfigPath, verifyTrustConfigSignature } from "../trust/trustConfig.js";
import { pathExists } from "../utils/fs.js";
import { aiCompanies, aiName } from "../you/aboutYouCompanies.js";

export interface WayOut {
  readonly id: string;
  readonly title: string;
  /** closed: nothing goes this way. open: it is set up. asked: only when a person presses or types it. unknown: AMC could not read it now. */
  readonly state: "closed" | "open" | "asked" | "unknown";
  readonly text: string;
  /** The names of the places, for an owner. Another person learns only how many there are. */
  readonly places: readonly string[];
  /** The page where a person changes it. */
  readonly page?: string;
}
type Answer = Pick<WayOut, "state" | "text"> & { readonly places?: readonly string[] };
/** `weekly`: this person chose the look for a newer version once a week. */
interface Asked { readonly workspace: string; readonly env: NodeJS.ProcessEnv; readonly ais: readonly string[] | null; readonly weekly?: boolean }

const closed = (text: string): Answer => ({ state: "closed", text });
const open = (text: string, places: readonly string[] = []): Answer => ({ state: "open", text, places: [...new Set(places)].sort() });
const several = (count: number, one: string, more = `${one}s`): string => `${count} ${count === 1 ? one : more}`;

const REFUSED = "AMC refuses this. An owner lets it reach only the AIs.";
const UNSIGNED = "AMC refuses this now. The file .amc/ops-policy.yaml is not signed, or somebody changed it after it was signed. An owner looks at the file and then types: amc ops sign";
/** Why AMC refuses this way (residency/onlyAis.ts), or null. */
function shut(workspace: string): string | null {
  try { return reachesOnlyAis(workspace) ? REFUSED : null; } catch { return UNSIGNED; }
}

/** Only the name of the computer. An address can carry a key in its path or its query. */
export function hostOf(address: string): string {
  try { return new URL(address).hostname.replace(/^\[|\]$/g, ""); } catch { return "an address AMC cannot read"; }
}
const LOCAL = /^(localhost|127(\.\d+){3}|::1|.+\.localhost)$/i;
export const isHere = (host: string): boolean => LOCAL.test(host);

export const companyOf = (ai: string): string => aiCompanies([]).find(({ ais }) => ais.includes(ai))?.name ?? aiName(ai);

/** Why AMC asks no AI at all while the signed file with the addresses does not count. Its own sentence can name a server, so it stays out. */
const noAis = (error: unknown): Answer => closed(error instanceof AisUntrusted ? AIS_UNTRUSTED : AIS_BROKEN);

function ais({ ais: connected, workspace, env }: Asked): Answer {
  let own: ReadonlyMap<string, string>;
  try { own = new Map(ownAddresses(workspace).map(({ provider, address }) => [provider, hostOf(address)])); } catch (error) { return noAis(error); }
  if (connected === null) return { state: "unknown", text: "AMC cannot read now which AIs have a key." };
  if (connected.length === 0) return closed("No AI of a company is connected. An AI on this computer gets your words here. Chat tells you when a program there runs an AI in its own cloud.");
  const far = connected.filter(ai => !isHere(own.get(ai) ?? ""));
  if (far.length === 0) return closed("An owner gave your AIs an address on this computer. AMC does not see what the program there sends on.");
  const { problem, through } = proxyHere(workspace, env);
  if (problem !== null) return closed(problem);
  return open(`What you write in a chat goes to the AI you chose, with the files you add and what its tools read.${far.some(ai => own.has(ai)) ? " An owner gave an AI another address, so your words go there." : ""}${through === null ? "" : " It goes through the proxy that this computer names."}`,
    [...far.map(ai => own.has(ai) ? `${aiName(ai)} at ${own.get(ai)}` : companyOf(ai) === aiName(ai) ? aiName(ai) : `${aiName(ai)} (${companyOf(ai)})`), ...(through === null ? [] : [`${through} (proxy)`])]);
}

function sites({ workspace, env }: Asked): Answer {
  const { config, signatureValid } = loadVerifiedToolsConfigSnapshot(workspace);
  if (config === null || !signatureValid) return closed("No signed rules name a site, so the tools of agents reach none.");
  if (env.AMC_UNSAFE_UNCONFINED_SHELL === "1") return { state: "unknown", text: "Commands of agents run outside the fence here, so they can reach any site. AMC does not see which." };
  const refused = shut(workspace);
  if (refused !== null) return closed(refused);
  const { allowedTools } = config.tools, hosts = allowedTools.flatMap(tool => tool.allow?.hostAllowlist ?? []);
  // An organisation can close sites that the signed rules open.
  const commands = managedShellEgressHosts(loadManagedState(), allowedTools.flatMap(tool => tool.nativeSandbox?.egress?.allowHosts ?? []));
  if (hosts.length + commands.length === 0) return closed("The signed rules open no site for the tools and commands of agents.");
  const say = (who: string, places: readonly string[]): string => `${who} may reach ${places.length === 0 ? "no site" : several(new Set(places).size, "site")}.`;
  return open(`${say("The tools of agents", hosts)} ${say("Their commands", commands)}`, [...hosts, ...commands]);
}

function servers({ workspace }: Asked): Answer {
  const { entries, problems } = listScopedMcpConfigs(workspace, scopedMcpDirs(workspace));
  const far = entries.flatMap(({ config: { server } }) => "url" in server ? [hostOf(server.url)] : []).filter(host => !isHere(host));
  const near = entries.length - far.length;
  const here = near === 0 ? "" : ` ${several(near, "program")} ${near === 1 ? "runs" : "run"} on this computer. AMC does not see what ${near === 1 ? "it sends" : "they send"} on.`;
  if (problems.length > 0) return { state: "unknown", text: `AMC cannot read ${several(problems.length, "saved tool program")}.${here}` };
  const refused = far.length > 0 ? shut(workspace) : null;
  if (refused !== null) return closed(`${refused}${here}`);
  if (far.length === 0) return closed(`No tool program on another computer is saved.${here}`);
  return open(`${several(far.length, "tool program")} on another computer ${far.length === 1 ? "is" : "are"} saved. Each gets what an agent asks it.${here}`, far);
}

/** src/mcp/oauth: the sign-in that a person starts, and the pass that AMC renews before it runs out. */
function signIns({ workspace }: Asked): Answer {
  const { entries, problems } = listScopedMcpConfigs(workspace, scopedMcpDirs(workspace));
  if (problems.length > 0) return { state: "unknown", text: `AMC cannot read ${several(problems.length, "saved tool program")}, so it does not know which want a sign-in.` };
  const services = entries.flatMap(({ config: { server } }) => "url" in server && server.auth !== undefined ? [hostOf(server.url)] : []).filter(host => !isHere(host));
  if (services.length === 0) return closed("No saved tool program wants a sign-in.");
  const refused = shut(workspace);
  return refused === null ? open("You sign in on the page of the service. AMC asks the service, and the sign-in that it names, for a pass and renews it before it runs out. AMC never sees your password.", services) : closed(refused);
}

/** Programs that an owner signed for the AI of a chat (docs/HELPERS.md). The switch for only the AIs does not stop them, and the docs say so. */
function programs({ workspace }: Asked): Answer {
  const hosts = loadVerifiedHosts(workspace), names = hosts.ok ? hosts.config.hosts.delegates.map(({ id }) => id) : [];
  return names.length === 0 ? closed("No other AI program is set up here to take a task from an AI.")
    : open(`${several(names.length, "program")} on this computer can take a task, each time with a yes of a person. AMC does not see what ${names.length === 1 ? "it sends" : "they send"} on.`, names);
}

function messages({ workspace }: Asked): Answer {
  if (!pathExists(integrationsConfigPath(workspace)) && !pathExists(integrationsConfigSigPath(workspace))) return closed("AMC sends no messages to other programs.");
  const channels = loadVerifiedIntegrationsConfig(workspace).integrations.channels.filter(channel => channel.enabled);
  if (channels.length === 0) return closed("AMC sends no messages to other programs.");
  const refused = shut(workspace);
  if (refused !== null) return closed(refused);
  return open(`AMC sends messages to ${several(channels.length, "place")}, for example when a decision waits.`,
    channels.map(channel => channel.type === "slack_webhook" ? "Slack" : hostOf(channel.url)));
}

function traces({ workspace, env }: Asked): Answer {
  const { config, disabledReason } = resolveOtelEnvConfig(env);
  if (!config.enabled) return closed(disabledReason === null ? "Off. Only the start of AMC can switch them on, with AMC_OTEL_ENABLED." : "Somebody asked for them, but AMC cannot send them as they are set up.");
  const hosts = config.targets.flatMap(({ endpoint, signalEndpoints }) => [endpoint, ...Object.values(signalEndpoints ?? {})]).flatMap(at => at ? [hostOf(at)] : []);
  const far = hosts.filter(host => !isHere(host));
  const refused = far.length > 0 ? shut(workspace) : null;
  if (refused !== null) return closed(refused);
  return far.length === 0 ? closed("They go to a program on this computer only.")
    : open("Traces say which agent did what, and when. They go to your own monitoring.", far);
}

function signer({ workspace }: Asked): Answer {
  if (!pathExists(trustConfigPath(workspace))) return closed("AMC signs on this computer.");
  if (!verifyTrustConfigSignature(workspace).valid) return { state: "unknown", text: "AMC cannot check the signature of the file that says who signs." };
  const { mode, notary } = loadTrustConfig(workspace).trust;
  if (mode !== "NOTARY") return closed("AMC signs on this computer.");
  const host = hostOf(notary.baseUrl);
  return notary.unixSocketPath !== null || isHere(host) ? closed("A second signer runs on this computer.")
    : open("A second signer gets the fingerprint of what it signs, not the words.", [host]);
}

function database({ workspace }: Asked): Answer {
  if (resolveSessionStoreBackend(workspace) !== "postgres") return closed("The records lie in the folder of the workspace.");
  const host = hostOf(readPostgresUrl());
  return isHere(host) ? closed("The records go to a database on this computer.")
    : open("Your own database gets the records of the workspace. This way stays open when AMC reaches only the AIs.", [host]);
}

/** src/llm/companyPictures.ts: the only words that go to OpenAI beside a chat, and only with its key and at its own address. */
function pictures({ ais: connected, workspace }: Asked): Answer {
  try { if (ownAddresses(workspace).some(({ provider }) => provider === "openai")) return closed("Questions for OpenAI go to another address here, and AMC makes no pictures there."); } catch (error) { return noAis(error); }
  if (connected === null) return { state: "unknown", text: "AMC cannot read now which AIs have a key." };
  return connected.includes("openai") ? { state: "asked", text: "The words for a picture go to OpenAI when you press Make the picture.", places: [companyOf("openai")] }
    : closed("AMC makes pictures with a key of OpenAI, and there is none.");
}

/** src/studio/openPage.ts */
function pages({ workspace }: Asked): Answer {
  try { if (!readAis(workspace).file.ais.pages) return closed("AMC does not open pages that people paste into a chat. An owner can switch it on."); } catch (error) { return noAis(error); }
  const refused = shut(workspace);
  return refused === null ? { state: "asked", text: "When you paste an address into a chat and say yes, AMC asks that site for the page. Sites on your own list need no yes." } : closed(refused);
}

/** src/tools/webSearchService.ts, and src/tools/companySearch.ts for an AI company */
function search({ workspace }: Asked): Answer {
  let service: string;
  try { ({ service } = readAis(workspace).file.ais.search); } catch (error) { return noAis(error); }
  if (service === "") return closed("No search service is set for agents.");
  const company = searchCompany(service), name = company === null ? "" : searchWay(company).name;
  if (company === null && isHere(hostOf(service))) return closed("The search service of your agents runs on this computer. AMC does not see what it sends on.");
  const refused = shut(workspace);
  if (refused !== null) return closed(refused);
  if (company !== null) return searchState(workspace).problem === "" ? open(`${name} gets the words that an agent searches for, and your key pays.`, [companyOf(company)]) : closed(`${name} searches for no agent here yet. The page Connections says why, under Web search.`);
  return searchState(workspace).problem === "" ? open("The search service gets the words that an agent searches for.", [hostOf(service)]) : closed("An owner named a search service, and the signed rules do not let agents use it yet.");
}

/** A way that only a person opens, each time anew. */
const asked = (text: string, places: readonly string[] = []) => ({ workspace }: Asked): Answer => {
  const refused = shut(workspace);
  return refused === null ? { state: "asked", text, places } : closed(refused);
};

const WAYS: readonly (Pick<WayOut, "id" | "title" | "page"> & { readonly read: (asked: Asked) => Answer })[] = [
  { id: "ais", title: "The AIs you use", page: "integrations?view=ais", read: ais },
  { id: "pictures", title: "Pictures from OpenAI", page: "integrations?view=ais", read: pictures },
  { id: "sites", title: "Sites that agents may reach", page: "ai-rules", read: sites },
  { id: "search", title: "A search service for agents", page: "integrations?view=ais", read: search },
  { id: "pages", title: "Pages that you paste", page: "settings#workspace", read: pages },
  { id: "servers", title: "Tool programs", page: "integrations", read: servers },
  { id: "sign-ins", title: "Sign-in at a tool program", page: "integrations", read: signIns },
  { id: "programs", title: "Other AI programs", page: "settings#helpers", read: programs },
  { id: "messages", title: "Messages", page: "integrations?view=messages", read: messages },
  { id: "traces", title: "Traces for your own monitoring", read: traces },
  { id: "database", title: "A database for the records", read: database },
  { id: "signer", title: "A second signer", page: "trust", read: signer },
  { id: "addons", title: "Skills and add-ons from an address", page: "plugins", read: asked("When you take one from an address, AMC asks that address and no other.") },
  { id: "branch", title: "Your branch to GitHub or GitLab", read: asked("When you press Send my branch or type /pr send, your own Git sends that branch once, with your sign-in. You read the server, the owner and the repository first. No AI can start it.", ["github.com", "gitlab.com"]) },
  { id: "way-out", title: "Trying the way out", page: "settings#computer", read: () => ({ state: "asked", text: "When you press Try it, AMC asks the address of the AI that you choose there. It sends no key and none of your words." }) },
  { id: "version", title: "A newer version of AMC", page: "settings#computer", read: one => {
    const answer = asked(`${one.weekly ? "Once a week AMC asks for the number of the newest one, because you chose that." : "When you press Look for a newer version, AMC asks for the number of the newest one. By itself it asks only for somebody who chose that."} It says nothing about this computer.`, ["github.com"])(one);
    return one.weekly && answer.state === "asked" ? { ...answer, state: "open" } : answer;
  } }
];

export function waysOut(asked: Asked, namesPlaces: boolean): readonly WayOut[] {
  return WAYS.map(({ id, title, page, read }) => {
    let answer: Answer;
    // The reason can name a file or an address, so it stays out of the answer.
    try { answer = read(asked); } catch { answer = { state: "unknown", text: "AMC cannot read this now. Run amc doctor to see what is wrong." }; }
    return { id, title, state: answer.state, text: answer.text, places: namesPlaces ? answer.places ?? [] : [], ...(page === undefined ? {} : { page }) };
  });
}

/** The AIs of companies that have a key on this computer, for everybody or for one agent, and ChatGPT when this person signed in to it. Null while AMC cannot read its key store. */
export async function connectedAis(workspace: string, principal: string | null, env: NodeJS.ProcessEnv = process.env): Promise<readonly string[] | null> {
  try {
    const store = new LocalCredentialsService({ env, projectDir: null, workspace, includeDotenv: false, watch: false });
    try {
      const has = (ref: string | null): boolean => ref !== null && store.describe(credentialRef(ref)).configured === true;
      const ofAgents = agentKeys(workspace);
      const usable = (id: string): boolean => {
        const place = placeOf(workspace, id);
        // An own address on this computer needs no key.
        return place !== null && (place.own && place.keyName === null || has(place.keyName) || ofAgents.some(({ provider, keyName }) => provider === id && has(keyName)));
      };
      return [...STUDIO_KEY_PROVIDERS.filter(usable), ...(principal !== null && has(`AMC_CHATGPT_SIGN_IN_${ownerKey(workspace, principal).slice(0, 32)}`) ? ["chatgpt"] : [])];
    } finally { await store.close(); }
  } catch { return null; }
}
