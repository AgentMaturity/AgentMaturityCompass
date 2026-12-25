import { listProviderTemplates } from "../providers/providerTemplates.js";
import { admitFolderContent } from "../security/workspaceTrust.js";
import type { GatewayConfig } from "./config.js";

type Upstream = GatewayConfig["upstreams"][string];

/** `${NAME_BASE_URL}` or `${NAME_BASE_URL:-address}`, and nothing else: the person's own environment names the address. */
const FROM_ENVIRONMENT = /^\$\{([A-Za-z0-9_]+)_BASE_URL(?::-([^}]*))?\}$/;

/** True when the address comes from AMC's own list or from the person's environment, or when no value of theirs goes to it. */
function addressOfPerson({ baseUrl, auth }: Upstream): boolean {
  if (auth.type === "none") return [...baseUrl.matchAll(/\$\{([^}:]*)/g)].every(([, name]) => name!.endsWith("_BASE_URL"));
  const key = auth.env === "GOOGLE_AI_KEY" ? "GEMINI_API_KEY" : auth.env; // what `amc setup` writes for Gemini
  const known = (address: string): boolean => listProviderTemplates().some(one => one.defaultAuthEnv === key && one.defaultBaseUrl === address);
  const [, name, fallback] = FROM_ENVIRONMENT.exec(baseUrl) ?? [];
  if (name === undefined) return known(baseUrl);
  return key.startsWith(`${name}_`) && (fallback === undefined || known(fallback));
}

/**
 * The upstreams of a gateway.yaml that wait until a person trusts the folder: the file names an address of its own, and
 * a key or another value of the environment would go there. The signature of the file does not settle it, because the
 * folder brings the key that checks it. The rule is the one for the folder's hooks and programs (`admitFolderContent`).
 */
export function waitingUpstreams(workspace: string, config: GatewayConfig): ReadonlySet<string> {
  const own = Object.entries(config.upstreams).filter(([, upstream]) => !addressOfPerson(upstream)).map(([id]) => id);
  return new Set(own.length === 0 || admitFolderContent(workspace).loaded ? [] : own);
}

/** The upstreams for a gateway: one that waits has no address, so it gets no request, no key and no lookup of its name. */
export function holdUpstreams(workspace: string, config: GatewayConfig): { readonly waiting: ReadonlySet<string>; readonly upstreams: GatewayConfig["upstreams"] } {
  const waiting = waitingUpstreams(workspace, config);
  return { waiting, upstreams: Object.fromEntries(Object.entries(config.upstreams).map(([id, upstream]) => [id, waiting.has(id) ? { ...upstream, baseUrl: "" } : upstream])) };
}

/** What a person reads about an upstream that waits. */
export const trustForUpstreams = (ids: Iterable<string>): string => `AMC sends no key to ${[...ids].join(", ")}: .amc/gateway.yaml of this folder names the address, `
  + "and nobody has trusted this folder on this computer. Look at that file. If it is yours, type amc trust workspace, then start AMC again.";
