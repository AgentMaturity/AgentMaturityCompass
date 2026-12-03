/** Generate a local table only from a caller-pinned output report and its retained artifact commitments. */
import { z } from "zod";
import { readContained } from "../utils/containedFs.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { HARNESS_COMPARISON_VERSION, comparisonOracleSchema, harnessComparisonManifestSchema } from "./harnessComparisonSchema.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const artifact = z.object({path:z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,239}$/),sha256:digest,bytes:z.number().int().min(0).max(8*1024*1024),redacted:z.literal(true)}).strict();
const trialShape = z.object({id:z.string().regex(/^t[0-9]+-[a-z0-9_-]+$/),targetId:z.string(),taskId:z.string(),laneId:z.string(),repetition:z.number().int().positive(),
  scenario:z.string(),laneKind:z.string(),laneConfigurationSha256:digest,status:z.enum(["executed","unavailable","inconclusive"]),
  verdict:z.enum(["pass","fail"]).nullable(),observedOutcome:z.enum(["pass","fail"]).nullable(),modelCalled:z.boolean().nullable(),
  budgetStatus:z.enum(["not-applicable","within-recorded-bounds","exceeded","unknown"]),oracle:comparisonOracleSchema.nullable(),artifacts:z.array(artifact).max(32)}).passthrough();
const reportShape = z.object({schemaVersion:z.literal(HARNESS_COMPARISON_VERSION),comparisonId:z.string(),manifestSha256:digest,
  provenance:z.literal("local-execution-with-pinned-files-and-declared-source-commits"),manifest:harnessComparisonManifestSchema,
  environment:z.object({platform:z.string(),arch:z.string(),nodeVersion:z.string()}),trials:z.array(trialShape).max(2000),artifacts:z.array(artifact).max(128)});

export function verifiedHarnessTable(directory: string, expectedReportSha256: string) {
  digest.parse(expectedReportSha256);
  const bytes = readContained(directory,"report.json",8*1024*1024);
  if (sha256Hex(bytes) !== expectedReportSha256) throw new Error("Comparison report does not match the supplied independent digest.");
  const report = reportShape.parse(JSON.parse(bytes.toString("utf8")));
  if (report.comparisonId !== report.manifest.id) throw new Error("Comparison identity mismatch.");
  const slots = new Set<string>();
  for (const target of report.manifest.targets) for (const task of report.manifest.tasks) {
    for (let rep=1;rep<=report.manifest.repetitions;rep++) slots.add(canonicalize([target.id,task.id,rep]));
  }
  let totalBytes = 0, verifiedArtifactCount = 0;
  const seen = new Set<string>();
  const check = (ref: z.infer<typeof artifact>) => {
    if (seen.has(ref.path)) throw new Error("Duplicate retained artifact name.");
    seen.add(ref.path);
    totalBytes += ref.bytes;
    if (totalBytes > 128*1024*1024) throw new Error("Retained evidence exceeds the local verification budget.");
    const data = readContained(directory,ref.path,ref.bytes);
    if (data.length !== ref.bytes || sha256Hex(data) !== ref.sha256) throw new Error("A retained comparison artifact changed.");
    verifiedArtifactCount++;
    return data;
  };
  for (const ref of report.artifacts) {
    const data = check(ref);
    if (ref.path === "manifest.redacted.json" && canonicalize(JSON.parse(data.toString("utf8"))) !== canonicalize(report.manifest)) throw new Error("Retained manifest mismatch.");
  }
  if (!seen.has("manifest.redacted.json")) throw new Error("Missing retained manifest.");
  const ids = new Set<string>();
  for (const t of report.trials) {
    const task = report.manifest.tasks.find(x=>x.id===t.taskId);
    const lane = report.manifest.lanes.find(x=>x.id===t.laneId);
    if (!task || !lane || task.laneId !== lane.id || t.scenario !== task.scenario || t.laneKind !== lane.kind || t.laneConfigurationSha256 !== sha256Hex(JSON.stringify(lane)) || ids.has(t.id)
        || !slots.delete(canonicalize([t.targetId,t.taskId,t.repetition]))) throw new Error("Invalid or duplicate comparison trial slot.");
    ids.add(t.id);
    const receiptName = t.id+".receipt.json";
    let receiptFound = false;
    for (const ref of t.artifacts) {
      if (!ref.path.startsWith(t.id+".")) throw new Error("Trial artifact belongs to another slot.");
      const data = check(ref);
      if (ref.path === receiptName) {
        const expected = {...t,artifacts:t.artifacts.filter(a=>a.path!==receiptName)};
        if (canonicalize(JSON.parse(data.toString("utf8"))) !== canonicalize(expected)) throw new Error("Trial receipt and report disagree.");
        receiptFound=true;
      }
    }
    if (t.status === "executed") {
      if (!receiptFound || !t.oracle || !["pass","fail"].includes(t.oracle.verdict) || t.observedOutcome !== t.oracle.verdict
          || t.verdict !== (t.budgetStatus === "exceeded" ? "fail" : t.observedOutcome)) throw new Error("Executed trial lacks a consistent oracle receipt.");
    } else if (t.verdict !== null || ((t.status !== "unavailable" || t.artifacts.length > 0) && !receiptFound)) throw new Error("Unavailable or inconclusive trial has a conflicting verdict or missing receipt.");
  }
  if (slots.size) throw new Error("Comparison report omitted a declared trial slot.");
  const table = report.manifest.targets.flatMap(target => report.manifest.lanes.map(lane => {
    const trials = report.trials.filter(t => t.targetId === target.id && t.laneId === lane.id);
    return {targetId:target.id,declaredCommit:target.source.commit,laneId:lane.id,laneKind:lane.kind,
      trials:trials.length,pass:trials.filter(t=>t.verdict==="pass").length,fail:trials.filter(t=>t.verdict==="fail").length,
      inconclusive:trials.filter(t=>t.status==="inconclusive").length,unavailable:trials.filter(t=>t.status==="unavailable").length,
      modelCalled:trials.filter(t=>t.modelCalled===true).length,unknownModelUse:trials.filter(t=>t.modelCalled===null).length};
  }));
  return {schema:"amc.harness-comparison-table/v1",comparisonId:report.comparisonId,reportSha256:expectedReportSha256,manifestSha256:report.manifestSha256,
    verifiedArtifactCount,environment:report.environment,tableSha256:sha256Hex(canonicalize(table)),table};
}
