/**
 * The proxy of a company. AMC takes the names that other programs take too: HTTPS_PROXY, HTTP_PROXY, ALL_PROXY and NO_PROXY,
 * in large or small letters. Node reads them only when it starts, and only with NODE_USE_ENV_PROXY=1, so `src/amc.ts` starts
 * once more with `networkEnvironment`. Nothing goes around a proxy that is named: AMC uses it, or says why it cannot.
 * A program on this computer is always asked directly. The proxy's own name and password never leave the environment.
 *
 * Only Node's own modules here, because the start of every command loads this file.
 */
import { spawnSync } from "node:child_process";
import { isIP } from "node:net";

export interface CompanyNetwork {
  /** The proxy as a program needs it, perhaps with a name and a password. Null: no proxy is used. */
  readonly proxy: string | null;
  /** The variable that named it. */
  readonly from: string | null;
  /** The addresses that are asked without the proxy, this computer always among them. */
  readonly direct: string;
  /** Why AMC cannot use the proxy that is named. Then nothing leaves this computer. */
  readonly problem: string | null;
  /** The shell names AMC's own door for other programs. AMC does not use it. */
  readonly ownDoor?: true;
}

/** A model server or AMC itself. With `::1` alone Node still sends `[::1]` to the proxy, so both stand here. */
const HERE = ["localhost", "127.0.0.1", "::1", "[::1]"];
export const isThisComputer = (host: string): boolean => /^(?:localhost|.+\.localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)$/i.test(host);

const PROXY_NAMES = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"];

/** The first of these names that is set. Node reads the small letters first, and an empty value there means "none". */
function named(env: NodeJS.ProcessEnv, ...names: string[]): { value: string; from: string } | null {
  for (const name of names) for (const from of [name.toLowerCase(), name]) {
    const value = env[from]?.trim();
    if (value === "") break;
    if (value !== undefined) return { value, from };
  }
  return null;
}

const withScheme = (address: string): string => address.includes("://") ? address : `http://${address}`;

/** Node takes only these two kinds, and does not start at all with another one. */
function usable(address: string): URL | null {
  const url = URL.canParse(address) ? new URL(address) : null;
  return url?.hostname && ["http:", "https:"].includes(url.protocol) && url.pathname === "/" ? url : null;
}

/** Node takes a proxy from the environment since 22.21 and 24. An older one would go around it. */
export function nodeTakesProxy(version: string): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return major >= 24 || (major === 22 && minor >= 21);
}

/** Host and port, never the name and the password. */
export function shownProxy(address: string): string {
  try { return new URL(address).host; } catch { return "the proxy"; }
}

/** AMC tells other programs to use AMC as their proxy. In such a shell AMC would ask itself. */
function ownDoor(url: URL, env: NodeJS.ProcessEnv, ports: readonly number[]): boolean {
  return isThisComputer(url.hostname) && (env.AMC_GATEWAY_URL !== undefined || [env.AMC_PROXY_PORT, "3211", ...ports.map(String)].includes(url.port));
}

/** `ports`: the doors of AMC that the files of a folder name, for whoever knows the folder. */
export function readCompanyNetwork(env: NodeJS.ProcessEnv, version = process.versions.node, ports: readonly number[] = []): CompanyNetwork {
  const typed = named(env, ...PROXY_NAMES), exceptions = named(env, "NO_PROXY")?.value ?? "";
  const direct = [...new Set([...exceptions.split(/[\s,]+/).filter(Boolean), ...HERE])].join(",");
  const answer = (proxy: string | null, problem: string | null = null): CompanyNetwork =>
    ({ proxy, from: proxy === null && problem === null ? null : typed?.from ?? null, direct, problem });
  if (typed === null || direct.split(",").includes("*")) return answer(null);
  const written = withScheme(typed.value), url = usable(written);
  if (/^socks/i.test(written)) return answer(null, "AMC cannot use this kind of proxy (SOCKS). Name an HTTP proxy.");
  if (url === null)
    return answer(null, `${typed.from} does not hold an address that AMC can read. It begins with http:// or https://.`);
  if (ownDoor(url, env, ports)) return { ...answer(null), ownDoor: true };
  if (!nodeTakesProxy(version)) return answer(null, `The proxy of your company needs Node 22.21 or newer. This is Node ${version}. The AMC app brings its own.`);
  return answer(written);
}

/** Is this address asked without the proxy? The same reading of the exceptions as in Node. */
export function goesDirect(host: string, port: string, direct: string): boolean {
  const asked = host.toLowerCase();
  if (isThisComputer(asked)) return true;
  return direct.split(",").some((entry) => {
    const [, name = entry, only] = /^(.+?):(\d+)$/.exec(isIP(entry) ? "" : entry) ?? [];
    if (only !== undefined && only !== port) return false;
    const wanted = name.toLowerCase().replace(/^\*(?=\.)/, "");
    return wanted.startsWith(".") ? asked.endsWith(wanted) : asked === wanted;
  });
}

/** Everything a program may need to know about the network, for one that gets a short list of names only. */
const NETWORK_NAMES = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy", "NODE_USE_ENV_PROXY", "NODE_EXTRA_CA_CERTS"];

/**
 * The environment for AMC's own programs. The person's own names stay as they are, because another program may read them;
 * what is missing is added. Nothing to change gives back the same object, so a start never repeats itself.
 */
export function networkEnvironment(env: NodeJS.ProcessEnv, version = process.versions.node): NodeJS.ProcessEnv {
  const { proxy, direct, problem } = readCompanyNetwork(env, version);
  const wanted: NodeJS.ProcessEnv = {};
  if (proxy === null) {
    if (problem === null && env.NODE_USE_ENV_PROXY !== undefined && named(env, ...PROXY_NAMES) !== null) wanted.NODE_USE_ENV_PROXY = undefined;
  } else {
    const plain = withScheme(named(env, "HTTP_PROXY")?.value ?? proxy);
    const spelled = (name: string): string => env[name.toLowerCase()] === undefined ? name : name.toLowerCase();
    Object.assign(wanted, { [spelled("HTTPS_PROXY")]: proxy, [spelled("NO_PROXY")]: direct, NODE_USE_ENV_PROXY: "1",
      [spelled("HTTP_PROXY")]: usable(plain) === null ? proxy : plain });
  }
  const changed = Object.entries(wanted).filter(([name, value]) => env[name] !== value);
  if (changed.length === 0) return env;
  return { ...env, ...Object.fromEntries(changed) };
}

/** Only the names about the network, ready for a program of AMC that gets nothing else from the shell. */
export function networkNames(env: NodeJS.ProcessEnv): Record<string, string> {
  const ready = networkEnvironment(env);
  return Object.fromEntries(NETWORK_NAMES.flatMap((name) => ready[name] === undefined ? [] : [[name, ready[name]]]));
}

/** Any of the names, also one that AMC does not use itself. */
export const proxyHasPassword = (env: NodeJS.ProcessEnv): boolean =>
  PROXY_NAMES.flatMap((name) => [env[name], env[name.toLowerCase()]]).some((value) => /^(?:[a-z0-9+.-]+:\/\/)?[^/@]*@/i.test(value?.trim() ?? ""));

/** Node writes that its reader of these names is new. A person cannot use that sentence. Only for AMC's own programs: an older Node does not start with an option that it does not know. */
export const QUIET = "--disable-warning=UNDICI-EHPA";

/** Node's own options for a program of AMC that starts with this environment. */
export const quietly = (env: NodeJS.ProcessEnv = process.env): readonly string[] => env.NODE_USE_ENV_PROXY === "1" ? [QUIET] : [];

/** The same command once more, with another environment. Never comes back. */
export function startAgain(env: NodeJS.ProcessEnv): never {
  const args = [QUIET, ...process.execArgv, ...process.argv.slice(1)];
  const set = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined));
  const replace = (process as { execve?: (file: string, args: string[], env: NodeJS.ProcessEnv) => never }).execve;
  if (replace !== undefined && process.platform !== "win32") replace(process.execPath, [process.execPath, ...args], set);
  const { status, error } = spawnSync(process.execPath, args, { stdio: "inherit", env: set });
  if (error) throw error;
  process.exit(status ?? 1);
}
