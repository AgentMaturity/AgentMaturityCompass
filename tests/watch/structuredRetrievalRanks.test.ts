import { describe, expect, it } from "vitest";
import { collectRetrievalRanks, collectStructuredRetrievalRanks, isStructuredRetriever, retrievalRankPolicy,
  retrievalRankSchema, retrievalRankTable, structuredRetrievalRankPolicy } from "../../src/watch/retrievalRanks.js";

const key = "gen_ai.retrieval.documents";
const attr = (key: string, value: unknown) => ({ key, value });
const json = (value: unknown) => attr(key, { stringValue: JSON.stringify(value) });
const docs = (values: unknown[]) => attr(key, { arrayValue: { values } });
const doc = (values: unknown[]) => ({ kvlistValue: { values } });
const flat = attr("retrieval.documents.1.document.score", { doubleValue: 0.5 });
const zero = attr("score", { doubleValue: 0 });

describe("consented structured retrieval scores", () => {
  it("preserves source positions, numeric zero and unavailable scores in both encodings", () => {
    const expected = [{ rank: 1, score: 0 }, { rank: 3, score: -0.2 }, { rank: 4, score: null }];
    const wire = docs([doc([zero, attr("id", { stringValue: "private" })]), { boolValue: true },
      doc([attr("score", { doubleValue: -0.2 })]), doc([attr("score", { stringValue: "0.9" })])]);
    const text = json([{ id: "private", score: 0 }, false, { score: -0.2 }, { score: "0.9" }]);
    for (const source of [wire, text]) {
      const ranked = collectStructuredRetrievalRanks([flat, source]);
      expect(ranked).toEqual({ policySha256: structuredRetrievalRankPolicy, truncated: false, documents: expected });
      expect(collectRetrievalRanks([flat, source])).toEqual({ policySha256: retrievalRankPolicy, truncated: false, documents: [{ rank: 2, score: 0.5 }] });
      expect(retrievalRankSchema.parse(ranked)).toEqual(ranked);
    }
    expect(collectStructuredRetrievalRanks([flat]).documents).toEqual([{ rank: 2, score: 0.5 }]);
    expect(retrievalRankSchema.parse(collectRetrievalRanks([flat])).policySha256).toBe(retrievalRankPolicy);
  });

  it("caps positions, rejects ambiguous lists, ignores nested metadata scores and refuses invalid numeric oneofs", () => {
    const inputs = [doc([zero,zero]), doc([attr("score",{ doubleValue: 0.9, intValue: 1 })]),
      doc([attr("metadata", doc([zero]))]), doc([attr("score", { doubleValue: Number.MAX_SAFE_INTEGER+1 })])];
    expect(collectStructuredRetrievalRanks([docs(inputs)]).documents.map(d => d.score)).toEqual([null,null,null,null]);
    const many = collectStructuredRetrievalRanks([json(Array.from({length: 34}, (_, i) => ({ score: i })))]);
    expect(many.documents).toHaveLength(32); expect(many.documents.at(-1)).toEqual({rank:32,score:31}); expect(many.truncated).toBe(true);
    for (const attrs of [[json([]),json([])], [attr(key,{stringValue:'[{"score":0,"score":1}]'})], [attr(key, { stringValue: "x".repeat(65537) })],
      [attr(key,{stringValue: "[]", arrayValue:{values:[]}})]]) {
      expect(collectStructuredRetrievalRanks([flat,...attrs]).documents).toEqual([]);
    }
  });

  it("keeps a truncated empty page distinct from an empty source in the report", () => {
    const gap = Array.from({ length: 32 }, () => false);
    expect(retrievalRankTable(collectStructuredRetrievalRanks([json([...gap, { score: 1 }])]))).toContain("first 32 source positions");
    expect(retrievalRankTable(collectStructuredRetrievalRanks([json([])]))).toContain("No usable document positions are available");
  });

  it("requires an explicit unambiguous semantic operation", () => {
    const operation = attr("gen_ai.operation.name", { stringValue: "retrieval" });
    const type = attr("openinference.span.kind", { stringValue: "RETRIEVER" });
    expect(isStructuredRetriever([operation])).toBe(true);
    expect(isStructuredRetriever([type,operation])).toBe(true);
    expect(isStructuredRetriever([json([{ score: 1 }])])).toBe(false);
    expect(isStructuredRetriever([type,attr("gen_ai.operation.name",{stringValue:"chat"})])).toBe(false);
    expect(isStructuredRetriever([operation,attr("openinference.span.kind",{stringValue:"TOOL"})])).toBe(false);
  });
});
