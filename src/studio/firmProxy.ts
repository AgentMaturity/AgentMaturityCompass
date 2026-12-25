/**
 * The proxy of a firm, for the questions to AI companies: what the program of a chat gets, what Connections says about it, and
 * why nothing may go out. Which proxy counts is decided in src/net/companyNetwork.ts. A program on this computer is always
 * asked directly. The proxy's own user name and password never leave the environment.
 */
import { loadGatewayConfig } from "../gateway/config.js";
import { STUB_PROVIDER_ID } from "../agent/stubProvider.js";
import { STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";
import { isThisComputer, networkEnvironment, readCompanyNetwork, shownProxy } from "../net/companyNetwork.js";
import { readStudioState } from "./studioState.js";

interface FirmProxy {
  /** For a program that asks an AI company: the four names, and what makes Node use them. */
  readonly env: NodeJS.ProcessEnv;
  /** The proxy as a person may read it, without a user name or a password. Null: none is used. */
  readonly through: string | null;
  /** Why AMC cannot use the proxy that is named. Then nothing goes to an AI company. */
  readonly problem: string | null;
  /** For Connections: how the questions leave this computer. Null when no proxy and no certificate is named. */
  readonly words: string | null;
}

export function firmProxy(environment: NodeJS.ProcessEnv, ownPorts: readonly number[], version = process.versions.node): FirmProxy {
  const { proxy, direct, problem, ownDoor } = readCompanyNetwork(environment, version, ownPorts);
  const certificates = environment.NODE_EXTRA_CA_CERTS?.trim(), trust = certificates ? { NODE_EXTRA_CA_CERTS: certificates } : {};
  const trusts = certificates ? ["AMC also trusts the certificates that this computer names. Your firm may be able to read what goes out."] : [];
  if (proxy === null) {
    const more = problem ?? (ownDoor === true ? "Your shell names AMC's own gateway as the proxy. That is for other programs, so AMC does not use it here." : null);
    return { env: trust, through: null, problem: problem === null ? null : `${problem} Nothing was sent.`, words: [more, ...trusts].filter(Boolean).join(" ") || null };
  }
  const ready = networkEnvironment(environment, version), others = direct.split(",").some(name => !isThisComputer(name)), through = shownProxy(proxy);
  // A company is always asked over https. The rest goes the same way, so nothing depends on which name was set.
  const both = Object.fromEntries(Object.entries({ HTTPS_PROXY: proxy, HTTP_PROXY: ready.http_proxy ?? ready.HTTP_PROXY, NO_PROXY: direct })
    .flatMap(([name, value]) => [[name, value], [name.toLowerCase(), value]]));
  return { env: { ...trust, ...both, NODE_USE_ENV_PROXY: "1" }, through, problem: null,
    words: [`Requests to AI companies go through ${through}${others ? ", except to the names in NO_PROXY" : ""}.`, ...trusts].join(" ") };
}

/** The ports of AMC's own gateway for other programs: the one that runs, and the one that its files name. */
function ownPorts(workspace: string, environment: NodeJS.ProcessEnv): number[] {
  const ask = (read: () => number | undefined): number => { try { return read() ?? 0; } catch { return 0; } }; // no file yet, or one that AMC cannot read
  return [ask(() => readStudioState(workspace)?.proxyPort), ask(() => loadGatewayConfig(workspace).proxy.port), Number(environment.AMC_PROXY_PORT ?? 0)].filter(port => port > 0);
}

export const proxyHere = (workspace: string, environment: NodeJS.ProcessEnv): FirmProxy => firmProxy(environment, ownPorts(workspace, environment));

/** For a program of AMC that asks AI companies itself. No name from the shell makes it accept a certificate that does not check out. */
export function withFirmProxy(workspace: string, environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...environment, NODE_USE_ENV_PROXY: undefined, NODE_TLS_REJECT_UNAUTHORIZED: undefined, ...proxyHere(workspace, environment).env };
}

/** An AI that is asked without leaving this computer. */
const here = (provider: string): boolean => provider === STUB_PROVIDER_ID || provider === "ondevice" || (STUDIO_LOCAL_PROVIDERS as readonly string[]).includes(provider);

/** What the program of a chat with this AI gets. */
export const chatProxyEnv = (workspace: string, environment: NodeJS.ProcessEnv, provider: string): NodeJS.ProcessEnv =>
  here(provider) ? {} : proxyHere(workspace, environment).env;

/** Why nothing may go to this AI: a proxy is named that AMC cannot use. Asked before anything leaves this computer. */
export const proxyProblem = (workspace: string, environment: NodeJS.ProcessEnv, provider: string): string | null =>
  here(provider) ? null : proxyHere(workspace, environment).problem;

/** Node takes the proxy only when it starts, so a program that began without it would go around it. */
export const goesAroundProxy = (workspace: string, environment: NodeJS.ProcessEnv): boolean =>
  environment.NODE_USE_ENV_PROXY !== "1" && proxyHere(workspace, environment).through !== null;

/** The same as `proxyProblem` for a question that Studio asks itself. */
export function studioProxyProblem(workspace: string, environment: NodeJS.ProcessEnv, provider: string): string | null {
  if (here(provider)) return null;
  const { problem, through } = proxyHere(workspace, environment);
  return problem ?? (goesAroundProxy(workspace, environment)
    ? `AMC runs without the proxy ${through} that this computer names. Start it with the command amc. Nothing was sent.` : null);
}
