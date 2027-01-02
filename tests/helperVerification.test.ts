import { expect, test } from "vitest";
import { computeTurnVerification } from "../src/agent/turnVerification.js";
import type { EvidenceEvent } from "../src/types.js";

const row = (id: string, eventType: string, meta: Record<string, unknown>): EvidenceEvent =>
  ({ id, event_type: eventType, meta_json: JSON.stringify({ turn: 1, ...meta }) } as EvidenceEvent);
const call = (id: string): EvidenceEvent => row(id, "tool/call", { toolCallId: id, toolName: "delegate" });
const done = (id: string): EvidenceEvent => row(`${id}-done`, "tool/result", { toolCallId: id, outcome: "OK" });
const start = (id: string, readsOnly?: true): EvidenceEvent => row(`${id}-start`, "agent_delegation_started", { turn: undefined, byCall: id, readsOnly });
const checked = (rows: readonly EvidenceEvent[]): { readonly status: string; readonly changes: number } => {
  const { status, changes } = computeTurnVerification(rows, 1);
  return { status, changes };
};

test.each([
  ["one helper", [call("a"), start("a", true), done("a")]],
  // Both calls stand in the record before the first helper starts.
  ["two helpers at once", [call("a"), call("b"), start("a", true), start("b", true), done("b"), done("a")]],
  ["a helper that was stopped", [call("a"), start("a", true)]]
])("helpers with tools that only read change nothing: %s", (_name, rows) => {
  expect(checked(rows)).toEqual({ status: "no-changes", changes: 0 });
});

test.each([
  ["no start says what the helper got", [call("a"), done("a")]],
  ["the helper got more than tools that read", [call("a"), start("a"), done("a")]],
  ["one of two at once got more", [call("a"), call("b"), start("a", true), start("b"), done("a"), done("b")]],
  ["a later one has no start", [call("a"), start("a", true), done("a"), call("b"), done("b")]],
  ["a later one has no start and no end", [call("a"), start("a", true), done("a"), call("b")]],
  ["the start names no call", [call("a"), row("old", "agent_delegation_started", { turn: undefined, readsOnly: true }), done("a")]]
])("a hand-over counts as a change: %s", (_name, rows) => {
  expect(checked(rows)).toEqual({ status: "changed-unchecked", changes: 1 });
});
