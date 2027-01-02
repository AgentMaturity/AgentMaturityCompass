import { existsSync } from "node:fs";
import { z } from "zod";
import type { LoadedNativeMcpConfiguration, NativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import { jsonForTerminal, shownServerText } from "./mcpAddReview.js";
import { compareNativeMcpCatalogPins, createNativeMcpCatalogPin, type NativeMcpCatalogPin } from "./nativeMcpCatalogPin.js";
import { recordNativeMcpPinAudit } from "./nativeMcpAudit.js";
import { mcpNeedsFrom } from "./mcpNeeds.js";
import { mcpExecutablePinSchema, type McpExecutablePin, type McpExecutableRefused } from "./mcpExecutablePin.js";
import type { NativeMcpCatalog, NativeMcpGrant, NativeMcpServer } from "./nativeMcpClient.js";

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const nativeMcpReviewPinSchema = z.strictObject({
  catalog: z.strictObject({
    identitySha256: sha256,
    resourcesSha256: sha256,
    instructionsSha256: sha256.nullable(),
    tools: z.array(z.strictObject({ name: z.string().min(1), sha256 })).max(258)
      .refine(tools => new Set(tools.map(tool => tool.name)).size === tools.length),
  }),
  launch: mcpExecutablePinSchema.optional(),
  strictCatalog: z.boolean().optional(),
  allowUnchangedSubset: z.boolean().optional(),
});
export interface NativeMcpReviewPin {
  readonly catalog: NativeMcpCatalogPin;
  readonly launch?: McpExecutablePin;
  readonly strictCatalog?: boolean;
  readonly allowUnchangedSubset?: boolean;
}

function pinState(pin: NativeMcpReviewPin | undefined) {
  if (!pin) return "reviewed-before-pinning";
  if (!pin.launch) return "catalog-pinned";
  if (pin.launch.kind === "acknowledged-unpinned") return "acknowledged-unpinned";
  if (pin.launch.classification !== "native-v2") return "reviewed-before-pinning";
  return pin.launch.script ? "entry-file-pinned" : "binary-pinned";
}

export function nativeMcpPinState(config: NativeMcpConfiguration) {
  return config.expectedCatalogDigest && config.grants?.length ? pinState(config.pin) : "unreviewed";
}

export function nativeMcpPinLabel(state: ReturnType<typeof nativeMcpPinState> | "pinned"): string {
  const descriptorLaunch = process.platform === "linux" && existsSync("/proc/self/fd");
  const beforeLaunch = descriptorLaunch ? "" : " · checked before launch, not at launch";
  switch (state) {
    case "binary-pinned": return "binary pinned" + beforeLaunch;
    case "entry-file-pinned": return "entry file pinned; imports not pinned · working directory is the workspace"
      + (process.platform === "win32" ? beforeLaunch : " · checked before launch and again when it answers");
    case "catalog-pinned": return "catalog pinned; server code not pinned";
    case "acknowledged-unpinned": return "not pinned (acknowledged)";
    case "reviewed-before-pinning": return "reviewed before pinning";
    case "pinned": return "earlier pin record";
    case "unreviewed": return "unreviewed";
  }
}

export function nativeMcpAllowsUnchangedSubset(pin: NativeMcpReviewPin | undefined): boolean {
  return pin?.allowUnchangedSubset === true && pin.strictCatalog !== true;
}

export function recordMountedMcpReview(workspace: string, loaded: LoadedNativeMcpConfiguration, catalogDigest: string,
  record: (receipt: Record<string, unknown>) => unknown): void {
  if (process.env.AMC_NO_SIGN === "1") return;
  const status = nativeMcpPinState(loaded.config);
  if (status === "unreviewed") return;
  const admittedSubset = catalogDigest !== loaded.config.expectedCatalogDigest;
  recordNativeMcpPinAudit(workspace, { serverId: loaded.config.server.id, configDigest: loaded.sha256,
    status: admittedSubset ? "catalog-mismatch" : status, pinLabel: nativeMcpPinLabel(status),
    ...(admittedSubset ? { reason: "Only unchanged granted tools were mounted. See the separate pin evidence session for the differences." } : {}),
  }, record);
}

interface Review {
  readonly configDigest?: string;
  readonly pin?: NativeMcpReviewPin;
  readonly launch?: McpExecutablePin;
}

const reviews = new WeakMap<NativeMcpServer, Review>();
const instructionDigests = new WeakMap<NativeMcpCatalog, string | null>();

export function bindMcpReview<T extends NativeMcpServer>(server: T, review: Review): T {
  reviews.set(server, review);
  return server;
}

export function rememberMcpInstructions(catalog: NativeMcpCatalog, digest: string | null): NativeMcpCatalog {
  instructionDigests.set(catalog, digest);
  return catalog;
}

export function reviewedMcpCatalogPin(catalog: NativeMcpCatalog) {
  return createNativeMcpCatalogPin(catalog, instructionDigests.get(catalog) ?? null);
}

export function mcpReviewedLaunch(server: NativeMcpServer, workspace: string) {
  const review = reviews.get(server);
  const executablePin = review?.pin?.launch ?? review?.launch;
  if (!executablePin) return {};
  return { executablePin, onExecutableRefusal: (error: McpExecutableRefused) => {
    if (review?.configDigest) {
      const session = recordNativeMcpPinAudit(workspace, {
        serverId: server.id, configDigest: review.configDigest, status: "launch-refused", reason: error.detail,
      });
      error.message += ` Evidence session ${session}.`;
    }
  } };
}

type Difference = NonNullable<ReturnType<typeof compareNativeMcpCatalogPins>>;
export class McpCatalogPinRefused extends Error {
  constructor(message: string, readonly difference: Difference | null) { super(message); }
}
/** What changed since the yes, for a person: "added share_note, removed find". */
export function mcpChangeWords(difference: Difference | null | undefined): string {
  return (["added", "changed", "removed"] as const).flatMap(kind => difference?.[kind].length
    ? [`${kind} ${difference[kind].map(name => shownServerText(name, 80)).join(", ")}`] : []).join(", ") || "what it says about itself";
}

function changedMetadata(difference: Difference): string[] {
  return [
    ...(difference.identityChanged ? ["reported server identity or protocol changed"] : []),
    ...(difference.resourcesChanged ? ["resource list changed"] : []),
    ...(difference.instructionsChanged ? ["server instructions changed"] : []),
  ];
}

function recordCatalogDifference(server: NativeMcpServer, workspace: string, configDigest: string, difference: Difference | null): string {
  const metadata = difference ? changedMetadata(difference) : ["aggregate catalog digest changed"];
  const session = recordNativeMcpPinAudit(workspace, { serverId: server.id, configDigest,
    status: "catalog-mismatch", reason: metadata.join(". "), added: difference?.added ?? [],
    changed: difference?.changed ?? [], removed: difference?.removed ?? [] });
  const tools = difference ? (["added", "changed", "removed"] as const).flatMap(kind => difference[kind].length
    ? [`${kind} ${difference[kind].map(name => jsonForTerminal(name)).join(", ")}`] : []) : [];
  return `MCP ${server.id} catalog differs from the review. ${[...tools, ...metadata].join(". ")}. Review again with amc mcp add --force. Evidence session ${session}.`;
}

export function mcpMountCatalogMatches(server: NativeMcpServer, workspace: string, initial: NativeMcpCatalog, current: NativeMcpCatalog): boolean {
  const review = reviews.get(server);
  if (!review?.pin || !review.configDigest) return current.digest === initial.digest;
  if (current.digest === initial.digest && current.protocol === initial.protocol) return true;
  const difference = compareNativeMcpCatalogPins(reviewedMcpCatalogPin(initial), reviewedMcpCatalogPin(current));
  if (!difference && current.digest === initial.digest) return true;
  process.stderr.write(recordCatalogDifference(server, workspace, review.configDigest, difference) + "\n");
  return false;
}

export function admitMcpCatalog(server: NativeMcpServer, workspace: string, catalog: NativeMcpCatalog,
  expectedDigest: string, grants: readonly NativeMcpGrant[]): readonly NativeMcpGrant[] {
  const review = reviews.get(server);
  const pin = review?.pin;
  if (!pin) {
    if (catalog.digest !== expectedDigest) throw new Error("MCP catalog differs from the reviewed digest");
    return grants;
  }
  const difference = compareNativeMcpCatalogPins(pin.catalog, reviewedMcpCatalogPin(catalog));
  if (!difference && catalog.digest === expectedDigest) return grants;
  const message = recordCatalogDifference(server, workspace, review.configDigest!, difference) + " ";
  if (!difference || !nativeMcpAllowsUnchangedSubset(pin) || difference.identityChanged || difference.resourcesChanged || difference.instructionsChanged) {
    throw new McpCatalogPinRefused(message + "Mount refused.", difference);
  }
  const withheld = new Set([...difference.changed, ...difference.removed, ...difference.added]);
  const unchanged = grants.filter(grant => !withheld.has(grant.name));
  if (!unchanged.length) throw new McpCatalogPinRefused(message + "No unchanged granted tools remain.", difference);
  process.stderr.write(message + "Only unchanged granted tools are available.\n");
  return unchanged;
}

export function noteMcpMountPin(server: NativeMcpServer, workspace: string): void {
  const review = reviews.get(server);
  if (!review?.configDigest) return;
  const unpinned = review.pin?.launch?.kind === "acknowledged-unpinned";
  if (unpinned) {
    const session = recordNativeMcpPinAudit(workspace, { serverId: server.id, configDigest: review.configDigest, status: "acknowledged-unpinned",
      pinLabel: nativeMcpPinLabel("acknowledged-unpinned") });
    process.stderr.write(`MCP ${server.id} not pinned (acknowledged). Its launcher can fetch or select code at startup. Evidence session ${session}.\n`);
  }
}

export function reportMcpMountPin(server: NativeMcpServer): void {
  const review = reviews.get(server);
  if (!review?.configDigest) return;
  const state = pinState(review.pin);
  // A chat starts its programs with every question. What is pinned stands in amc mcp list, and only an old yes needs a word.
  if (state === "acknowledged-unpinned" || (mcpNeedsFrom() !== null && state !== "reviewed-before-pinning")) return;
  const next = state === "reviewed-before-pinning" ? " Review again with amc mcp add --force to pin it." : "";
  process.stderr.write(`MCP ${server.id} ${nativeMcpPinLabel(state)}.${next}\n`);
}
