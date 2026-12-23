import type { A4ReadinessState } from "./a4Readiness.js";

/** Count proposals in the signed history, including superseded plans. Preserve the response order. */
export function revisionSummaries({ chain, revisions }: Pick<A4ReadinessState, "chain" | "revisions">): Array<{
  revisionNo: number; planNo: number | null; stage: string; parentRevisionNo: number | null;
  specDigest: string; resourceDigestsSha256: string; createdByKey: string; ts: number;
}> {
  const proposals = chain.filter(link => link.kind === "STEP" && link.body.to === "proposed");
  const counts = new Map<string, number>();
  const numbers = new Map<number, number | null>();
  let next = 0;
  for (const row of [...revisions].sort((a, b) => a.revision_no - b.revision_no)) {
    while (next < proposals.length && proposals[next]!.revisionNo <= row.revision_no) {
      const stage = proposals[next++]!.body.stage;
      if (typeof stage === "string") counts.set(stage, (counts.get(stage) ?? 0) + 1);
    }
    numbers.set(row.revision_no, counts.get(row.stage) ?? null);
  }
  return revisions.map(row => ({ revisionNo: row.revision_no, stage: row.stage, planNo: numbers.get(row.revision_no) ?? null,
    parentRevisionNo: row.parent_revision_no, specDigest: row.spec_digest, resourceDigestsSha256: row.resource_digests_sha256,
    createdByKey: row.created_by_key, ts: row.ts }));
}

