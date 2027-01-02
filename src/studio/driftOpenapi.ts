import { flag, integer, number, object, protectedEndpoints, stringList, text, type Endpoint, type Paths } from "./protectedOpenapi.js";
import { driftProof } from "./driftProofOpenapi.js";
import { judgeProofInputs, referenceFields } from "./judgeProofOpenapi.js";
import { replayCorpus } from "./workflowOpenapi.js";

const rows = (items: object) => ({ type: "array", items });
const complete = (properties: Record<string, object>) => object(properties, Object.keys(properties));
const unit = { ...number, minimum: 0, maximum: 1 };
const identity = { provider: text, model: text, canaryId: text };
const observed = complete({ ...identity, sampleSize: integer, scoreMean0to1: unit, refusalRate0to1: unit,
  latencyMsP95: number, costUsdMean: number, evidenceRefs: stringList });
const canary = object({ ...observed.properties, version: text, providerRouteId: text, benchmarkFamily: text, capabilityId: text,
  signedEvidenceRefs: { ...stringList, description: "References to signed observations for this exact run." } }, observed.required);
const responses = { "400": { description: "Check the required observations and metadata." } };

function comparison(path: string, key: Parameters<typeof driftProof>[0], label: string, version?: string): Endpoint {
  const evidenceField = key + "EvidenceHash";
  const metadata = rows(driftProof(key, version));
  const source = object({ baseline: metadata, candidate: metadata });
  return {
    method: "POST", path: "/watch/" + path, summary: "Compare two sets of " + label + " observations",
    description: "Match observations by provider, model and canary ID. Include version and signedEvidenceRefs for each row. Supply proof metadata for each side. An accepted request may still lack evidence. Check failClosed and the alert list before relying on a comparison.",
    body: object({ agentId: text, baseline: rows(canary), candidate: rows(canary), [key]: source,
      thresholds: object({}), waivers: rows(object({})), evalPack: object({}), gate: object({}) }, ["baseline", "candidate", key]),
    data: object({ report: object({}), watchAlerts: rows(object({})), failClosed: flag, [evidenceField]: text }),
    responses
  };
}

const window = complete({ windowId: text, startedAt: text, endedAt: text, rows: rows(complete({ traceId: text,
  scenarioId: text, timestamp: text, score0to1: unit, behaviorSignature: text, evidenceRefs: stringList })) });
const refs = referenceFields;

const rubric = object({ rubricId: text, version: text, criteria: stringList, owner: text }, ["rubricId", "version", "criteria"]);
const calibrationSet = complete({ setId: text, version: text, rows: rows(complete({ itemId: text, expectedScore0to1: unit, ...refs })) });
const judgments = rows(complete({ itemId: text, judgeId: text, score0to1: unit, promptHash: text, outputHash: text, ...refs }));
const alertReport = object({ receipt: object({}), watchAlerts: rows(object({})) });

export function driftOperations(): Paths {
  return protectedEndpoints("Drift and evaluation", [
    comparison("provider-drift", "promptLayer", "PromptLayer"),
    comparison("humanloop-provider-drift", "humanloop", "Humanloop"),
    comparison("promptfoo-provider-drift", "promptfoo", "Promptfoo", "promptfooVersion"),
    comparison("patronus-provider-drift", "patronus", "Patronus"),
    comparison("inspect-provider-drift", "inspect", "Inspect"),
    comparison("tensorzero-provider-drift", "tensorZero", "TensorZero", "tensorZeroVersion"),
    comparison("helm-provider-drift", "helm", "HELM", "helmVersion"),
    { method: "POST", path: "/watch/live-drift", summary: "Compare a live observation window with a baseline",
      description: "Include the original evidence references with each sample. Inspect the receipt for missing measurements and coverage.",
      body: object({ agentId: text, baselineWindow: window, liveWindow: window, sourceRefs: stringList,
        thresholds: object({}) }, ["baselineWindow", "liveWindow"]), data: alertReport, responses },
    { method: "POST", path: "/watch/judge-calibration", summary: "Compare judge scores with a reference set",
      body: object({ agentId: text, runId: text, generatedAt: text, mode: { ...text, enum: ["ci", "lifecycle"] },
        rubric, calibrationSet, judgments, ...judgeProofInputs },
      ["rubric", "calibrationSet", "judgments"]), data: alertReport, responses },
    { method: "POST", path: "/watch/replay-corpus", summary: "Inspect replay checks and the alerts they produced",
      body: replayCorpus, data: object({ agentId: text, corpusId: text, manifestHash: text, fixtureHash: text,
        ciReceipt: object({}), watchAlerts: rows(object({})) }), responses }
  ]);
}
