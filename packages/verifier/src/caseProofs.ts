import { canonicalize } from "./canonical.js";
import { parseJson } from "./strictJson.js";
import { anyRecord, arr, nonEmpty, sha256 } from "./schema.js";
import { UnsupportedCase } from "./caseTar.js";

const encoder = new TextEncoder();
const hex = (data: Uint8Array) => Array.from(data, (b) => b.toString(16).padStart(2, "0")).join("");
const unhex = (s: string) => Uint8Array.from(sha256(s, "digest").match(/../g)!, (part) => parseInt(part, 16));
export const utf8 = (bytes: Uint8Array): string => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
export async function hash(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? encoder.encode(data) : Uint8Array.from(data);
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}
export function requireMatch(ok: unknown): asserts ok {
  if (!ok) throw new Error("Case file mismatch");
}
function decode(value: unknown) {
  const s = nonEmpty(value, "signature");
  const binary = atob(s);
  requireMatch(btoa(binary) === s);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export async function signedDigest(digest: string, sig: Record<string, unknown>, pem: string, root = false): Promise<string> {
  requireMatch(sig.digestSha256 === digest);
  const signature = decode(sig.signature);
  requireMatch(signature.length === 64);
  let alg: unknown = "ed25519";
  if (sig.envelope !== undefined) {
    const env = anyRecord(sig.envelope, "envelope"),
      signer = anyRecord(env.signer, "signer");
    const key = utf8(decode(env.pubkeyB64));
    requireMatch(env.v === 1 && env.sigB64 === sig.signature && env.fingerprint === (await hash(key)));
    requireMatch(
      ["VAULT", "NOTARY"].includes(String(signer.type)) && ["SOFTWARE", "HARDWARE"].includes(String(signer.attestationLevel))
    );
    requireMatch(!signer.notaryFingerprint || signer.notaryFingerprint === env.fingerprint);
    requireMatch(Number.isSafeInteger(env.signedTs) && (root || key.trim() === pem.trim()));
    pem = key;
    alg = env.alg;
  }
  if (alg !== "ed25519" && alg !== "ecdsa-p256-sha256") throw new UnsupportedCase();
  const match = /^-----BEGIN PUBLIC KEY-----\s+([A-Za-z0-9+/=\s]+)\s+-----END PUBLIC KEY-----$/.exec(pem.trim());
  requireMatch(match);
  const curve = alg === "ecdsa-p256-sha256";
  if (curve) {
    const s = BigInt("0x" + hex(signature.slice(32)));
    requireMatch(s > 0n && s <= 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n / 2n);
  }
  const key = await crypto.subtle.importKey(
    "spki",
    decode(match[1]!.replace(/\s/g, "")),
    curve ? { name: "ECDSA", namedCurve: "P-256" } : "Ed25519",
    false,
    ["verify"]
  );
  requireMatch(await crypto.subtle.verify(curve ? { name: "ECDSA", hash: "SHA-256" } : "Ed25519", key, signature, unhex(digest)));
  return hash(pem);
}

export type Members = Map<string, Uint8Array>;
export function readObject(files: Members, name: string): Record<string, unknown> {
  return anyRecord(parseJson(files.get(name)!, 64), name);
}
export function sameIds(value: unknown, expected: string[]): boolean {
  const ids = arr(nonEmpty, { max: 2048 })(value, "ids");
  return new Set(ids).size === ids.length && canonicalize(ids.sort()) === canonicalize([...expected].sort());
}

async function inclusion(proof: Record<string, unknown>, root: Record<string, unknown>) {
  const algorithm = root.algorithm ?? "amc-legacy-v1";
  requireMatch((proof.algorithm ?? "amc-legacy-v1") === algorithm && root.root === proof.rootHash);
  if (algorithm !== "rfc9162-sha256" && algorithm !== "amc-legacy-v1") throw new UnsupportedCase();
  const event = sha256(proof.eventHash, "event");
  const rfc = algorithm === "rfc9162-sha256";
  let index = Number(proof.leafIndex),
    last = Number(root.leafCount) - 1;
  if (rfc)
    requireMatch(
      Number.isSafeInteger(proof.leafIndex) &&
        Number.isSafeInteger(root.leafCount) &&
        index >= 0 &&
        index <= last &&
        (proof.treeSize === undefined || proof.treeSize === root.leafCount)
    );
  let value = rfc ? await hash(Uint8Array.of(0, ...unhex(event))) : await hash("leaf:" + event);
  for (const step of arr(anyRecord, { max: 64 })(proof.merklePath, "path")) {
    const sibling = sha256(step.hash, "step");
    let left = step.position === "left";
    if (rfc) {
      requireMatch(last > 0);
      left = index % 2 === 1 || index === last;
      if (left)
        while (index && index % 2 === 0) {
          index /= 2;
          last = Math.floor(last / 2);
        }
      index = Math.floor(index / 2);
      last = Math.floor(last / 2);
    }
    requireMatch(step.position === (left ? "left" : "right"));
    const a = left ? sibling : value,
      b = left ? value : sibling;
    value = rfc ? await hash(Uint8Array.of(1, ...unhex(a), ...unhex(b))) : await hash("node:" + a + ":" + b);
  }
  requireMatch((!rfc || last === 0) && value === root.root);
}

export async function checkProofs(files: Members, binder: Record<string, unknown>, pem: string): Promise<void> {
  const bindings = anyRecord(binder.proofBindings, "proofs");
  const calc = readObject(files, "meta/calculation-manifest.json");
  requireMatch((await hash(canonicalize(calc))) === bindings.calculationManifestSha256);
  for (const kind of ["merkle", "transparency"]) {
    const bytes = files.get("proofs/" + kind + ".root.json");
    requireMatch((bytes ? await hash(bytes) : "0".repeat(64)) === bindings[kind + "RootSha256"]);
  }
  const paths = [...files.keys()].filter((p) => p.startsWith("proofs/inclusion/"));
  const ids: string[] = [],
    events: string[] = [];
  if (paths.length) {
    const name = "proofs/merkle.root.json";
    const root = readObject(files, name);
    await signedDigest(await hash(files.get(name)!), readObject(files, "proofs/merkle.root.sig"), pem, true);
    for (const path of paths) {
      const proof = readObject(files, path);
      const event = sha256(proof.eventHash, "event"),
        id = "inc_" + event.slice(0, 16);
      requireMatch(proof.proofId === id && path === "proofs/inclusion/" + id + ".json");
      await inclusion(proof, root);
      ids.push(id);
      events.push(event);
    }
  }
  requireMatch(sameIds(bindings.includedEventProofIds, ids));
  if (binder.v !== 2) return;
  const selection = anyRecord(binder.disclosure, "disclosure");
  const groups = anyRecord(anyRecord(binder.sections, "sections").controls, "controls");
  const controls = arr(anyRecord)(groups.families, "groups").flatMap((group) =>
    arr(anyRecord)(group.controls, "controls").map((row) => nonEmpty(row.controlId, "id"))
  );
  const requested = arr(nonEmpty)(selection.proofIds, "ids"),
    artifacts = arr(anyRecord)(selection.artifacts, "artifacts");
  const total = requested.length + artifacts.length + controls.length;
  requireMatch(
    total > 0 && total <= 40 && sameIds(selection.controlIds, controls) && sameIds(selection.sourceEventHashes, events)
  );
  requireMatch(
    new Set(requested).size === requested.length &&
      new Set(artifacts.map((a) => sha256(a.idSha256, "id") + sha256(a.sha256, "artifact"))).size === artifacts.length
  );
  const all = [
    ...new Set([
      ...requested,
      ...artifacts.map((a) => {
        const event = sha256(a.eventHash, "event");
        requireMatch(events.includes(event));
        return "inc_" + event.slice(0, 16);
      })
    ])
  ];
  requireMatch(sameIds(ids, all));
  requireMatch(utf8(files.get("meta/calculation-manifest.json")!) === canonicalize(calc) + "\n");
  requireMatch(
    canonicalize(calc) ===
      canonicalize({
        v: 2,
        requestSha256: selection.requestSha256,
        controlIds: selection.controlIds,
        sourceEventHashes: selection.sourceEventHashes
      })
  );
  if (paths.length) paths.push("proofs/merkle.root.json", "proofs/merkle.root.sig");
  requireMatch(
    sameIds(
      [...files.keys()],
      [
        "binder.json",
        "binder.sig",
        "signer.pub",
        "checks/pii-scan.json",
        "checks/pii-scan.sha256",
        "meta/calculation-manifest.json",
        ...paths
      ]
    )
  );
  const hashes = await Promise.all(paths.sort().map(async (path) => [path, await hash(files.get(path)!)]));
  requireMatch((await hash(canonicalize(hashes))) === binder.proofFilesSha256);
}
