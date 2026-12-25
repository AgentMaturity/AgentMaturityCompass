import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { verifyArtifactBytesSignature } from "../../lifecycle/artifactSignature.js";
import { verifyAuditorSignatureBytes } from "../../org/orgSignatureBytes.js";
import { readContainedOrNull } from "../../utils/containedFs.js";

// These package layouts embed a copy of selected .amc resources, not a second ledger.
// A directory name alone cannot remove a workspace from storage admission or hold checks.
const snapshot = /(?:^|\/)(\.amc\/(?:agents\/[^/]+\/)?enforce\/resources\/snapshots\/(enforce-resources-[0-9a-f]{16}))\/files$/;
const release = /(?:^|\/)(a4-releases\/(a4p_[0-9a-f]{32})\/a4r_[0-9a-f]{32})\/resources$/;

/** Return the workspace that signed this resource selection, or fall back to full nested workspace checks. */
export function resourceCopyOwner(root: string, folder: string, selected: ReadonlySet<string>): string | null {
  const snap = snapshot.exec(folder);
  const match = snap ?? release.exec(folder);
  if (!match) return null;
  const owner = join(root, folder.slice(0, match.index));
  const directory = join(root, folder, ".amc");
  try {
    if (realpathSync(directory) !== directory || !lstatSync(directory).isDirectory()) return null;
    const prefix = match[1]!;
    const bytes = readContainedOrNull(owner, snap ? prefix + ".json" : prefix + "/manifest.json", 16 * 1024 * 1024);
    const signature = readContainedOrNull(owner, snap ? prefix + ".json.sig" : prefix + "/manifest.sig", 64 * 1024);
    if (!bytes || !signature) return null;
    const valid = snap
      ? verifyArtifactBytesSignature({ workspace: owner, artifactKind: "enforce-resource-snapshot", bytes,
          signature: JSON.parse(signature.toString("utf8")) })
      : verifyAuditorSignatureBytes(owner, "A4_PACKAGE", bytes, signature).valid;
    if (!valid) return null;
    const parsed = JSON.parse(bytes.toString("utf8"));
    if (snap ? parsed.manifestId !== match[2] : parsed.schema !== "amc.a4-package/v1" || parsed.package?.projectId !== match[2]) return null;
    const paths = new Set<string>();
    for (const row of snap ? parsed.resources : parsed.files) {
      if (typeof row.path !== "string" || (snap ? row.exists !== true : row.kind !== "resource")) continue;
      const path = snap ? row.path : row.path.replace(/^resources\//, "");
      if (path.startsWith(".amc/") && !path.split("/").includes("..")) paths.add(path);
    }
    // Even files excluded by policy can identify a real workspace. Inspect the whole top level.
    const names = new Set([...paths].map(p => p.split("/")[1]));
    if (readdirSync(directory).some(name => !names.has(name) || ["keys", "evidence.sqlite", "residency", "ops-policy.yaml", "vault.amcvault"].includes(name))) return null;
    for (const file of selected) {
      let path = file;
      while (snap && !paths.has(path) && path.includes("/")) path = dirname(path).replaceAll("\\", "/");
      if (!paths.has(path)) return null;
    }
    return owner;
  } catch {
    return null;
  }
}
