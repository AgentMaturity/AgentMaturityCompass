/**
 * The way out for a request that checks its address first: web pages, messages, time stamps, sign-ins, a check of an address.
 * Without a proxy it goes to the checked address on a connection of its own, as before. With one, the proxy looks up the name
 * again, so AMC can only check beforehand. The list of allowed hosts counts first in every case. An inner address that this
 * computer finds is refused, and one that a person listed as a number is asked directly: the proxy never hears of it.
 * A name that only the proxy can look up goes out unchecked, and every record of the request says so.
 */
import { Agent as HttpAgent, type RequestOptions } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import { isIP } from "node:net";
import { canonicalHost, decideEgress, isNonPublicAddress, pinnedLookup, resolveAddresses, resolveAndCheck, type EgressCheck } from "../enforce/egressAllowlist.js";
import { emitGuardEvent } from "../enforce/evidenceEmitter.js";
import { goesDirect, readCompanyNetwork } from "./companyNetwork.js";

const PROXY_LOOKED = "The proxy looked up this address. AMC did not check it.";
const INSIDE = "AMC does not open addresses inside your network for an AI.";

/** A name for the whole net ends in letters. Anything else means a computer nearby, or a number in another spelling. */
const canBeOutside = (name: string): boolean => /\.[a-z][a-z0-9-]*$/.test(name) && !/\.(?:local|localhost|internal|home\.arpa)$/.test(name);

const refused = (addresses: readonly string[], reason: string): EgressCheck => ({ addresses, decision: { allowed: false, reason } });

/** `resolveAndCheck` for one request to `host` and `port`, with the proxy of the company in mind. */
export async function checkWayOut(host: string, port: string | number, policy: { readonly allowHosts: readonly string[] },
  resolve: (name: string) => Promise<readonly string[]> = resolveAddresses, env: NodeJS.ProcessEnv = process.env): Promise<EgressCheck> {
  const { proxy, direct, problem } = readCompanyNetwork(env), name = canonicalHost(host);
  if ((proxy === null && problem === null) || goesDirect(name, String(port), direct)) return resolveAndCheck(name, policy, resolve);
  const listed = decideEgress(name, [], policy), outside = name.replace(/\.$/, "");
  if (!listed.allowed) return refused([], listed.reason);
  if (isIP(name) === 0 && !canBeOutside(outside)) return refused([], INSIDE);
  const check = await resolveAndCheck(name, policy, resolve);
  if (!check.decision.allowed && check.unresolved !== true) return check;
  if (check.addresses.some(isNonPublicAddress)) return check;
  if (problem !== null) return { ...refused([], `${problem} Nothing was sent.`), noWay: true };
  return check.unresolved === true ? { addresses: [], decision: { allowed: true, reason: PROXY_LOOKED }, throughProxy: true } : { ...check, throughProxy: true };
}

/** The options of one request that `checkWayOut` allowed. Never a connection to an address that nobody checked, except by the proxy. */
export function wayOut(protocol: string, check: Pick<EgressCheck, "addresses" | "throughProxy">, env: NodeJS.ProcessEnv = process.env): Pick<RequestOptions, "agent" | "lookup"> {
  if (check.throughProxy === true) {
    const { proxy } = readCompanyNetwork(env);
    if (proxy === null) throw new Error("The proxy is no longer named. Nothing was sent.");
    const options = { keepAlive: false, proxyEnv: { HTTPS_PROXY: proxy, HTTP_PROXY: proxy } };
    return { agent: protocol === "https:" ? new HttpsAgent(options) : new HttpAgent(options) };
  }
  const lookup = pinnedLookup(check.addresses);
  if (lookup === undefined) throw new Error("There is no checked address. Nothing was sent.");
  return { agent: false, lookup };
}

/** The word in the record of a request that a proxy carried. A direct request needs none: its address was checked. */
export const lookedUp = (check: Pick<EgressCheck, "addresses" | "throughProxy">): { lookedUp?: "checked here" | "looked up by the proxy" } =>
  check.throughProxy !== true ? {} : { lookedUp: check.addresses.length > 0 ? "checked here" : "looked up by the proxy" };

/** For a request that has no row of its own to carry the word: messages, time stamps, sign-ins, a signing service. */
export function recordUnchecked(check: Pick<EgressCheck, "addresses" | "throughProxy">, host: string, port: string | number, workspace?: string): void {
  if (check.throughProxy === true && check.addresses.length === 0) emitGuardEvent({ ...(workspace === undefined ? {} : { workspace }), agentId: "system",
    moduleCode: "NETWORK", decision: "warn", severity: "low", reason: PROXY_LOOKED, meta: { host, port: Number(port), ...lookedUp(check) } });
}
