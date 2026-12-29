import { Command } from "commander";
import { expect } from "vitest";
import type { AgentRunSummary } from "../../src/agent/runReport.js";
import { listApprovalDecisions, listApprovalRequests, type ApprovalRequestRecord } from "../../src/approvals/approvalChainStore.js";
import { decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { approvalRequestBindingDigest } from "../../src/approvals/approvalSchemas.js";
import { decideApprovalInStudio } from "../../src/approvals/approvalStudioService.js";
import { listVerifiedUsers } from "../../src/auth/authApi.js";
import { registerAgentCommands, type AgentLoopCliIo } from "../../src/cli-agent-commands.js";

type Person = (request: ApprovalRequestRecord) => unknown;

/** Real chats with the stand-in AI, and people who answer their questions through the service behind the page. */
export function standingChats(at: () => { workspace: string; outside: string }) {
  const requests = () => listApprovalRequests({ workspace: at().workspace, agentId: "default" });
  const decisionsOf = (request: ApprovalRequestRecord) =>
    listApprovalDecisions({ workspace: at().workspace, agentId: "default", approvalRequestId: request.approvalRequestId, includeUncounted: true });

  /** Answers a question as this person, signed in. */
  function answer(request: ApprovalRequestRecord, lasts?: "chat" | "small-changes", { username = "ada", weaker = false } = {}) {
    const person = listVerifiedUsers(at().workspace).users.find(user => user.username === username)!;
    return decideApprovalInStudio({ workspace: at().workspace, agentId: "default", approvalRequestId: request.approvalRequestId, requireExplicitDecision: true,
      actor: { isAdmin: false, username: person.username, userId: person.userId, roles: person.roles, authSource: "LOCAL_USER" },
      input: { decision: "APPROVE_EXECUTE", expectedRequestDigestSha256: approvalRequestBindingDigest(request), ...(lasts && { lasts }), ...(weaker && { weaker: true as const }) },
      writeAudit: () => ({ eventId: "test", receiptId: "test" }) });
  }
  const no = (request: ApprovalRequestRecord) => decideApprovalForIntent({ workspace: at().workspace, agentId: "default", approvalId: request.approvalRequestId,
    decision: "DENIED", mode: "EXECUTE", reason: "not now", username: "grace", userId: "grace", userRoles: ["OWNER"], reviewerAuthentication: "authenticated" });

  /** One message in a chat whose AI wants this step. `person` stands for whoever sits there, and is only called when AMC asks. */
  async function use(tool: string, args: object, { chat, copy, person = no, mode = "default", interactive = false, firstRound = false }: { firstRound?: boolean; chat?: string; copy?: string; person?: Person; mode?: string; interactive?: boolean } = {}) {
    const out: string[] = [], errors: string[] = [], known = new Set(requests().map(row => row.approvalRequestId));
    let failed = false, over = false, asked = 0;
    const io: AgentLoopCliIo = { log: line => out.push(line), error: line => errors.push(line), exit: code => { failed = code !== 0 && code !== 6; /* 6: AMC or a person refused a step, and the answer is there */ }, fail: () => { failed = true; } };
    const program = new Command().exitOverride();
    registerAgentCommands(program, io);
    const work = program.parseAsync(["agent-loop", "run", JSON.stringify({ tool, arguments: args }), "--provider", "stub", "--credentials-home", at().outside,
      "--tools", "workspace", "--json", ...(firstRound ? ["--delegate", "--goal-rounds", "1"] : ["--keep-open"]), "--approval-mode", mode, ...(copy ? ["--copy", copy] : []), ...(interactive ? ["--interactive-approvals"] : []), ...(chat ? ["--session", chat] : [])], { from: "user" }).finally(() => { over = true; });
    const watch = (async () => {
      while (!over) {
        // A question that a yes for the chat answers is never seen waiting.
        const open = requests().find(row => !known.has(row.approvalRequestId) && row.status === "PENDING" && decisionsOf(row).length === 0);
        if (open) {
          await new Promise(done => setTimeout(done, 60));
          if (decisionsOf(open).length === 0) { known.add(open.approvalRequestId); asked += 1; await person(open); }
        }
        await new Promise(done => setTimeout(done, 15));
      }
    })();
    await Promise.all([work, watch]);
    expect(failed, errors.join("\n")).toBe(false);
    const summary = JSON.parse(out.at(-1)!) as AgentRunSummary;
    return { chat: summary.sessionId, asked, last: requests().sort((a, b) => b.createdTs - a.createdTs)[0]! };
  }
  return { requests, decisionsOf, answer, no, use };
}
