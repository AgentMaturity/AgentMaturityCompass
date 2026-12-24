/**
 * The proxy of a firm. AMC takes the names that other programs take from the shell too: HTTPS_PROXY, HTTP_PROXY, NO_PROXY and
 * NODE_EXTRA_CA_CERTS. Studio reads them when it starts and hands them to the program of a chat. When a proxy is named, no
 * question to an AI company goes around it: AMC uses the proxy, or it says why it cannot and sends nothing. The sign-in with a
 * ChatGPT plan cannot use one yet, so it is refused. A program on this computer is always asked directly. The proxy's own user name and password never leave the environment.
 */
import { loadGatewayConfig } from "../gateway/config.js";
import { STUB_PROVIDER_ID } from "../agent/stubProvider.js";
import { STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";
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

/** Node reads the small letters first. */
const named = (environment: NodeJS.ProcessEnv, name: string): string | null =>
  (environment[name.toLowerCase()] ?? environment[name])?.trim() || null;
const HERE = ["localhost", "127.0.0.1", "::1"];
const loopback = (host: string): boolean => /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(host);

/** `fetch` takes a proxy from the environment since Node 22.21 and Node 24. An older one would go around it. */
export function nodeTakesProxy(version: string): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return major >= 24 || (major === 22 && minor >= 21);
}

export function firmProxy(environment: NodeJS.ProcessEnv, ownPorts: readonly number[], version = process.versions.node): FirmProxy {
  const certificates = named(environment, "NODE_EXTRA_CA_CERTS");
  const trust = certificates === null ? {} : { NODE_EXTRA_CA_CERTS: certificates };
  const trusts = certificates === null ? [] : ["AMC also trusts the certificates that this computer names. Your firm may be able to read what goes out."];
  const none = (more: readonly string[] = [], problem: string | null = null): FirmProxy =>
    ({ env: trust, through: null, problem, words: [...more, ...trusts].join(" ") || null });
  const typed = named(environment, "HTTPS_PROXY") ?? named(environment, "HTTP_PROXY"), direct = named(environment, "NO_PROXY");
  if (typed === null || direct === "*") return none();
  const unusable = (why: string): FirmProxy => none([why], `${why} Nothing was sent.`);

  const written = typed.includes("://") ? typed : `http://${typed}`;
  const url = URL.canParse(written) ? new URL(written) : null;
  // A password with a bare "#", "/" or "?" ends the address early. What is left of it would then stand on a page.
  if (url === null || !url.hostname || url.pathname.length > 1 || url.search || url.hash) return unusable("AMC cannot read the address of the proxy that this computer names.");
  if (url.protocol !== "http:" && url.protocol !== "https:") return unusable("AMC cannot use this kind of proxy. It takes one that begins with http:// or https://.");
  // The connect wizard prints this for other programs. AMC would ask itself.
  if (loopback(url.hostname) && ownPorts.includes(Number(url.port)))
    return none(["Your shell names AMC's own gateway as the proxy. That is for other programs, so AMC does not use it here."]);
  if (!nodeTakesProxy(version)) return unusable(`AMC needs Node 22.21 or Node 24 to use the proxy that this computer names. This is Node ${version}.`);

  const skip = [...new Set([...(direct ?? "").split(/[\s,]+/).filter(Boolean), ...HERE])].join(",");
  const others = skip.split(",").filter(name => !HERE.includes(name)).length > 0;
  // A company is always asked over https. The rest goes the same way, so nothing depends on which name was set.
  const both = Object.fromEntries(Object.entries({ HTTPS_PROXY: written, HTTP_PROXY: named(environment, "HTTP_PROXY") ?? written, NO_PROXY: skip })
    .flatMap(([name, value]) => [[name, value], [name.toLowerCase(), value]]));
  return { env: { ...trust, ...both, NODE_USE_ENV_PROXY: "1" }, through: url.host, problem: null,
    words: [`Requests to AI companies go through ${url.host}${others ? ", except to the names in NO_PROXY" : ""}.`, ...trusts].join(" ") };
}

/** The ports of AMC's own gateway for other programs: the one that runs, and the one that its files name. */
function ownPorts(workspace: string, environment: NodeJS.ProcessEnv): number[] {
  const ask = (read: () => number | undefined): number => { try { return read() ?? 0; } catch { return 0; } }; // no file yet, or one that AMC cannot read
  return [ask(() => readStudioState(workspace)?.proxyPort), ask(() => loadGatewayConfig(workspace).proxy.port), Number(environment.AMC_PROXY_PORT ?? 0)].filter(port => port > 0);
}

export const proxyHere = (workspace: string, environment: NodeJS.ProcessEnv): FirmProxy => firmProxy(environment, ownPorts(workspace, environment));

/** Node says with each start that its way through a proxy is still experimental. A person can do nothing about that. */
export const NO_PROXY_WARNING = "--disable-warning=UNDICI-EHPA";

/** For a program of AMC that asks AI companies itself. No name from the shell makes it accept a certificate that does not check out. */
export function withFirmProxy(workspace: string, environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...environment, NODE_USE_ENV_PROXY: undefined, NODE_TLS_REJECT_UNAUTHORIZED: undefined, ...proxyHere(workspace, environment).env };
}

/** An AI that is asked without leaving this computer. */
const here = (provider: string): boolean => provider === STUB_PROVIDER_ID || provider === "ondevice" || (STUDIO_LOCAL_PROVIDERS as readonly string[]).includes(provider);

/** What the program of a chat with this AI gets. */
export const chatProxyEnv = (workspace: string, environment: NodeJS.ProcessEnv, provider: string): NodeJS.ProcessEnv =>
  here(provider) ? {} : proxyHere(workspace, environment).env;

/** The sign-in with a ChatGPT plan and its renewal ask OpenAI over a connection that never takes a proxy (`oidcFetchJson`). */
export function planProxyProblem(workspace: string, environment: NodeJS.ProcessEnv): string | null {
  const { problem, through } = proxyHere(workspace, environment);
  return problem ?? (through === null ? null : `AMC cannot use a ChatGPT plan through the proxy ${through} yet. Use an AI with a key. Nothing was sent.`);
}

/** Why nothing may go to this AI: a proxy is named that AMC cannot use. Asked before anything leaves this computer. */
export const proxyProblem = (workspace: string, environment: NodeJS.ProcessEnv, provider: string): string | null =>
  here(provider) ? null : provider === "chatgpt" ? planProxyProblem(workspace, environment) : proxyHere(workspace, environment).problem;

/** The same for a question that Studio asks itself. Node takes the proxy only when it starts, so a Studio that began without it would go around it. */
export function studioProxyProblem(workspace: string, environment: NodeJS.ProcessEnv, provider: string): string | null {
  if (here(provider)) return null;
  const { problem, through } = proxyHere(workspace, environment);
  return problem ?? (through !== null && environment.NODE_USE_ENV_PROXY !== "1"
    ? `AMC runs without the proxy ${through} that this computer names. Set NODE_USE_ENV_PROXY=1 and NO_PROXY=${proxyHere(workspace, environment).env.NO_PROXY}, then start it again. Nothing was sent.` : null);
}
