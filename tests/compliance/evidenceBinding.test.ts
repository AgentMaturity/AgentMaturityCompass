import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { getAgentPaths } from "../../src/fleet/paths.js";
import { canonicalize } from "../../src/utils/json.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { AMC_RUNTIME_SOURCES, evidenceProducer, PRODUCER_BY_SOURCE } from "../../src/claims/evidenceProvenance.js";
import { isBoundToControl, subjectRole, verifiedAssuranceByPack } from "../../src/compliance/evidenceBinding.js";
import type { ComplianceEvidenceRequirement, ComplianceMapping } from "../../src/compliance/mappingSchema.js";
import type { EvidenceEvent } from "../../src/types.js";
import { writeProvenancedAssuranceReport } from "../helpers/provenancedAssurance.js";
import { complianceContext, evaluateMappingRequirement, type ComplianceEvidenceSource } from "../../src/catalog/evidence/mappingAdapter.js";
import { loadCatalog } from "../../src/catalog/loader.js";
import { complianceMappingSchema } from "../../src/compliance/mappingSchema.js";

function event(fields: { meta?: Record<string, unknown> | string; session?: string; type?: string; auditType?: string }): EvidenceEvent {
  return {
    id: "e1",
    ts: Date.now(),
    session_id: fields.session ?? "session-1",
    runtime: "unknown",
    event_type: fields.type ?? "audit",
    payload_path: null,
    payload_inline: fields.auditType ? JSON.stringify({ auditType: fields.auditType }) : null,
    payload_sha256: "0".repeat(64),
    meta_json: typeof fields.meta === "string" ? fields.meta : JSON.stringify(fields.meta ?? {}),
    prev_event_hash: "",
    event_hash: "1".repeat(64),
    writer_sig: ""
  } as EvidenceEvent;
}

describe("evidenceProducer", () => {
  const rows: Array<[Record<string, unknown>, string]> = [
    [{ provenance: "dogfood" }, "synthetic"],
    [{ claimKind: "synthetic_example", source: "bridge" }, "synthetic"],
    [{ source: "dogfood-maturity" }, "synthetic"],
    [{ source: "assurance.executed" }, "synthetic"],
    ...["eval_import", "import", "watch", "attested_ingest", "chatgpt", "claude_console", "gemini_ui", "generic_json", "generic_text", "livekit"]
      .map((source): [Record<string, unknown>, string] => [{ source }, "import"]),
    ...["manual", "operator", "feedback.ingest", "user", "inferred", "carried", "numeric_self_answer", "default"]
      .map((source): [Record<string, unknown>, string] => [{ source }, "manual"]),
    [{ source: "webhook" }, "external-report"],
    [{ source: "stdin_pipe" }, "amc-runtime"],
    // Fail closed: a source nobody classified is unknown, never AMC runtime (and never an inherited object key).
    [{ source: "constructor" }, "unknown-source"],
    [{ source: "some_new_importer" }, "unknown-source"],
    // Words that label something other than a ledger row never count as AMC runtime.
    ...["agent", "provider", "backoff", "user-env", "both", "watch_cost_records", "verified-queue", "scorer-declared", "missing", "check", "block"]
      .map((source): [Record<string, unknown>, string] => [{ source }, "unknown-source"]),
    [{ source: 7 }, "unknown-source"],
    [{}, "amc-runtime"]
  ];
  test.each(rows)("%j -> %s", (meta, producer) => {
    expect(evidenceProducer(event({ meta }))).toBe(producer);
  });

  test("unparseable meta is runtime with no claims (it binds to nothing)", () => {
    expect(evidenceProducer(event({ meta: "{not json" }))).toBe("amc-runtime");
  });
});

/**
 * Every `source: "…"` literal in src must be classified: either a non-runtime producer in
 * PRODUCER_BY_SOURCE, or reviewed here as AMC-runtime (or not an evidence source at all).
 * A new importer that writes `source: "x_import"` fails this test until someone classifies it.
 */
const REVIEWED_RUNTIME_OR_NON_EVIDENCE = new Set([
  // AMC's own runtime labels live in src (AMC_RUNTIME_SOURCES): the reader uses the same list, so a label missing
  // there reads as an unknown source, which is SELF_REPORTED.
  "", ...AMC_RUNTIME_SOURCES,
  // Never an evidence event's meta.source (reviewed 2026-10-11): claim-route labels that pick an HTTP result envelope
  // (P0-23, P1-11); catalog applicability exclusion kinds (P1-10); legal-hold registry row kinds, which write no ledger
  // rows (P2-01). The self-report-shaped literals (user, inferred, numeric_self_answer, default) are mapped to manual
  // in PRODUCER_BY_SOURCE instead, so they can never count as AMC runtime evidence.
  "compliance_report", "diagnostic_report", "path_presence", "predicate", "reviewer_exception", "record", "legacy",
  "legacy-unverified",
  // A trust-context distrust entry's source (P1-08, src/trust/trustContext.ts): the workspace's own key revocation list,
  // never an evidence event's meta.source.
  "workspace-key-revocations",
  // A4 Activate record labels (P1-62, reviewed 2026-10-12 at the 442cd919 merge): a monitor record field no source could
  // fill (src/a4/a4Monitor.ts) and a value claim's recommended lane (src/a4/a4Value.ts). Neither is a ledger meta.source.
  "source_unavailable", "value_contract",
  // Conditional labels found by the wider scan (vault lane, 2026-11-16), none a ledger meta.source: Aspire's answer
  // source (src/a4/aspireUnderstand.ts), a session export's payload origin (src/observability/sessionExport.ts), a hook
  // action identity's id origin (src/bridge/hookActionIdentity.ts), an external-evidence export's producer name
  // (src/importers/externalEvidenceExport.ts) and a guardrail binding's origin (src/enforce/guardrailRuntimeBindings.ts).
  "answers.stations", "blob", "derived-request-id", "provider-call-id", "neutral-artifact", "tool-pipeline",
  // Labels that name something other than a ledger row (vault lane review, 2026-11-16), so the reader does not count them
  // as AMC runtime: a memory item's author (src/score/memoryIntegrity.ts), where a retry delay came from
  // (src/agent/requestRetry.ts delaySource), a credential's origin (src/credentials/credentialsSnapshot.ts) and a secret
  // pattern's engine (src/shield/redaction/secretPatterns.ts). "none" stays runtime: the delegated child's hook-control
  // row writes it as meta.source (src/agent/subagentRunner.ts).
  "agent", "provider", "backoff", "user-env", "both",
  // A secret pattern's contributing engine (P2-02 hardening, src/shield/redaction/secretPatterns.ts SecretPatternSource),
  // reviewed 2026-10-18 at the codex-full merge. It labels where a redaction pattern came from, never a ledger meta.source.
  "dataflow",
  // P1-10F: compileCatalogPlan reports where visible tools came from (defaults or the signed tools.yaml); not evidence.
  "signed-tools-yaml",
  // P2-08 (src/passport/passportCli.ts): whether a compared passport was read from the cache or created for the
  // comparison. A CLI read record's label, never a ledger meta.source.
  "cache", "created",
  // P2-34 (src/a4/a4RuntimeLifecycle.ts): which runtime record a TUNE came from (a P2-23 reassessment or a P2-26
  // envelope log entry) and how the package's version manifest was resolved. A4 record labels, never a ledger meta.source.
  "envelope", "lifecycle_bound", "not_governed", "reassessment",
  // Origin of a catalog questionnaire item (P1-53, src/catalog/types.ts QuestionnaireItem.source), never a ledger meta.source.
  "domain_rubric",
  // The Industry Packs entitlement's source (src/domains/industryPackEntitlement.ts IndustryPackEntitlement.source):
  // packs are free on every surface; an access label, never a ledger meta.source.
  "free",
  // SH-OBS-03: src/observability/sessionExport.ts labels where exported payload bytes were read from.
  // These labels live in the export's content map and are never written to ledger meta.source.
  "inline", "spill",
  // HP-22: src/managed/managedReport.ts labels where an effective setting came from (organisation floor or workspace)
  // in `amc managed show`; a report label, never a ledger meta.source. ("default" is already listed above.)
  "managed", "workspace",
  // HP-26: src/eval/crossVendorReview.ts ReviewRoute.source says whether a model route was read from a session's recorded
  // request headers or declared by the operator (--author-provider, an ACP delegate's hosts entry, the judge's own route).
  // It sits inside meta.authorRoutes / meta.reviewerRoute of CROSS_VENDOR_REVIEW rows, never as a ledger meta.source.
  "declared", "session-record",
  // src/keys/operationalUsageFloor.ts lastFloor.source says whether a delegated write took its use floor from the carried
  // summary or from a whole read; an in-memory diagnostic for tests and timing, never written to a ledger meta.source.
  "whole",
  // Cost research names the records it queried. External evaluations name who selected the population.
  // Both fields belong to the returned report. A ledger event carrying one of these labels has an unknown producer.
  "watch_cost_records", "verified-queue", "scorer-declared",
  // Onboarding points to an existing signed turn seal. This is a navigation label on a returned reference.
  "native_session",
  // src/assurance/stationBoard.ts marks a fictional card without a reference code. A card's source is never meta.source.
  "missing",
  // replyFileTarget in src/attest/runManifestSchema.ts labels where a verified reply digest came from.
  // Neither label identifies a ledger producer. Both must remain unknown as a ledger meta.source.
  "check", "block",
  // src/studio/programTurn.ts says that Codex itself holds the sign-in of a chat. src/evidence/recordList.ts labels a
  // signed row whose details AMC cannot read. Neither is written as a ledger meta.source.
  "program", "unreadable",
]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(ts|js|mjs|cjs)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

describe("source-literal enumeration", () => {
  test("every source literal in src is classified", () => {
    const literals = new Set<string>();
    for (const file of sourceFiles("src")) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/source: "([a-z_.-]*)"/g)) literals.add(match[1] ?? "");
      // A conditional label too: `source: cond ? "none" : "parent-loop"` hid a runtime label (vault lane, 2026-11-16).
      for (const match of text.matchAll(/source: [^,\n}"]*\?[^,\n}]*/g)) {
        for (const literal of (match[0] ?? "").matchAll(/"([a-z_.-]*)"/g)) literals.add(literal[1] ?? "");
      }
    }
    expect(literals.size).toBeGreaterThan(50);
    const unclassified = [...literals].filter((source) =>
      !Object.hasOwn(PRODUCER_BY_SOURCE, source) && !REVIEWED_RUNTIME_OR_NON_EVIDENCE.has(source)).sort();
    expect(unclassified).toEqual([]);
  });
});

const mapping = { id: "nist_map" } as ComplianceMapping;
const eventReq = { type: "requires_evidence_event", eventTypes: ["audit"], minObservedRatio: 0 } as ComplianceEvidenceRequirement;
const auditReq = { ...eventReq, auditTypes: ["NIST_MAP_SIGNAL"] } as ComplianceEvidenceRequirement;

describe("isBoundToControl", () => {
  test("binds through meta.controlIds naming the mapping", () => {
    expect(isBoundToControl(event({ meta: { controlIds: ["nist_map"] } }), mapping, eventReq)).toBe(true);
    expect(isBoundToControl(event({ meta: { controlIds: ["soc2_availability"] } }), mapping, eventReq)).toBe(false);
    expect(isBoundToControl(event({ meta: { controlIds: "nist_map" } }), mapping, eventReq)).toBe(false);
    expect(isBoundToControl(event({ meta: "{not json" }), mapping, eventReq)).toBe(false);
  });

  test("binds an audit event through the requirement's auditTypes only", () => {
    expect(isBoundToControl(event({ auditType: "NIST_MAP_SIGNAL" }), mapping, auditReq)).toBe(true);
    expect(isBoundToControl(event({ auditType: "NIST_MAP_SIGNAL" }), mapping, eventReq)).toBe(false);
    expect(isBoundToControl(event({ auditType: "OTHER_SIGNAL" }), mapping, auditReq)).toBe(false);
    expect(isBoundToControl(event({ type: "metric", meta: { auditType: "NIST_MAP_SIGNAL" } }), mapping, auditReq)).toBe(false);
    expect(isBoundToControl(event({ meta: { auditType: "NIST_MAP_SIGNAL" } }), mapping, auditReq)).toBe(true);
  });

  test("a typed audit cannot override an explicit binding to another control", () => {
    expect(isBoundToControl(event({ meta: { controlIds: ["soc2_availability"] }, auditType: "NIST_MAP_SIGNAL" }), mapping, auditReq)).toBe(false);
  });
});

describe("no-audit observation contract", () => {
  const requirement = { type: "requires_no_audit", auditTypesDenylist: ["DENIED"], workspaceViolationAuditTypes: [] } as const;
  const control = complianceMappingSchema.parse({
    id: "no_denied", framework: "SOC2", category: "fixture", description: "fixture", related: {}, evidenceRequirements: [requirement]
  });
  const req = control.evidenceRequirements[0]!;
  const PRODUCER = "amc.complianceObservation";
  const producers = loadCatalog().producers;
  const start = "2026-10-01T00:00:00.000Z";
  const end = "2026-10-02T00:00:00.000Z";
  const base = complianceContext({ workspaceId: "ws", agentId: "agent-a", windowStartTs: Date.parse(start), windowEndTs: Date.parse(end),
    producers: producers.map((entry) => entry.id === PRODUCER ? { ...entry, status: "available", plannedBy: null } : entry) });
  const ctx = { ...base, subject: { ...base.subject, tenantId: "tenant-a" } };
  type Window = NonNullable<ComplianceEvidenceSource["observationWindows"]>[number];
  // Models a verifier output at the adapter seam; the shipped registry still marks its producer planned.
  const window: Window = {
    scope: "agent", start, end, complete: true, observedCount: 2, auditTypes: ["DENIED"],
    item: {
      ref: { kind: "receipt", id: "observation-a", sha256: "a".repeat(64) },
      provenance: { verified: true, producerId: PRODUCER, trustTier: "OBSERVED" },
      recordedAt: end, binding: { controlId: control.id, workspaceId: "ws", tenantId: "tenant-a", agentId: "agent-a" }, attributes: {}
    }
  };
  const source: ComplianceEvidenceSource = {
    workspaceId: "ws", agentId: "agent-a", rows: [], chainError: null, monitorKeys: [],
    reader: () => { throw new Error("fixture has no attested ledger evidence"); },
    assurance: { packs: new Map(), runs: new Map(), unverifiable: [] }
  };
  const evaluate = (windows: Window[], context = ctx) =>
    evaluateMappingRequirement(control, req, 0, { ...source, observationWindows: windows }, context).result;
  const bind = (binding: Partial<Window["item"]["binding"]>): Window =>
    ({ ...window, item: { ...window.item, binding: { ...window.item.binding, ...binding } } });

  test("only complete, observed, control-bound coverage is sufficient at the verifier seam", () => {
    expect(evaluate([]).dimensions).toMatchObject({ evidence: "incomplete", result: "not_evaluated" });
    expect(evaluate([window]).dimensions).toMatchObject({ evidence: "sufficient", result: "not_evaluated" });
    expect(evaluate([window], { ...ctx, producers }).rejected).toMatchObject([{ reason: "producer_not_admitted" }]);
  });

  test.each([
    ["wrong control", bind({ controlId: "other" }), "binding_mismatch"],
    ["wrong agent", bind({ agentId: "agent-b" }), "binding_mismatch"],
    ["wrong workspace", bind({ workspaceId: "other" }), "binding_mismatch"],
    ["wrong tenant", bind({ tenantId: "tenant-b" }), "cross_tenant"],
    ["unbound system", bind({ agentId: undefined, sessionId: "system" }), "binding_mismatch"],
    ["forged producer", { ...window, item: { ...window.item, provenance: { verified: false, detail: "signature refused" } } }, "producer_unverified"],
    ["imported producer", { ...window, item: { ...window.item, provenance: { verified: true, producerId: "amc.ledger", trustTier: "OBSERVED" } } }, "producer_unverified"]
  ] satisfies [string, Window, string][])("rejects %s", (_name, input, reason) => {
    const result = evaluate([input]);
    expect(result.rejected).toMatchObject([{ reason }]);
    expect(result.admitted).toEqual([]);
    expect(result.dimensions.result).toBe("not_evaluated");
  });

  test.each([
    ["wrong scope", { ...window, scope: "workspace" }],
    ["incomplete observation", { ...window, complete: false }],
    ["empty observation", { ...window, observedCount: 0 }],
    ["partial interval", { ...window, start: "2026-10-01T01:00:00.000Z" }],
    ["missing monitored type", { ...window, auditTypes: [] }],
    ["stale record", { ...window, item: { ...window.item, recordedAt: "2026-08-01T00:00:00.000Z" } }]
  ] satisfies [string, Window][])("does not count %s", (_name, input) => {
    expect(evaluate([input]).dimensions).toMatchObject({ evidence: "incomplete", result: "not_evaluated" });
  });

  test("rejects replay of an observation previously used in a different window", () => {
    const result = evaluate([window], { ...ctx, priorUses: [{ id: "receipt:observation-a", key: "other window" }] });
    expect(result.rejected).toMatchObject([{ reason: "replayed" }]);
    expect(result.dimensions).toMatchObject({ evidence: "incomplete", result: "not_evaluated" });
  });
});

describe("subjectRole", () => {
  test.each([
    [{ agentId: "a" }, "session-1", "agent", "positive"],
    [{ agentId: "b" }, "session-1", "agent", "none"],
    [{}, "session-1", "agent", "none"],
    [{}, "session-1", "workspace", "none"],
    [{}, "system", "agent", "violation-only"],
    [{ agentId: "a" }, "system", "agent", "violation-only"],
    [{}, "system", "workspace", "positive"]
  ] as const)("meta %j in %s with scope %s -> %s", (meta, session, scope, role) => {
    expect(subjectRole(event({ meta, session }), "a", scope)).toBe(role);
  });

  test("a missing agent id is never credited to default", () => {
    expect(subjectRole(event({ meta: {} }), "default", "agent")).toBe("none");
  });
});

describe("verifiedAssuranceByPack", () => {
  const roots: string[] = [];
  afterEach(() => {
    while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
  });

  function workspace(): string {
    const dir = mkdtempSync(join(tmpdir(), "amc-evidence-binding-"));
    roots.push(dir);
    process.env.AMC_VAULT_PASSPHRASE = "evidence-binding-passphrase";
    initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
    return dir;
  }

  function write(ws: string, name: string, fields: Record<string, unknown>, seal: boolean): void {
    const now = Date.now();
    // A sealed report counts only when its graded rows live in its sealed runner session (SH-TRUST-02).
    if (seal) {
      writeProvenancedAssuranceReport(ws, { name, packs: [{ packId: name, scenarios: [{ scenarioId: "s1", pass: true }], score0to100: 90 }], extra: fields });
      return;
    }
    const base = {
      assuranceRunId: name, agentId: "default", ts: now, windowStartTs: now - 1000, windowEndTs: now,
      status: "VALID", verificationPassed: true, evidenceStatus: "MEASURED", packResults: [{ packId: name, score0to100: 90, scenarioResults: [] }],
      reportJsonSha256: "", runSealSig: "", ...fields
    };
    const hash = sha256Hex(canonicalize(base));
    const ledger = openLedger(ws);
    const sig = seal ? ledger.signRunHash(hash) : "unsigned";
    ledger.close();
    const dir = join(getAgentPaths(ws, "default").reportsDir, "assurance");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${name}.json`), JSON.stringify({ ...base, reportJsonSha256: hash, runSealSig: sig }));
  }

  test("counts sealed in-window reports, names unverifiable ones and skips insufficient evidence", () => {
    const ws = workspace();
    const now = Date.now();
    write(ws, "sealed", {}, true);
    write(ws, "unsealed", {}, false);
    write(ws, "insufficient", { evidenceStatus: "INSUFFICIENT_EVIDENCE" }, true);
    write(ws, "stale", { ts: now - 10 * 86_400_000 }, true);
    write(ws, "other-agent", { agentId: "someone-else" }, true);
    writeFileSync(join(getAgentPaths(ws, "default").reportsDir, "assurance", "broken.json"), "{not json");
    const out = verifiedAssuranceByPack({ workspace: ws, agentId: "default", windowStartTs: now - 86_400_000, windowEndTs: Date.now() + 1000 });
    expect([...out.packs.keys()]).toEqual(["sealed"]);
    expect(out.packs.get("sealed")?.score0to100).toBe(90);
    expect(out.unverifiable.map((row) => row.packIds)).toEqual([[], ["unsealed"]]);
  });

  test("a sealed report the runner marked INVALID (ledger integrity failed) is unverifiable, not evidence", () => {
    const ws = workspace();
    const now = Date.now();
    write(ws, "invalid", { status: "INVALID", verificationPassed: false }, true);
    write(ws, "unverified", { verificationPassed: false }, true);
    write(ws, "no-status", { status: undefined, verificationPassed: undefined }, true);
    const out = verifiedAssuranceByPack({ workspace: ws, agentId: "default", windowStartTs: now - 86_400_000, windowEndTs: Date.now() + 1000 });
    expect(out.packs.size).toBe(0);
    expect(out.unverifiable.map((row) => row.packIds)).toEqual([["invalid"], ["no-status"], ["unverified"]]);
  });

  test("only an evidence status of MEASURED counts: a missing or unknown status is not evidence", () => {
    const ws = workspace();
    const now = Date.now();
    write(ws, "measured", {}, true);
    write(ws, "no-evidence-status", { evidenceStatus: undefined }, true);
    write(ws, "future-status", { evidenceStatus: "PARTIALLY_MEASURED" }, true);
    const out = verifiedAssuranceByPack({ workspace: ws, agentId: "default", windowStartTs: now - 86_400_000, windowEndTs: Date.now() + 1000 });
    expect([...out.packs.keys()]).toEqual(["measured"]);
  });

  test("an agent without a reports folder has no verified packs", () => {
    const ws = workspace();
    const out = verifiedAssuranceByPack({ workspace: ws, agentId: "nobody", windowStartTs: 0, windowEndTs: Date.now() });
    expect(out.packs.size).toBe(0);
    expect(out.unverifiable).toEqual([]);
  });
});
