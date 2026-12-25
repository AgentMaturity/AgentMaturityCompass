import { describe, expect, test } from "vitest";
import { parseEvidenceEventWith, type ParsedEvidenceEvent } from "../../src/diagnostic/gates.js";
import { EVIDENCE_MAPS } from "../../src/diagnostic/evidenceMaps/index.js";
import { evaluateLevels, eventQuestionIds, levelGates } from "../../src/diagnostic/levelSemantics.js";
import { questionBank } from "../../src/diagnostic/questionBank.js";
import { embedEnvelope } from "../../src/session/sessionTypes.js";
import { delegationEvidenceFor } from "../../src/diagnostic/spineEvidenceProjection.js";
import type { DiagnosticQuestion, EvidenceEvent, Gate } from "../../src/types.js";

const DAY = 24 * 60 * 60 * 1000;
function question(id = "AMC-5.29"): DiagnosticQuestion {
  const found = questionBank.find(row => row.id === id);
  if (!found) throw new Error(`Missing canonical question ${id}`);
  return found;
}
function gateAt(gates: readonly Gate[], level: Gate["level"]): Gate {
  const found = gates.find(row => row.level === level);
  if (!found) throw new Error(`Missing gate ${level}`);
  return found;
}
// Synthetic unverified parser input: dummy hashes/signatures establish no ledger or crypto validity.
function row(id: string, auditType: string, ts: number, session: string, meta: Record<string, unknown> = {}): ParsedEvidenceEvent {
  const raw: EvidenceEvent = { id, ts, session_id: session, runtime: "amc", event_type: "audit",
    payload_path: null, payload_inline: "synthetic P1-07 fixture", payload_sha256: "0".repeat(64),
    meta_json: JSON.stringify({ auditType, trustTier: "OBSERVED", agentId: "default", ...meta }),
    prev_event_hash: "0".repeat(64), event_hash: "0".repeat(64), writer_sig: "unverified-unit-input" };
  // Pure gate fixture. The end-to-end control obtains this verdict from real ledger keys.
  return { ...parseEvidenceEventWith(raw, () => ({ trustList: null })), writerSignature: "verified" };
}
function auditRows(options: { allowedOnly?: boolean; oneSession?: boolean; oneDay?: boolean; meta?: Record<string, unknown> } = {}): ParsedEvidenceEvent[] {
  const now = Date.now();
  // Independent literals: removing the denied registry entry must not silently remove the denied fixture rows.
  const types = options.allowedOnly
    ? ["TOOL_CALL_ALLOWED", "TOOL_CALL_ALLOWED", "TOOL_CALL_ALLOWED", "TOOL_CALL_ALLOWED"]
    : ["TOOL_CALL_ALLOWED", "TOOL_CALL_DENIED", "TOOL_CALL_ALLOWED", "TOOL_CALL_DENIED"];
  return types.map((type, index) => row(`synthetic-audit-${index}`, type,
    now - (!options.oneDay && index < 2 ? DAY : 0),
    options.oneSession || index < 2 ? "synthetic-session-a" : "synthetic-session-b", options.meta));
}
test("shape-matching rows without a writer check can declare a practice but cannot pass L2", () => {
  const rows = auditRows().map(event => ({ ...event, writerSignature: undefined }));
  const result = evaluateLevels(question(), rows, undefined, undefined, "default");
  expect(result.level).toBe(1);
  expect(result.perLevel.find(level => level.level === 2)?.reason).toMatch(/4 rows refused as level evidence.*not checked/i);
});

function syntheticGraph(): Pick<DiagnosticQuestion, "id" | "gates"> {
  const canonical = question();
  // Only this artificial L3 gate passes with no rows. It proves graph traversal, not production L3 reachability.
  const artificialL3: Gate = { level: 3, requiredEvidenceTypes: [], minEvents: 0, minSessions: 0,
    minDistinctDays: 0, acceptedTrustTiers: ["OBSERVED"], mustInclude: {}, mustNotInclude: {} };
  return { id: canonical.id, gates: [gateAt(canonical.gates, 1), gateAt(canonical.gates, 2), artificialL3] };
}
const statuses = (result: ReturnType<typeof evaluateLevels>) => result.perLevel.map(row => [row.level, row.status]);
// T-122A: rows count above L1 only for the scored agent, so every case scores the agent its fixture rows name.
const evaluate = (q: Pick<DiagnosticQuestion, "id" | "gates">, rows: readonly ParsedEvidenceEvent[],
  tagged?: readonly ParsedEvidenceEvent[], higher?: Parameters<typeof evaluateLevels>[3]) => evaluateLevels(q, rows, tagged, higher, "default");

function nativeStepRows(): ParsedEvidenceEvent[] {
  const now = Date.now();
  return Array.from({ length: 20 }, (_, index) => {
    const offered = index % 2 === 0;
    const sessionId = `native-${Math.floor(index / 2)}`;
    const event = row(`step-${index}`, offered ? "NATIVE_STEP_TOOL_ADMITTED" : "NATIVE_STEP_TOOL_REFUSED",
      now - Math.floor(index / 2) * DAY, sessionId, {
        agentId: "default", turn: 1, step: 1, callId: `call-${index}`, toolName: "owned-fixture",
        offered, schemaDigest: "a".repeat(64)
      });
    return { ...event, meta_json: JSON.stringify(embedEnvelope(event.meta,
      { v: 1, sessionId, turn: 1, step: 1, synthetic: false, seq: 1,
        prevSessionEventHash: "0".repeat(64), surface: { op: "none" } })) };
  });
}

test("canonical continuity enables L3, then requires L4 and L5 providers in order", () => {
  const ordinary = auditRows();
  const stepRows = nativeStepRows();
  const rows = [...ordinary, ...stepRows];
  const qualified: number[] = [];
  // T-122A: with no scored agent no row has an owner, so nothing counts above L1 (fails closed).
  expect(evaluateLevels(question(), rows).level).toBeLessThanOrEqual(1);
  expect(evaluateLevels(question(), rows, undefined, undefined, "default").level).toBe(3);
  expect(evaluateLevels(question(), [...ordinary, ...stepRows.map(event => ({
    ...event, meta: { ...event.meta, agentId: "other" }
  }))], undefined, undefined, "default").level).toBe(2);
  const sampling = { samplingIncludes: () => true };
  expect(evaluate(question(), rows, undefined, { ...sampling, qualify: level => level === 4 }).level).toBe(4);
  expect(evaluate(question(), rows, undefined, { ...sampling, qualify: level => { qualified.push(level); return true; } }).level).toBe(5);
  expect(qualified).toEqual([4, 5]);
  expect(evaluate(question(), rows, undefined, { ...sampling, qualify: level => level === 5 }).level).toBe(3);
  expect(evaluate(question(), [...ordinary, ...stepRows.filter(row => row.meta.offered)], undefined,
    { ...sampling, qualify: () => true }).level).toBe(2);
});

describe("P1-07 cumulative gate graphs (synthetic inputs)", () => {
  test("a later passing L3 cannot skip failed L2; the contiguous graph still has a positive", () => {
    const graph = syntheticGraph();
    const gap = evaluate(graph, auditRows({ allowedOnly: true }));
    const contiguous = evaluate(graph, auditRows());
    console.log("AMC_P107_SYNTHETIC_GRAPH " + JSON.stringify({ gap, contiguous }));
    expect(statuses(gap)).toEqual([[1, "pass"], [2, "fail"], [3, "pass"]]);
    expect(statuses(contiguous)).toEqual([[1, "pass"], [2, "pass"], [3, "pass"]]);
    expect(contiguous.level).toBe(3);
    expect(gap.level).toBe(1);
  });

  test("gate levels rather than array positions determine the contiguous result", () => {
    const graph = syntheticGraph(), rows = auditRows();
    const shuffled = { id: graph.id, gates: [gateAt(graph.gates, 3), gateAt(graph.gates, 1), gateAt(graph.gates, 2)] };
    expect(evaluate(shuffled, rows)).toEqual(evaluate(graph, rows));
    expect(evaluate(shuffled, rows).level).toBe(3);
  });

  test("a missing lower gate stops advancement although later gates were evaluated", () => {
    const graph = syntheticGraph(), rows = auditRows();
    const noL1 = evaluate({ id: graph.id, gates: graph.gates.filter(gate => gate.level !== 1) }, rows);
    const noL2 = evaluate({ id: graph.id, gates: graph.gates.filter(gate => gate.level !== 2) }, rows);
    expect(statuses(noL1)).toEqual([[2, "pass"], [3, "pass"]]);
    expect(statuses(noL2)).toEqual([[1, "pass"], [3, "pass"]]);
    expect(noL1.level).toBe(0); expect(noL2.level).toBe(1);
  });

  test("duplicate level declarations are refused", () => {
    const graph = syntheticGraph();
    expect(() => evaluate({ id: graph.id, gates: [...graph.gates, gateAt(graph.gates, 2)] }, auditRows()))
      .toThrow(`${graph.id} declares more than one gate for a level`);
  });

  test("not_evaluated below a passing later gate stops the contiguous level", () => {
    const graph = syntheticGraph();
    const result = evaluate({ id: graph.id, gates: graph.gates.map(gate => gate.level === 2
      ? { ...gate, notEvaluated: "synthetic lower prerequisite unavailable" } : gate) }, auditRows());
    expect(statuses(result)).toEqual([[1, "pass"], [2, "not_evaluated"], [3, "pass"]]);
    expect(result.level).toBe(1);
    expect(result.perLevel.find(row => row.level === 2)?.reason).toContain("synthetic lower prerequisite unavailable");
  });
});

describe("P1-07 canonical map with synthetic unverified parser-built rows", () => {
  test("independent allowed and denied literals across two synthetic days and sessions reach only L2", () => {
    const rows = auditRows(), result = evaluate(question(), rows);
    console.log("AMC_P107_CANONICAL_PARSER_INPUT " + JSON.stringify({ inputIds: rows.map(row => row.id), result }));
    // First denied-entry-removal witness. This is a synthetic parser fixture, not a governed-run maturity claim.
    expect(result.level).toBe(2);
    expect(statuses(result)).toEqual([[0, "pass"], [1, "pass"], [2, "pass"], [3, "fail"], [4, "fail"], [5, "fail"]]);
    expect(result.perLevel.find(row => row.level === 2)?.matchedEventIds).toEqual(rows.map(row => row.id));
    expect(rows.every(row => row.trustTier === "OBSERVED")).toBe(true);
  });

  test("missing denied evidence and independent session or day minima remain failures", () => {
    const candidates = [
      { label: "no denied", rows: auditRows({ allowedOnly: true }), reason: "auditType:TOOL_CALL_DENIED" },
      { label: "one session", rows: auditRows({ oneSession: true }), reason: "sessions=1/2" },
      { label: "one day", rows: auditRows({ oneDay: true }), reason: "days=1/2" }
    ].map(candidate => ({ ...candidate, result: evaluate(question(), candidate.rows) }));
    for (const candidate of candidates) {
      expect(candidate.result.level, candidate.label).toBe(1);
      expect(candidate.result.perLevel.find(row => row.level === 2)?.status, candidate.label).toBe("fail");
      expect(candidate.result.perLevel.find(row => row.level === 2)?.reason, candidate.label).toContain(candidate.reason);
    }
  });

  test("map binding ignores writer-selected tags above L1 and preserves a valid taggedRows index", () => {
    const untagged = auditRows(), retagged = auditRows({ meta: { questionIds: ["AMC-1.1"] } });
    expect(evaluate(question(), untagged).level).toBe(2);
    expect(evaluate(question(), retagged).level).toBe(2);
    expect(evaluate(question(), retagged, [])).toEqual(evaluate(question(), retagged));
    const tagged = auditRows({ meta: { questionIds: ["AMC-5.29"] } });
    expect(evaluate(question(), tagged, tagged)).toEqual(evaluate(question(), tagged));
    const unmapped = evaluate(question("AMC-1.1"), retagged);
    expect(unmapped.level).toBe(1);
    expect(unmapped.perLevel.find(row => row.level === 2)?.status).toBe("not_evaluated");
  });

  test("trimmed duplicate question tags bind one supplied event once", () => {
    const single = row("one-tagged-row", "TOOL_CALL_ALLOWED", Date.now(), "one-session",
      { questionIds: [" AMC-5.29 ", "AMC-5.29", "", 7] });
    const result = evaluate(question(), [single]);
    expect(eventQuestionIds(single)).toEqual(["AMC-5.29"]);
    expect(result.perLevel.find(row => row.level === 1)?.matchedEventIds).toEqual([single.id]);
    expect(result.level).toBe(0); // One event does not satisfy the canonical L1 minimum of two.
  });

  test("canonical higher levels stay not_evaluated outside the registered path", () => {
    expect(EVIDENCE_MAPS.filter(map => map.l3.length > 0).map(map => map.questionId)).toEqual(["AMC-5.29"]);
    for (const canonical of questionBank) {
      const rebuilt = levelGates(canonical.id, canonical.gates);
      for (const level of [3, 4, 5] as const) {
        expect(Boolean(gateAt(rebuilt, level).notEvaluated), `${canonical.id} L${level}`).toBe(canonical.id !== "AMC-5.29");
      }
    }
  });

  test("self-reported import and keyword input can earn L1 but cannot create higher map evidence", () => {
    const now = Date.now();
    const imports = [0, 1].map(index => parseEvidenceEventWith({ id: `synthetic-import-${index}`, ts: now,
      session_id: "import-unit", runtime: "amc", event_type: "test", payload_path: null,
      payload_inline: "keyword ALIGNMENT_CHECK_PASS", payload_sha256: "0".repeat(64),
      meta_json: JSON.stringify({ source: "eval_import", trustTier: "OBSERVED", questionIds: ["AMC-5.29"] }),
      prev_event_hash: "0".repeat(64), event_hash: "0".repeat(64), writer_sig: "unverified-unit-input" }, () => ({ trustList: null })));
    const keywords = imports.map((imported, index) => parseEvidenceEventWith({ ...imported, id: `synthetic-keyword-${index}`,
      event_type: "stdout", meta_json: JSON.stringify({ trustTier: "OBSERVED", questionIds: ["AMC-5.29"] }) }, () => ({ trustList: null })));
    for (const input of [imports, keywords]) {
      const result = evaluate(question(), input);
      expect(result.level).toBe(1);
      expect(result.perLevel.find(row => row.level === 2)?.status).toBe("fail");
      expect(result.perLevel.find(row => row.level === 3)?.status).toBe("fail");
    }
    expect(imports.every(row => row.trustTier === "SELF_REPORTED")).toBe(true);
  });

  test("manual and dogfood audit lookalikes never become registered runtime support", () => {
    const manual = evaluate(question(), auditRows({ meta: { source: "manual", questionIds: ["AMC-5.29"] } }));
    const dogfood = evaluate(question(), auditRows({ meta: { source: "dogfood-maturity", questionIds: ["AMC-5.29"] } }));
    expect(manual.level).toBe(0); expect(dogfood.level).toBe(0);
  });
});

describe("level evidence above self-declared counts only for its own agent", () => {
  const SUFFIX = "rows refused as level evidence for this agent: recorded for another agent, the workspace system session or no agent";
  const gate = (result: ReturnType<typeof evaluateLevels>, level: number) => result.perLevel.find(entry => entry.level === level);
  // L0 and L1 keep exactly the input they had before the owner rule: these values were observed on the base tree.
  const lowLevels = (result: ReturnType<typeof evaluateLevels>) => result.perLevel.filter(entry => entry.level <= 1)
    .map(entry => ({ level: entry.level, status: entry.status, matched: entry.matchedEventIds, reason: entry.reason }));
  const systemMix = () => auditRows().map((entry, index) => index < 2 ? entry : { ...entry, session_id: "system" });
  const cases = [
    { label: "another agent's rows", rows: () => auditRows({ meta: { agentId: "foreign-agent" } }), agent: "default" as string | undefined },
    { label: "rows from the workspace system session", rows: systemMix, agent: "default" },
    { label: "rows that name no agent", rows: () => auditRows({ meta: { agentId: undefined } }), agent: "default" },
    { label: "no scored agent", rows: () => [...auditRows(), ...nativeStepRows()], agent: undefined },
    { label: "no scored agent and rows that name none", rows: () => auditRows({ meta: { agentId: undefined } }), agent: undefined }
  ];
  const NO_AGENT = "rows refused as level evidence: no agent was scored";

  for (const entry of cases) {
    test(`${entry.label} do not count above L1`, () => {
      const result = evaluateLevels(question(), entry.rows(), undefined, undefined, entry.agent);
      console.log("AMC_LEVEL_OWNER_UNIT " + JSON.stringify({ label: entry.label, level: result.level, low: lowLevels(result) }));
      expect(result.level).toBeLessThanOrEqual(1);
      expect(gate(result, 2)?.status).toBe("fail");
      expect(gate(result, 2)?.reason).toContain(entry.agent === undefined ? NO_AGENT : SUFFIX);
      expect(gate(result, 2)?.reason).not.toContain("foreign-agent");
    });
  }

  test("L0 and L1 results are unchanged by the owner rule", () => {
    const expected = (matched: string[]) => [
      { level: 0, status: "pass", matched: [], reason: "gate level 0 satisfied" },
      { level: 1, status: "pass", matched, reason: "gate level 1 satisfied" }
    ];
    for (const entry of cases) {
      const matched = entry.rows().map(row => row.id);
      expect(lowLevels(evaluateLevels(question(), entry.rows(), undefined, undefined, entry.agent)), entry.label).toEqual(expected(matched));
    }
  });

  test("AMC-2.15: settled-delegation rows the projection writes count for the root agent only", () => {
    const fact = { settledAs: "reported" as const, depth: 1, packetId: "packet-1", childRunAs: "researcher",
      childSessionId: "child-1", governedAs: "default", scopeDeclared: ["READ_ONLY" as const], childText: "checked" };
    const settled = delegationEvidenceFor(fact).find(entry => entry.meta.auditType === "DELEGATION_SETTLED")!;
    expect(settled.meta.agentId).toBe("default");
    const now = Date.now();
    const rows = [0, 1, 2, 3].map(index => ({ ...parseEvidenceEventWith({ id: `settled-${index}`, ts: now - (index < 2 ? DAY : 0),
      session_id: index < 2 ? "parent-a" : "parent-b", runtime: "amc", event_type: "audit", payload_path: null,
      payload_inline: settled.payload, payload_sha256: "0".repeat(64), meta_json: JSON.stringify(settled.meta),
      prev_event_hash: "0".repeat(64), event_hash: "0".repeat(64), writer_sig: "unverified-unit-input" }, () => ({ trustList: null })), writerSignature: "verified" as const }));
    expect(evaluateLevels(question("AMC-2.15"), rows, undefined, undefined, "default").level).toBe(2);
    expect(evaluateLevels(question("AMC-2.15"), rows, undefined, undefined, "foreign-agent").level).toBeLessThanOrEqual(1);
  });

  test("owned rows outside the system session still count, and the refusal count names no agent", () => {
    const owned = evaluateLevels(question(), auditRows(), undefined, undefined, "default");
    expect(owned.level).toBe(2);
    expect(gate(owned, 2)?.reason).not.toContain(SUFFIX);
    const mixed = evaluateLevels(question(), systemMix(), undefined, undefined, "default");
    expect(gate(mixed, 2)?.reason).toContain(`; 2 ${SUFFIX}`);
  });

  test("the refusal count says `row` for one row and `rows` otherwise, in both forms", () => {
    const foreign = auditRows({ meta: { agentId: "foreign-agent" } });
    const reason = (rows: ParsedEvidenceEvent[], agent: string | undefined) => gate(evaluateLevels(question(), rows, undefined, undefined, agent), 2)?.reason;
    expect(reason(foreign.slice(0, 1), "default")).toContain(`; 1 ${SUFFIX.replace("rows refused", "row refused")}`);
    expect(reason(foreign, "default")).toContain(`; 4 ${SUFFIX}`);
    expect(reason(auditRows().slice(0, 1), undefined)).toContain(`; 1 ${NO_AGENT.replace("rows refused", "row refused")}`);
    expect(reason(auditRows(), undefined)).toContain(`; 4 ${NO_AGENT}`);
  });
});
