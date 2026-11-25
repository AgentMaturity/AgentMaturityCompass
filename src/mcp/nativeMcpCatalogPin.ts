import { sha256Hex } from "../utils/hash.js";
import type { NativeMcpCatalog } from "./nativeMcpClient.js";

export interface NativeMcpCatalogPin {
  readonly identitySha256: string;
  readonly tools: readonly { readonly name: string; readonly sha256: string }[];
  readonly resourcesSha256: string;
  readonly instructionsSha256: string | null;
}

/** Preserve the lexical key order of existing catalog digests, including numeric-looking keys. */
export function mcpCanonicalJson(value: unknown, depth = 0): string {
  if (depth > 64) throw new Error("MCP value nesting limit exceeded");
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(item => mcpCanonicalJson(item, depth + 1)).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => `${JSON.stringify(k)}:${mcpCanonicalJson(v, depth + 1)}`).join(",")}}`;
}

/** Hash the full normalized tool, including metadata AMC uses when governing calls. */
export function createNativeMcpCatalogPin(catalog: Pick<NativeMcpCatalog, "protocol" | "tools" | "resources" | "resourceTemplates">,
  instructionsSha256: string | null): NativeMcpCatalogPin {
  const { protocol, tools, resources, resourceTemplates } = catalog;
  return {
    identitySha256: sha256Hex(mcpCanonicalJson(protocol)),
    tools: tools.map(tool => ({ name: tool.name, sha256: sha256Hex(mcpCanonicalJson(tool)) })),
    resourcesSha256: sha256Hex(mcpCanonicalJson({ resources, resourceTemplates })),
    instructionsSha256,
  };
}

export function compareNativeMcpCatalogPins(reviewed: NativeMcpCatalogPin, live: NativeMcpCatalogPin) {
  const before = new Map(reviewed.tools.map(({ name, sha256 }) => [name, sha256]));
  const after = new Map(live.tools.map(({ name, sha256 }) => [name, sha256]));
  const added = [...after.keys()].filter(name => !before.has(name)).sort();
  const removed = [...before.keys()].filter(name => !after.has(name)).sort();
  const changed = [...after.keys()].filter(name => before.has(name) && before.get(name) !== after.get(name)).sort();
  const identityChanged = reviewed.identitySha256 !== live.identitySha256;
  const resourcesChanged = reviewed.resourcesSha256 !== live.resourcesSha256;
  const instructionsChanged = reviewed.instructionsSha256 !== live.instructionsSha256;
  return added.length || removed.length || changed.length || identityChanged || resourcesChanged || instructionsChanged
    ? { added, removed, changed, identityChanged, resourcesChanged, instructionsChanged }
    : null;
}
