import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { collectFiles } from "../utils/archiveFiles.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { scanBinderForPii } from "./binderRedaction.js";
import { disclosureManifest, matchesDisclosure, proofFileDigest } from "./auditDisclosure.js";
import type { BenchInclusionProof } from "../bench/benchProofs.js";
import type { RestrictedBinder, binderSignatureSchema } from "./binderSchema.js";

/** Check the entire extracted v2 archive against the signed selection. No
 * unsigned notes, summary, secondary report or sibling tree are permitted. */
export function disclosureMatchesArchive(tree: string, root: string, binder: RestrictedBinder,
  signature: ReturnType<typeof binderSignatureSchema.parse>, proofs: BenchInclusionProof[]): boolean {
  const { disclosure } = binder;
  if (!signature.envelope || relative(tree, root) !== "amc-audit" || !matchesDisclosure(disclosure, proofs)) return false;
  const controls = binder.sections.controls.families.flatMap(row => row.controls.map(control => control.controlId));
  if (new Set(controls).size !== controls.length ||
      canonicalize(controls.sort()) !== canonicalize([...disclosure.controlIds].sort())) return false;
  const total = disclosure.artifacts.length + disclosure.proofIds.length + disclosure.controlIds.length;
  if (total === 0 || total > 40 || new Set(disclosure.proofIds).size !== disclosure.proofIds.length ||
      new Set(disclosure.artifacts.map(row => row.idSha256 + row.sha256)).size !== disclosure.artifacts.length) return false;
  const scan = canonicalize(scanBinderForPii(binder)) + "\n";
  const expected = new Map([
    ["binder.json", canonicalize(binder) + "\n"],
    ["binder.sig", canonicalize(signature) + "\n"],
    ["signer.pub", Buffer.from(signature.envelope.pubkeyB64, "base64").toString("utf8") + "\n"],
    ["checks/pii-scan.json", scan],
    ["checks/pii-scan.sha256", sha256Hex(scan) + "\n"],
    ["meta/calculation-manifest.json", canonicalize(disclosureManifest(disclosure)) + "\n"]
  ]);
  const proofNames = proofs.map(proof => "proofs/inclusion/" + proof.proofId + ".json");
  if (proofNames.length) proofNames.push("proofs/merkle.root.json", "proofs/merkle.root.sig");
  const paths = [...expected.keys(), ...proofNames].map(path => "amc-audit/" + path);
  if (canonicalize(collectFiles(tree).sort()) !== canonicalize(paths.sort())) return false;
  for (const [path, value] of expected) if (!readFileSync(join(root, path)).equals(Buffer.from(value))) return false;
  const members = proofNames.map(path => ({ path, bytes: readFileSync(join(root, path)) }));
  return proofFileDigest(members) === binder.proofFilesSha256;
}
