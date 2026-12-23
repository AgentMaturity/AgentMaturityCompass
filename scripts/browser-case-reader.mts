import { z } from "zod";
import { documentSchemas, binderPiiScanSchema } from "../src/audit/binderDocument.js";
import { scanBinderForPii } from "../src/audit/binderScan.js";
import { caseCode, normalizeCaseCode } from "../src/audit/caseCode.js";
import { caseIndex, paperSchema, type Paper } from "../src/audit/caseSchema.js";
import { canonicalize } from "../packages/verifier/src/canonical.js";
import { isGzip } from "../packages/verifier/src/tarMembers.js";
import { parseJson } from "../packages/verifier/src/strictJson.js";
import { caseLimit, expandCase, readCaseTar, reviewedLayout, UnsupportedCase } from "../packages/verifier/src/caseTar.js";
import { checkProofs, hash, readObject, requireMatch, sameIds, signedDigest, utf8 } from "../packages/verifier/src/caseProofs.js";
import { anyRecord } from "../packages/verifier/src/schema.js";

// The Node modules that export these three small validators also load the filesystem or signing keys.
const share = z.number().min(0).max(1);
const { binderJsonSchema, restrictedBinderSchema } = documentSchemas(
  z.object({ observedShare: share, attestedShare: share, selfReportedShare: share }).nullable(),
  z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
  z.enum(["REQUIREMENTS_MET", "REQUIREMENTS_NOT_MET"])
);

const fallback = "AMC cannot check this file here. Use the terminal checker.";
const broken = "The seal or file is damaged.";
const wrong = "The code does not fit this file. Check with the sender.";
const success = "Nothing in this file was changed since the copy identified by your code.";
interface CaseResult {
  message: string;
  checked?: { binder: Record<string, unknown>; papers: Paper[]; fingerprint: string; signedTs: number };
}

export async function readCaseFile(file: Blob, code: string): Promise<CaseResult> {
  if (file.size > caseLimit || !globalThis.crypto?.subtle) return { message: fallback };
  const expected = normalizeCaseCode(code);
  if (!expected) {
    const complete = /^AMC2-?(?:[^\s-]{4}-?){12}[^\s-]{4}$/iu.test(code.trim());
    return { message: complete ? "One sign in this code is not right. Compare it with the paper again."
      : "Paste all thirteen groups of the AMC2 code." };
  }
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!isGzip(bytes)) return { message: "Choose a saved AMC case file." };
    const { members, headers } = readCaseTar(await expandCase(bytes));
    const header = [...members.keys()].find((k) => /^(?:[^/]+\/)?binder\.json$/.test(k))!;
    const prefix = header.slice(0, -11);
    const files = new Map([...members].map(([k, v]) => [k.slice(prefix.length), v]));
    const document = readObject(files, "binder.json"),
      sig = readObject(files, "binder.sig");
    if (document.v !== 1 && document.v !== 2) return { message: fallback };
    const binder = document.v === 2 ? restrictedBinderSchema.parse(document) : binderJsonSchema.parse(document);
    requireMatch(canonicalize(document) === canonicalize(binder));
    if (sig.envelope !== undefined) requireMatch(sig.signedTs === anyRecord(sig.envelope, "envelope").signedTs);
    requireMatch(Number.isSafeInteger(sig.signedTs) && sig.signer === "auditor");
    const pem = utf8(files.get("signer.pub")!).replace(/\n$/, "");
    const fingerprint = await signedDigest(await hash(canonicalize(binder)), sig, pem);
    const papers: Paper[] = [];
    if (binder.v === 2 || binder.caseFile !== undefined) {
      const envelope = anyRecord(sig.envelope, "envelope");
      requireMatch(
        prefix === "amc-audit/" &&
          utf8(files.get("signer.pub")!) ===
            utf8(Uint8Array.from(atob(String(envelope.pubkeyB64)), (c) => c.charCodeAt(0))) + "\n" &&
          utf8(files.get("binder.json")!) === canonicalize(binder) + "\n" &&
          utf8(files.get("binder.sig")!) === canonicalize(sig) + "\n"
      );
    }
    if (binder.v === 1 && binder.caseFile !== undefined) {
      requireMatch(reviewedLayout(members, headers));
      const index = caseIndex.parse(binder.caseFile);
      requireMatch(index.throughTs <= Number(binder.generatedTs));
      for (const item of [...index.papers, ...index.members]) {
        const content = files.get(item.path);
        if (!content || content.length !== item.bytes || (await hash(content)) !== item.sha256)
          return { message: "kind" in item ? "The " + item.kind + " paper is missing or changed." : broken };
        if ("kind" in item) {
          const paper = paperSchema.parse(parseJson(content, 64));
          requireMatch(
            paper.kind === item.kind && paper.binderId === binder.binderId && utf8(content) === canonicalize(paper) + "\n"
          );
          papers.push(paper);
        }
      }
      requireMatch(
        sameIds(
          [...files.keys()],
          ["binder.json", "binder.sig", ...index.papers.map((p) => p.path), ...index.members.map((m) => m.path)]
        )
      );
    }
    const scan = binderPiiScanSchema.parse(readObject(files, "checks/pii-scan.json"));
    requireMatch(scan.status === "PASS" && scan.v === 1 && Array.isArray(scan.findings));
    const sum = await hash(files.get("checks/pii-scan.json")!);
    requireMatch(utf8(files.get("checks/pii-scan.sha256")!).trim() === sum);
    if (binder.v === 2 || binder.caseFile)
      requireMatch(
        utf8(files.get("checks/pii-scan.json")!) === canonicalize(scanBinderForPii(binder)) + "\n" &&
          utf8(files.get("checks/pii-scan.sha256")!) === sum + "\n"
      );
    await checkProofs(files, binder, pem);
    const actual = caseCode(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
    if (actual !== expected) return { message: wrong };
    return { message: success, checked: { binder, papers, fingerprint, signedTs: Number(sig.signedTs) } };
  } catch (error) {
    return {
      message:
        error instanceof UnsupportedCase || (error instanceof Error && error.name === "NotSupportedError") ? fallback : broken
    };
  }
}

const visible = (s: string) => s.replace(/[\p{Cc}\p{Cf}]/gu, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
const when = (ts: number) => new Date(ts).toLocaleString() + " (" + new Date(ts).toUTCString() + ")";

export function caseFacts(result: NonNullable<CaseResult["checked"]>): [string, string][] {
  const { binder, papers, signedTs, fingerprint } = result;
  const scope = anyRecord(binder.scope, "scope");
  const index = binder.caseFile ? caseIndex.parse(binder.caseFile) : null;
  const lines: [string, string][] = [
    ["File", String(binder.binderId)],
    ["Scope", scope.type + " · " + scope.idHash],
    ["Prepared", when(Number(binder.generatedTs))],
    ["Seal time reported by the signer", when(signedTs)],
    ["Signing key", fingerprint]
  ];
  if (index) {
    if (index.example || papers.some(p => p.rows.some(row => row.refs.some(ref => ref.strength === "made")))) lines.unshift(["Made-up data", "At least one record uses an example."]);
    lines.push(
      ["For", index.reader.name + " · " + index.reader.kind],
      ["Prepared by", index.preparedBy.name + " · " + index.preparedBy.id],
      ["Period", when(index.fromTs) + " through " + when(index.throughTs)],
      ["Coverage", "Later records are outside this file. Settings and rules describe preparation time."]
    );
    for (const paper of papers) {
      lines.push([
        paper.kind.toUpperCase(),
        paper.omittedBy
          ? "Left out by " + paper.omittedBy.name + " · " + paper.omittedBy.id
          : paper.state === "unavailable"
          ? "No verified rows available."
          : paper.rows.length === 1 ? "1 entry" : paper.rows.length + " entries"
      ]);
      for (const row of paper.rows) {
        const facts = Object.entries(row.facts).map(([name, value]) => {
          if (typeof value === "object") return name + " " + value.name + " · " + value.id;
          if (name === "simulated") return value ? "Simulated" : "No simulation recorded";
          const label = name.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
          return label + " " + String(value);
        });
        lines.push([when(row.at), facts.join(" · ")]);
        for (const ref of row.refs) lines.push(["Record · " + ref.strength, ref.id + " · " + ref.sha256]);
      }
    }
  } else {
    lines.push(
      ["Reader", "Not recorded"],
      ["Papers", binder.terminal ? "This terminal report has no papers." :
        "This earlier file has no papers. The code covers extra files that the seal may leave out."]
    );
    if (binder.terminal) lines.push(["Source", "Made in the terminal of this computer."]);
  }
  lines.push([
    "What this means",
    "AMC checked the seal and the file. Ask the sender about missing records. This check cannot tell whether the key is trusted or still valid, or whether the work is right."
  ]);
  return lines.map(([name, value]) => [visible(name), visible(value)]);
}
