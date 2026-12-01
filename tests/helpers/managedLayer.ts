/**
 * HP-22 test seam: an organisation folder in a temporary directory that the loader treats as root-owned.
 *
 * A test file mocks `src/managed/managedPaths.js` with `mockedManagedPaths()`. That replaces three things only: the folder
 * path, which owners count as root (root and this test's own uid), and the extra write check (a set of paths the test
 * marks writable). Every mode-bit, symbolic-link, signature and expiry check runs for real against real files.
 */
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { rootOwnedDirectories } from "../../src/sandbox/rootOwnedPath.js";
import { ed25519KeyId } from "../../src/trust/trustList.js";
import { signManagedPolicy, type ManagedEnvelope } from "../../src/managed/managedPolicy.js";

import { layer } from "./managedLayerPaths.js";

export { layer } from "./managedLayerPaths.js";

export interface OrgKey { readonly privateKeyPem: string; readonly publicKeyPem: string; readonly keyId: string }

export function orgKey(): OrgKey {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ format: "pem", type: "spki" }).toString();
  return { privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(), publicKeyPem, keyId: ed25519KeyId(publicKeyPem)! };
}

export function policyBody(floor: Record<string, unknown>, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { type: "amc.managed-policy", version: 1, policyId: "acme-eng", sequence: 7, issuedAt: new Date(Date.now() - 60_000).toISOString(), floor, ...extra };
}

/** Each folder from `path` up to `/` with its owner and mode, for a fixture error that explains itself. */
function chainModes(path: string): string {
  const rows: string[] = [];
  for (let current = path; ; current = dirname(current)) {
    const info = lstatSync(current, { throwIfNoEntry: false });
    rows.push(`${current} ${info ? `uid ${info.uid} mode ${(info.mode & 0o7777).toString(8)}${info.isSymbolicLink() ? " symlink" : ""}` : "missing"}`);
    if (current === dirname(current)) return rows.join("; ");
  }
}

/**
 * A base folder whose whole chain passes the loader's owner and write-bit check for this test's uid. The temp folder
 * does on macOS. On Linux it is /tmp (mode 1777), which the loader rightly refuses, and the home folder during tests is
 * the guard's home under it; so the checkout's ignored tmp/ folder is used there (an allowed write root of the test
 * guard; the HP-27 conformance probes already load a floor from the checkout on the Linux runners). Fails loudly when
 * none passes rather than testing a refused folder by accident.
 */
export function layerBase(): string {
  const owner = (uid: number): boolean => uid === 0 || uid === process.getuid!();
  const real = realpathSync(tmpdir());
  if (rootOwnedDirectories(real, owner)) return real;
  const checkout = join(realpathSync(join(import.meta.dirname, "..", "..")), "tmp", "managed-layer");
  mkdirSync(checkout, { recursive: true, mode: 0o700 });
  chmodSync(checkout, 0o700);
  if (rootOwnedDirectories(checkout, owner)) return checkout;
  throw new Error(`test fixture: no base folder is owned by root or this user without group/other write: ${chainModes(real)} | ${chainModes(checkout)}`);
}

/** A fresh folder (0755, under a 0700 parent in layerBase()) that the mocked loader reads; returns it. */
export function newLayerDir(): string {
  const parent = realpathSync(mkdtempSync(join(layerBase(), "amc-hp22-org-")));
  const dir = join(parent, "managed");
  mkdirSync(dir, { mode: 0o755 });
  chmodSync(dir, 0o755);
  layer.dir = dir;
  layer.writable = new Set();
  layer.foreignUid = false;
  return dir;
}

export function writeLayerFile(name: string, value: unknown, mode = 0o644): string {
  const path = join(layer.dir!, name);
  writeFileSync(path, typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
  chmodSync(path, mode);
  return path;
}

/** Install a pin naming `keys` (threshold) and a policy signed by `signers`. */
export function installLayer(floor: Record<string, unknown>, opts: { keys?: OrgKey[]; signers?: OrgKey[]; threshold?: number; extra?: Record<string, unknown> } = {}): ManagedEnvelope {
  if (layer.dir === null) newLayerDir();
  const keys = opts.keys ?? [orgKey()];
  const signers = opts.signers ?? keys;
  const body = policyBody(floor, opts.extra);
  let envelope: ManagedEnvelope | undefined;
  for (const key of signers) envelope = signManagedPolicy(body, key.privateKeyPem, envelope);
  writeLayerFile("managed-roots.json", { type: "amc.managed-roots", version: 1, roots: keys.map(key => key.keyId), threshold: opts.threshold ?? 1 });
  writeLayerFile("managed-policy.json", envelope);
  return envelope!;
}

export function removeLayer(): void {
  if (layer.dir !== null) rmSync(join(layer.dir, ".."), { recursive: true, force: true });
  layer.dir = null;
  layer.writable = new Set();
  layer.foreignUid = false;
}
