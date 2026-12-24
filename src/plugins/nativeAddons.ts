import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import type { z } from "zod";
import { pathExists } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { listPluginRequests, loadSignedPluginRegistriesConfig, type PendingPluginAction, type PluginRequest } from "./pluginApi.js";
import { loadInstalledPluginAssets } from "./pluginLoader.js";
import type { pluginManifestSchema } from "./pluginManifestSchema.js";
import { installedPluginTrust, verifyPluginPackage } from "./pluginPackage.js";
import { loadInstalledPluginsLock, pendingPackagePath, pluginInstalledPackagePath } from "./pluginStore.js";

/**
 * The add-ons for AMC itself, as the page Add-ons shows them (src/api/pluginAddons.ts): what is here, from which places a
 * person lets them come, and what waits for a yes. It reads this computer only and starts nothing.
 */
type Manifest = z.infer<typeof pluginManifestSchema>;
export interface NativeAddon {
  readonly id: string;
  readonly name: string;
  readonly about: string;
  readonly maker: string;
  readonly version: string;
  readonly addedAt: string;
  /** The place that it came from. Null when that place is not in the list any more. */
  readonly place: string | null;
  readonly key: string;
  /** What it changes, in sentences. */
  readonly changes: readonly string[];
  readonly off: boolean;
  /** Whether two people decide about "off": it brings rules or tests, or AMC cannot see what it brings. */
  readonly offNeedsTwo: boolean;
  /** False when AMC cannot check or read it. It uses nothing of it then. */
  readonly works: boolean;
}
export interface NativeRequest {
  readonly id: string;
  readonly action: PendingPluginAction["action"];
  readonly addon: string;
  readonly name: string;
  readonly version: string | null;
  readonly askedAt: string;
  readonly state: PluginRequest["state"];
  readonly said: number;
  readonly needed: number;
  readonly changes: readonly string[];
}
export interface NativeAddons {
  /** True when AMC cannot read or check its own list. */
  readonly broken: boolean;
  readonly addons: readonly NativeAddon[];
  readonly places: readonly { readonly id: string; readonly address: string; readonly key: string }[];
  readonly requests: readonly NativeRequest[];
}

const UNUSED: Partial<Record<Manifest["artifacts"][number]["kind"], string>> = {
  policy_pack: "rules", assurance_pack: "tests", compliance_map: "rules", transform_overlay: "rules", transform_intervention_library: "rules",
  outcome_template: "templates", casebook_template: "templates", learn_md: "texts"
};
/** Only what AMC does with an add-on today. What nothing reads yet is named as that. */
export function whatItChanges(artifacts: Manifest["artifacts"]): string[] {
  const kindsOfAgents = (one: Manifest["artifacts"][number]): boolean => one.kind === "learn_md" && basename(one.path, extname(one.path)).startsWith("canon-");
  const has = (kind: string): boolean => artifacts.some(one => one.kind === kind);
  const uses = [has("adapter") && "It adds a way to start an outside agent.", artifacts.some(kindsOfAgents) && "It adds kinds of agents and fields of work.",
    has("extension_module") && "It runs code, only on Linux and inside the fence."].filter(one => one !== false);
  const unused = [...new Set(artifacts.flatMap(one => kindsOfAgents(one) ? [] : UNUSED[one.kind] ?? []))], last = unused.pop();
  return last === undefined ? uses : [...uses, `It ${uses.length > 0 ? "also " : ""}brings ${unused.length > 0 ? `${unused.join(", ")} and ` : ""}${last}. AMC does not use them yet.`];
}

const GUARDS: readonly string[] = ["policy_pack", "assurance_pack", "compliance_map", "transform_overlay", "transform_intervention_library"];
const mayGuard = (manifest: Manifest | null): boolean => manifest === null || manifest.artifacts.some(one => GUARDS.includes(one.kind));

/** Null when the file is missing, is another one than the signed list names, or has no valid signature of its maker. */
function manifestOf(workspace: string, file: string, key: string, sha256: string): Manifest | null {
  try {
    if (!pathExists(file) || sha256Hex(readFileSync(file)) !== sha256) return null;
    const { ok, manifest } = verifyPluginPackage({ file, trust: installedPluginTrust(workspace, key) });
    return ok ? manifest : null;
  } catch { return null; } // a damaged package says nothing about itself
}
/** Words of the maker, without signs that nobody can see. */
const plain = (text: string, most: number): string => text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").trim().slice(0, most);
const words = (manifest: Manifest | null, id: string): { name: string; about: string } =>
  manifest === null ? { name: id, about: "" } : { name: plain(manifest.plugin.name, 200) || id, about: plain(manifest.plugin.description, 600) };

/** Requests that are over stay in view for a day, so that a person sees how they ended. */
const DAY = 86_400_000;

export function readNativeAddons(workspace: string): NativeAddons {
  try {
    const { integrity, statuses } = loadInstalledPluginAssets(workspace), lock = loadInstalledPluginsLock(workspace), { registries } = loadSignedPluginRegistriesConfig(workspace).pluginRegistries;
    const addons = lock.installed.map((one): NativeAddon => {
      const manifest = manifestOf(workspace, pluginInstalledPackagePath(workspace, one.id, one.version), one.publisherFingerprint, one.sha256);
      return { id: one.id, ...words(manifest, one.id), maker: manifest === null ? "" : plain(manifest.plugin.publisher.org, 200), version: one.version, addedAt: new Date(one.installedTs).toISOString(),
        place: registries.find(place => place.pinnedRegistryPubkeyFingerprint === one.registryFingerprint)?.id ?? null, key: one.publisherFingerprint,
        changes: manifest === null ? [] : whatItChanges(manifest.artifacts), off: one.off === true, offNeedsTwo: mayGuard(manifest), works: manifest !== null && statuses.some(status => status.id === one.id && status.loaded) };
    });
    const requests = listPluginRequests(workspace).filter(({ state, pending }) => state === "ready" || state === "waiting" || Date.now() - pending.createdTs < DAY).map(({ pending, ...rest }): NativeRequest => {
      const manifest = pending.packageSha256 === null ? null
        : manifestOf(workspace, pendingPackagePath(workspace, pending.approvalRequestId), pending.publisherFingerprint ?? "", pending.packageSha256);
      return { id: pending.approvalRequestId, action: pending.action, addon: pending.pluginId, name: manifest === null ? addons.find(one => one.id === pending.pluginId)?.name ?? pending.pluginId : words(manifest, pending.pluginId).name,
        version: pending.version, askedAt: new Date(pending.createdTs).toISOString(), changes: manifest === null ? [] : whatItChanges(manifest.artifacts), ...rest };
    });
    return { broken: !integrity.lockValid, addons, requests, places: registries.map(({ id, base, pinnedRegistryPubkeyFingerprint }) => ({ id, address: base, key: pinnedRegistryPubkeyFingerprint })) };
  } catch { return { broken: true, addons: [], places: [], requests: [] }; } // a list that does not verify is not shown
}
