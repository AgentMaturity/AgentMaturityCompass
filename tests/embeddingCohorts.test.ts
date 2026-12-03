import { embeddingSelectionHtml } from "../src/monitoring/embeddingSelectionHtml.js";
import { expect, it } from "vitest";
import { embeddingCohort, embeddingInputDigest } from "../src/monitoring/embeddingCohorts.js";
it("uses original distances, repeats sampled membership, and refuses stale explanations or foreign anchors", () => {
  const meta = { project: "local", model: "fixture", version: "v1" },
    exp = { ...meta, method: "provided", sourceDigest: embeddingInputDigest(meta.project,meta.model,meta.version,"b",["x","y"],[3,4]), weights: { x: 1 } };
  const { project: unused, ...explanation } = exp;
  void unused;
  const rows = [
    { ...meta, id: "a", vector: [0, 0] },
    { ...meta, id: "b", vector: [3, 4], explanation },
    { ...meta, id: "c", vector: [0, 1], explanation: { ...explanation, version: "old" } },
    { ...meta, id: "d", vector: [1, 1] },
    { ...meta, project: "foreign", id: "private", vector: [0, 0] },
  ];
  const source = { schema: "amc.embedding-snapshot/v1", ...meta, features: ["x", "y"], rows };
  const query = { project: "local", seed: 22, maxRows: 4, neighbors: 3, anchor: "a" };
  const out = embeddingCohort(source, query);
  expect(out.neighbors.map((n) => [n.id, n.originalDistance])).toEqual([
    ["c", 1],
    ["d", Math.SQRT2],
    ["b", 5],
  ]);
  const html = embeddingSelectionHtml({...out,anchor:{...out.anchor,id:"<anchor>"}});
  expect(html).toContain("&lt;anchor&gt;");
  expect(html).not.toContain("<anchor>");
  expect(html.match(/<circle /g)).toHaveLength(4);
  expect(html.match(/<tr id="row-/g)).toHaveLength(4);
  expect(html).toContain(out.membershipDigest);
  expect(out.neighbors[0]).toMatchObject({ explanation: null, explanationStatus: "stale or incompatible" });
  const invalidated=embeddingCohort({...source,rows:rows.map(r=>r.id==="b"?{...r,vector:[4,4]}:r)},query);
  expect(invalidated.neighbors.find(r=>r.id==="b")).toMatchObject({explanation:null,explanationStatus:"stale or incompatible"});
  expect(out.neighbors[2]!.explanation).toEqual(explanation);
  expect(embeddingCohort({ ...source, rows: [...rows].reverse() }, query)).toEqual(out);
  expect(() => embeddingCohort(source, { ...query, anchor: "private" })).toThrow();
});
