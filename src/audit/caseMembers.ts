import { CaseChanged, type CaseDraft } from "./caseDraft.js";
import { join, relative } from "node:path";
import { readFileSync } from "node:fs";
import { collectFiles } from "../utils/archiveFiles.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { benchProofFileBytes } from "../bench/benchProofs.js";
import { auditMembers } from "./binderArtifactMembers.js";
import { AuditSelectionError } from "./auditSelection.js";
import { binderJsonSchema, type AuditBinderJson, type binderSignatureSchema } from "./binderSchema.js";
import { casePapers } from "./casePapers.js";
import { paperSchema, type CaseActor, type CaseSelection, type Paper } from "./caseSchema.js";
import { scanBinderForPii, BinderPrivateText } from "./binderRedaction.js";

export type Member = { path: string; bytes: Buffer };
export function describeMember(row: Member): { path: string; bytes: number; sha256: string } {
  return { path: row.path, bytes: row.bytes.length, sha256: sha256Hex(row.bytes) };
}
const json = (value: unknown) => Buffer.from(canonicalize(value) + "\n");

function checkCore(value: object) {
  const scan = scanBinderForPii(value);
  if (scan.status !== "PASS") throw new BinderPrivateText(scan);
  return scan;
}

// Summary and PDF are deterministic renderings of scanned fields. Key bytes are
// bound to the selected signer. Never exempt arbitrary prose on those grounds.
function scanProjection(files: Member[]) {
  for (const { path, bytes } of files) {
    if (!path.endsWith(".json") && !path.endsWith(".sig")) continue;
    const parsed = JSON.parse(bytes.toString("utf8")) as object;
    // Fixed sentences in the calculation manifest may exceed the free-text limit.
    const scan = scanBinderForPii(parsed);
    const unsafe = scan.findings.filter(
      (f) =>
        f.severity === "HIGH" &&
        !(path === "meta/calculation-manifest.json" && f.type === "FREE_TEXT" && /reason|notes/.test(f.path))
    );
    if (unsafe.length) throw new BinderPrivateText({ ...scan, findings: unsafe });
  }
}

type Inputs = Omit<Parameters<typeof auditMembers>[0], "binder" | "signature" | "piiScan">;

export function publicCaseScope(input: Pick<Inputs, "collected" | "policy" | "scopeId">): Pick<Inputs, "collected" | "scopeId"> {
  const { collected, scopeId, policy } = input;
  const { scope } = collected.binder;
  if (scope.type !== "AGENT" || !policy.auditPolicy.privacy.exportAgentIdsHashed) return { collected, scopeId };
  return {
    scopeId: scope.idHash,
    collected: { ...collected, calculationManifest: { ...collected.calculationManifest, scope } }
  };
}

export function prepareCaseMembers(
  workspace: string,
  selection: CaseSelection,
  actor: CaseActor,
  input: Inputs
): { binder: AuditBinderJson; papers: Paper[]; files: Member[]; piiScan: ReturnType<typeof scanBinderForPii> } {
  const { proofs } = input;
  const privacy = input.policy.auditPolicy.privacy;
  const preparedBy = privacy.allowFreeTextFields.includes("preparedBy.name") ? actor : { id: actor.id, name: "Name withheld" };
  const { scopeId, collected } = publicCaseScope(input);
  const { generatedTs } = collected.binder;
  const fromTs = selection.fromTs ?? Math.max(0, generatedTs - 30 * 86400000),
    throughTs = selection.throughTs ?? generatedTs;
  checkCore({ reader: selection.reader, preparedBy, scopeId });
  const papers = casePapers(workspace, selection, preparedBy, collected, fromTs, throughTs, privacy);
  const paperFiles = papers.map((p) => ({ path: "papers/" + p.kind + ".json", bytes: json(p) }));
  const proofFiles = benchProofFileBytes(proofs);
  const full = {
    ...collected.binder,
    proofBindings: {
      transparencyRootSha256: proofFiles.transparencyRootSha256,
      merkleRootSha256: proofFiles.merkleRootSha256,
      includedEventProofIds: proofFiles.proofIds,
      calculationManifestSha256: sha256Hex(canonicalize(collected.calculationManifest))
    }
  };
  const index = {
    v: 1 as const,
    reader: selection.reader,
    preparedBy,
    fromTs,
    throughTs,
    ...(papers.some((p) => p.rows.some((r) => r.refs.some((ref) => ref.strength === "made"))) ? { example: true as const } : {}),
    papers: paperFiles.map((row, i) => ({ ...describeMember(row), kind: papers[i]!.kind })),
    members: []
  };
  const piiScan = checkCore(full);
  const members = auditMembers({ ...input, collected, scopeId, binder: { ...full, caseFile: index }, piiScan }).filter(
    (row) => row.path !== "binder.json"
  );
  scanProjection(members);
  const binder = binderJsonSchema.parse({ ...full, caseFile: { ...index, members: members.map(describeMember) } });
  if (canonicalize(checkCore(binder)) !== canonicalize(piiScan)) throw new BinderPrivateText(piiScan);
  const files = [...members, ...paperFiles, { path: "binder.json", bytes: json(binder) }].sort((a, b) =>
    a.path < b.path ? -1 : 1
  );
  if (files.length > 2047 || files.reduce((n, f) => n + f.bytes.length + 1024, 65536) > 32 * 1024 * 1024)
    throw new AuditSelectionError("This case file is too large for the browser. Choose a shorter period.");
  return { binder, papers, files, piiScan };
}

export function caseMatches(
  tree: string,
  root: string,
  binder: AuditBinderJson,
  signature: ReturnType<typeof binderSignatureSchema.parse>
): boolean {
  const index = binder.caseFile;
  if (!index || !signature.envelope || relative(tree, root) !== "amc-audit") return false;
  const expected = [...index.members, ...index.papers];
  const names = ["binder.json", "binder.sig", ...expected.map((m) => m.path)].map((p) => "amc-audit/" + p);
  if (canonicalize(collectFiles(tree).sort()) !== canonicalize(names.sort())) return false;
  const read = (path: string) => readFileSync(join(root, path));
  if (
    !read("binder.json").equals(json(binder)) ||
    !read("binder.sig").equals(json(signature)) ||
    read("signer.pub").toString() !== Buffer.from(signature.envelope.pubkeyB64, "base64").toString() + "\n"
  )
    return false;
  for (const item of expected) {
    const bytes = read(item.path);
    if (bytes.length !== item.bytes || sha256Hex(bytes) !== item.sha256) return false;
    if ("kind" in item) {
      const paper = paperSchema.parse(JSON.parse(bytes.toString()));
      if (paper.binderId !== binder.binderId || paper.kind !== item.kind || !bytes.equals(json(paper))) return false;
    }
  }
  return true;
}

export function matchReviewed(workspace: string, draft: CaseDraft, inputs: Inputs): { binder: AuditBinderJson; files: Member[] } {
  const actor = draft.binder.caseFile?.preparedBy;
  if (!actor) throw new CaseChanged();
  const current = prepareCaseMembers(workspace, draft.selection, actor, inputs);
  if (
    canonicalize(current.binder) !== canonicalize(draft.binder) ||
    current.files.length !== draft.files.length ||
    current.files.some(
      (file, i) => file.path !== draft.files[i]?.path || file.bytes.toString("base64") !== draft.files[i]?.contentBase64
    )
  )
    throw new CaseChanged();
  return {
    binder: draft.binder,
    files: draft.files.map((f) => ({ path: f.path, bytes: Buffer.from(f.contentBase64, "base64") }))
  };
}
