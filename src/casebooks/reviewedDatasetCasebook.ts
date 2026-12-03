import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Command } from "commander";
import YAML from "yaml";
import { z } from "zod";
import { captureRawConfigPairForAsync, withConfigSignaturePairLock } from "../config/configSignaturePair.js";
import { readDatasetRevision, type DatasetCase } from "../eval/datasetRevisions.js";
import { getAgentPaths, resolveAgentId } from "../fleet/paths.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { physicalPathWithMissingSuffix } from "../utils/pathSafety.js";
import { casebookCaseSchema, casebookSchema } from "./casebookSchema.js";
import { verifyCasebook } from "./casebookStore.js";
import { verifyPublishedTraceExample } from "./traceCaseReview.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const source = z.object({ reviewDigest: digest, source: z.object({ agentId: z.string(), policySha256: digest }) });
const hash = (input: unknown) => sha256Hex(canonicalize(input));

function reviewedCase(example: DatasetCase, agent: string) {
  const evidence = source.parse(example.evidence);
  if (evidence.source.agentId !== agent || typeof example.expected !== "string" || example.assertion !== "exact") {
    throw new Error("The reviewed example needs an exact answer and the selected agent's source.");
  }
  return casebookCaseSchema.parse({
    v: 1, caseId: example.id, title: "Reviewed answer " + example.id, description: "Answer the reviewed input.",
    riskTier: "low", requestedMode: "EXECUTE", allowedActionClasses: ["READ_ONLY"], inputs: { prompt: example.prompt },
    validators: { requiredToolActions: [], forbiddenAudits: [], minCorrelationRatio: 0, requireReceipts: false,
      reviewedAnswer: { method: "exact-utf8-sha256/v1", expectedSha256: sha256Hex(Buffer.from(example.expected, "utf8")),
        exampleSha256: hash(example), reviewSha256: evidence.reviewDigest, sourcePolicySha256: evidence.source.policySha256 } },
    scoring: { successPoints: 100, valuePoints: 100 }
  });
}

export async function freezeReviewedDataset(input: { workspace: string; sessionTokenFile: string; name: string; revision: string; agent: string; caseIds?: string[] }) {
  const workspace = realpathSync(input.workspace);
  const agent = resolveAgentId(workspace, input.agent);
  const revision = readDatasetRevision(workspace, input.name, digest.parse(input.revision));
  const byId = new Map(revision.dataset.cases.map(example => [example.id, example]));
  const ids = [...(input.caseIds ?? byId.keys())].sort();
  if (!ids.length || ids.length > 128 || new Set(ids).size !== ids.length) throw new Error("Select 1 to 128 distinct reviewed examples.");
  const examples = ids.map(id => {
    const example = byId.get(id);
    if (!example || !/^trace-[a-f0-9]{64}$/.test(id)) throw new Error("Select a locally reviewed trace example present in the pinned revision.");
    return example;
  });
  const recheck = () => {
    const current = readDatasetRevision(workspace, input.name, input.revision);
    if (current.contentDigest !== revision.contentDigest || current.examplesDigest !== revision.examplesDigest) throw new Error("Pinned dataset changed.");
    for (const example of examples) verifyPublishedTraceExample(workspace, input.sessionTokenFile, input.name, example);
  };
  recheck();
  const cases = examples.map(example => reviewedCase(example, agent));
  const reviewedDataset = { schema: "amc.reviewed-casebook/v1" as const, name: input.name, datasetId: revision.dataset.id,
    revision: revision.revision, contentSha256: revision.contentDigest, examplesSha256: revision.examplesDigest,
    selectionSha256: hash(cases.map(kase => [kase.caseId, kase.validators.reviewedAnswer!.exampleSha256])) };
  const casebookId = "reviewed-" + hash([agent, reviewedDataset]);
  // Basing the timestamp on the dataset version makes repeat freezes byte-for-byte identical.
  const createdTs = Date.parse(revision.dataset.updatedAt);
  if (!Number.isSafeInteger(createdTs) || createdTs < 0) throw new Error("The pinned dataset has no usable revision timestamp.");
  const book = casebookSchema.parse({ casebook: { version: 1, agentId: agent, casebookId, title: "Reviewed dataset cases",
    description: "Exact-answer cases frozen from a locally reviewed dataset revision.", createdTs, caseIds: ids, reviewedDataset } });
  const members = [["casebook.yaml", YAML.stringify(book)], ...cases.map(kase => [join("cases", kase.caseId + ".json"), JSON.stringify(kase, null, 2)])] as [string, string][];
  const root = join(getAgentPaths(workspace, agent).rootDir, "casebooks");
  const target = join(root, casebookId);
  const assertPath = () => {
    if (join(getAgentPaths(workspace, agent).rootDir, "casebooks") !== root || physicalPathWithMissingSuffix(target) !== target) {
      throw new Error("Frozen casebook destination changed.");
    }
  };
  assertPath();
  const existing = () => {
    if (!existsSync(target)) return false;
    if (!lstatSync(target).isDirectory() || members.some(([name, value]) => {
      const file = join(target, name);
      return physicalPathWithMissingSuffix(file) !== file || physicalPathWithMissingSuffix(file + ".sig") !== file + ".sig" ||
        !readFileSync(file).equals(Buffer.from(value));
    }) || !verifyCasebook(workspace, casebookId, agent).valid) throw new Error("Existing frozen casebook differs from its expected signed content.");
    return true;
  };
  if (existing()) return { casebookId, revision: input.revision, cases: ids.length, status: "already-frozen" };
  mkdirSync(root, { recursive: true });
  const stage = mkdtempSync(join(dirname(root), ".casebook-freeze-"));
  const stageIdentity = lstatSync(stage);
  const checkStage = () => {
    assertPath();
    const current = lstatSync(stage);
    if (physicalPathWithMissingSuffix(stage) !== stage || current.ino !== stageIdentity.ino || current.dev !== stageIdentity.dev) throw new Error("Casebook staging folder changed.");
  };
  try {
    mkdirSync(join(stage, "cases"), { mode: 0o700 });
    const checks: Array<() => void> = [];
    for (const [name, value] of members) {
      const file = join(stage, name);
      const prepared = await captureRawConfigPairForAsync(workspace, file, Buffer.from(value), { beforePublish: checkStage }).prepare();
      prepared.publish();
      checks.push(prepared.assertCurrent);
    }
    return withConfigSignaturePairLock(workspace, () => {
      checkStage();
      recheck();
      for (const check of checks) check();
      if (existing()) return { casebookId, revision: input.revision, cases: ids.length, status: "already-frozen" };
      renameSync(stage, target);
      return { casebookId, revision: input.revision, cases: ids.length, status: "frozen" };
    });
  } finally {
    if (lstatSync(stage, { throwIfNoEntry: false })?.ino === stageIdentity.ino && physicalPathWithMissingSuffix(stage) === stage) rmSync(stage, { recursive: true });
  }
}

export function registerReviewedDatasetCasebookCommand(casebook: Command): void {
  casebook.command("freeze-reviewed").requiredOption("--dataset <name>", "local reviewed dataset")
    .requiredOption("--revision <sha256>", "pinned revision").requiredOption("--agent <id>", "source agent")
    .requiredOption("--session-token-file <path>", "tracked operator session").option("--case <ids...>", "reviewed examples to include; default is every example")
    .description("Freeze locally verified human references from a pinned dataset revision into a signed casebook")
    .action(async (opts: { dataset: string; revision: string; agent: string; sessionTokenFile: string; case?: string[] }) => {
      console.log(JSON.stringify(await freezeReviewedDataset({ workspace: process.cwd(), name: opts.dataset, revision: opts.revision,
        agent: opts.agent, sessionTokenFile: opts.sessionTokenFile, caseIds: opts.case }), null, 2));
    });
}
