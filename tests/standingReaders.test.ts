import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, test } from "vitest";
import { countedApprovalDecisions } from "../src/approvals/approvalChainStore.js";
import { evaluateApprovalQuorum } from "../src/approvals/approvalQuorum.js";
import { approvalDecisionSchema, approvalRequestBindingDigest, type ApprovalRequestRecord } from "../src/approvals/approvalSchemas.js";
import { sentenceFor } from "../src/evidence/recordWords.js";
import { ON_CHAT_YES } from "../src/session/approvalEventMeta.js";

/**
 * An answer that stands on a yes for the whole chat counts for its one step, and nowhere as the answer of a person who
 * signed in. Every reader that decides something takes the answers that count, or asks for a sign-in itself.
 */
const sources = readdirSync("src", { recursive: true, encoding: "utf8" }).filter(path => path.endsWith(".ts")).map(path => join("src", path));

test("only these files read the answers that do not count", () => {
  const readers = sources.filter(path => /includeUncounted: true/.test(readFileSync(path, "utf8"))).map(path => relative("src", path)).sort();
  expect(readers).toEqual([
    "actions/authorize.ts", // through countedVotes, which asks the record of the yes anew
    "approvals/approvalConsumptionPublication.ts", // compares the rows with themselves
    "approvals/approvalEngine.ts", // through countedVotes
    "approvals/approvalInbox.ts", // shows them; the state of the question comes from the engine
    "audit/casePapers.ts", // takes answers of people who signed in
    "esign/esignVerify.ts", // reads signatures, and such an answer has none
    "evidence/recordList.ts", // names
    "evidence/sessionAudit.ts", // names the yes and its time
    "studio/refusedSteps.ts", // shows the yes and its time
    "studio/studioServer.ts" // shows them
  ].sort());
  const holds = sources.filter(path => /\b(?:countedVotes|standsOnYes)\(/.test(readFileSync(path, "utf8"))).map(path => relative("src", path)).sort();
  expect(holds).toEqual(["actions/authorize.ts", "approvals/approvalEngine.ts", "approvals/standing/match.ts", "approvals/waitingList.ts"]);
});

test("such an answer is no vote, no signature and no yes of a person in the records", () => {
  const request = { v: 1, approvalRequestId: "apprreq_1", createdTs: 1, agentId: "default", intentId: "apr_1", toolName: "bash", actionClass: "WRITE_HIGH", requestedMode: "EXECUTE",
    effectiveMode: "EXECUTE", riskTier: "high", requiredApprovals: 1, requireDistinctUsers: false, rolesAllowed: ["OWNER"], expiresTs: 9_000, status: "PENDING",
    boundHashes: { intentHash: "a".repeat(64) } } as unknown as ApprovalRequestRecord;
  const decision = approvalDecisionSchema.parse({ v: 1, approvalDecisionId: "apprdec_1", approvalRequestId: "apprreq_1", agentId: "default", decisionTs: 2, decision: "APPROVE_EXECUTE",
    userId: "ada", username: "ada", roles: ["OWNER"], reason: "The same step has a yes for this chat.", prevDecisionHash: "GENESIS", decisionHash: "b".repeat(64), authentication: "self-asserted",
    requestDigestSha256: approvalRequestBindingDigest(request), standing: { record: `syes_${"0".repeat(24)}`, fingerprint: "c".repeat(64), since: 1 } });
  expect(decision.standing).toBeDefined();
  expect(countedApprovalDecisions([decision])).toEqual([]);
  expect(evaluateApprovalQuorum({ request, decisions: countedApprovalDecisions([decision]), now: 3 }).status).toBe("PENDING");
  expect(decision.esign).toBeUndefined();
  expect(sentenceFor("approval/answer", { answer: "allow", answeredBy: "approvals-engine", approvalRequestId: "apprreq_1", reason: ON_CHAT_YES }, null, "seen")).toBe("The step ran on a yes for its whole chat. No person was asked.");
});
