import { appendFileSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clearPiDigestCache } from "../src/adapters/pi/piInstall.js";
import { agentToolset } from "../src/agent/agentToolset.js";
import { listApprovalRequests } from "../src/approvals/approvalChainStore.js";
import { createApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { agentRulesPath } from "../src/governor/agentRules.js";
import { openLedger } from "../src/ledger/ledger.js";
import { createFinanceOpsTools } from "../src/lighthouse/finance/financeOpsTools.js";
import { financePaymentBindingFields } from "../src/lighthouse/finance/financePaymentContext.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import type { ActionClass } from "../src/types.js";
import { fileReview } from "../src/tools/builtin/fileApproval.js";
import { initWorkspace } from "../src/workspace.js";
import { prepared, save, sayYes, smallChangesNeedNobody, textOf, WAYS, written, YES } from "./helpers/agentWays.js";
import { agentId } from "./helpers/claudeCodeHookFixtures.js";
import { controlledWorkspace, removeFixtureWorkspaces } from "./helpers/piHookFixtures.js";

/**
 * An owner made the rules stricter for one agent. The one signed file holds on every way the agent reaches its tools: AMC's
 * own agent, ToolHub, and another program that asks AMC through its hooks.
 */
afterEach(() => { removeFixtureWorkspaces(); clearPiDigestCache(); });

const usedUp = (number: number): string => `The rules of this agent allow ${number} of these a day (WRITE_LOW), and they are used up for today.`;

describe.each(Object.entries(WAYS))("%s", (_name, way) => {
  const make = (): string => prepared(way.workspace());
  const happened = { happened: true, asked: 0 }, asked = way.asksPeople ? 1 : 0;

  it("asks first: a kind that ran on its own waits for a person, and one yes covers one call", async () => {
    const dir = make();
    expect(await way.read(dir, "one.txt"), "without a list").toMatchObject(happened);
    await save(dir, { actions: { READ_ONLY: "ASK_FIRST" } }, null);
    expect(await way.read(dir, "one.txt"), "nobody answered").toMatchObject({ happened: false, asked });
    if (way.asksPeople) {
      expect(listApprovalRequests({ workspace: dir, agentId }).map((row) => row.requiredApprovals), "one person has to say yes").toEqual([1]);
      expect(await way.read(dir, "one.txt", YES), "an owner said yes").toMatchObject({ happened: true, asked: 1 });
      expect(await way.read(dir, "two.txt"), "another file is another question").toMatchObject({ happened: false, asked: 1 });
    } else expect((await way.read(dir, "one.txt", YES)).words).toContain("The rules of this agent ask a person before each action of this kind (READ_ONLY).");
  }, 120_000);

  it("never: it does not run, nobody is asked, and the reason says why", async () => {
    const dir = make(), never = { happened: false, asked: 0, words: expect.stringContaining("The rules of this agent say never to this kind of action (READ_ONLY).") };
    await save(dir, { actions: { READ_ONLY: "NEVER" } }, null);
    expect(await way.read(dir, "one.txt", YES)).toEqual(never);
    expect(await way.read(dir, "one.txt", { yes: true, agent: agentId.toUpperCase() }), "capital letters are the same agent").toEqual({ ...never, words: expect.any(String) });
  }, 120_000);

  it("a list that AMC cannot check stops this agent, and saving it again helps", async () => {
    const dir = make(), first = await save(dir, {}, null);
    expect(await way.read(dir, "one.txt"), "an empty list changes nothing").toMatchObject(happened);
    appendFileSync(agentRulesPath(dir, agentId), "# changed\n");
    expect(await way.read(dir, "one.txt", YES)).toEqual({ happened: false, asked: 0,
      words: expect.stringContaining("Nothing runs for this agent. AMC could not check the rules of this agent: the file was changed after an owner signed it. An owner has to save them again.") });
    writeFileSync(agentRulesPath(dir, agentId), "");
    expect((await way.read(dir, "one.txt", YES)).happened).toBe(false);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
  }, 120_000);

  it("a lower number a day: the next one does not run, nobody is asked, and the agent hears why", async () => {
    const dir = make();
    if (!way.asksPeople) smallChangesNeedNobody(dir);
    const first = await save(dir, { dailyLimits: { WRITE_LOW: 2 } }, null);
    for (const file of ["a.txt", "b.txt"]) expect(await way.write(dir, file, YES), file).toMatchObject({ happened: true, asked });
    expect(await way.write(dir, "c.txt", YES)).toEqual({ happened: false, asked: 0, words: expect.stringContaining(usedUp(2)) });
    expect((await way.write(dir, "c.txt", { yes: true, agent: agentId.toUpperCase() })).happened, "capital letters are the same agent").toBe(false);
    expect(await way.read(dir, "one.txt"), "another kind goes on").toMatchObject(happened);
    await save(dir, { dailyLimits: { WRITE_LOW: 3 } }, first);
    expect(await way.write(dir, "d.txt", YES), "an owner gave it one more").toMatchObject({ happened: true });
    expect((await way.write(dir, "e.txt", YES)).happened).toBe(false);
  }, 180_000);

  it("a folder: only files inside it, nobody is asked about another one, and the agent hears why", async () => {
    const dir = make(), only = "This agent may only use files in the folder workspace/output.";
    if (!way.asksPeople) smallChangesNeedNobody(dir);
    writeFileSync(written(dir, "a.txt"), textOf("output/a.txt"));
    symlinkSync(join(dir, "workspace", "one.txt"), written(dir, "link.txt"));
    expect(await way.read(dir, "output/a.txt"), "without a list").toMatchObject(happened);
    const digest = await save(dir, { folder: "workspace/output" }, null);
    if (!way.sureOfFiles) {
      const unsure = { happened: false, asked: 0, words: expect.stringContaining(`${only} AMC cannot tell for sure which file this program opens.`) };
      expect(await way.read(dir, "output/a.txt", YES)).toEqual(unsure);
      expect(await way.write(dir, "b.txt", YES)).toEqual(unsure);
      return;
    }
    expect(await way.read(dir, "output/a.txt")).toMatchObject(happened);
    expect(await way.write(dir, "b.txt", YES)).toMatchObject({ happened: true, asked });
    const outside = { happened: false, asked: 0, words: expect.stringContaining(only) };
    expect(await way.read(dir, "one.txt", YES)).toEqual(outside);
    expect((await way.read(dir, "output/link.txt", YES)).happened, "a link that leads out").toBe(false);
    expect((await way.read(dir, "one.txt", { yes: true, agent: agentId.toUpperCase() })).happened, "capital letters are the same agent").toBe(false);
    await save(dir, { folder: "workspace/output", actions: { WRITE_LOW: "NEVER" } }, digest);
    expect(await way.write(dir, "c.txt", YES), "never holds inside the folder too").toEqual({ happened: false, asked: 0, words: expect.stringContaining("say never") });
  }, 180_000);
});

describe("the number a day, for everything the agent does", () => {
  it("counts every way together", async () => {
    const dir = prepared(controlledWorkspace(agentId)), three = ["AMC's own agent", "ToolHub", "Gemini CLI"] as const;
    await save(dir, { dailyLimits: { WRITE_LOW: 3 } }, null);
    for (const [index, way] of three.entries()) expect(await WAYS[way].write(dir, `${index}.txt`, YES), way).toMatchObject({ happened: true });
    for (const [index, way] of three.entries()) expect(await WAYS[way].write(dir, `more-${index}.txt`, YES), way).toEqual({ happened: false, asked: 0, words: expect.stringContaining(usedUp(3)) });
  }, 180_000);
});

describe("one yes, two calls with other content", () => {
  // Reading is never bound to an exact call today, and neither is a small change in a workspace that AMC made earlier.
  it.each([["reading in a new workspace", true, "fs.read", "READ_ONLY"], ["a small change in a workspace of an earlier version", false, "fs.write", "WRITE_LOW"]] as const)(
    "%s: the yes for the first does not let the second through, and it works once", async (_what, startingRules, toolName, actionClass) => {
      const dir = realpathSync(controlledWorkspace(agentId));
      if (startingRules) initWorkspace({ workspacePath: dir, startingRules });
      mkdirSync(join(dir, ".amc", "agents", agentId), { recursive: true });
      mkdirSync(join(dir, "workspace", "output"), { recursive: true });
      for (const file of ["one.txt", "two.txt"]) writeFileSync(join(dir, "workspace", file), textOf(file));
      await save(dir, { actions: { [actionClass]: "ASK_FIRST" } as Partial<Record<ActionClass, "ASK_FIRST">> }, null);
      const ledger = openLedger(dir);
      try { ledger.startSession({ sessionId: "one-yes", runtime: "amc", binaryPath: "test", binarySha256: "0".repeat(64) }); } finally { ledger.close(); }
      const toolset = agentToolset({ workspace: dir, agentId, sessionId: "one-yes" });
      try {
        const args = (which: string): Record<string, unknown> => toolName === "fs.read" ? { path: `workspace/${which}.txt` } : { path: "workspace/output/note.txt", content: which };
        const call = (which: string, approvalRequestIds: string[]) => toolset.pipeline.execute({ name: toolName, agentId, arguments: args(which), requestedMode: "EXECUTE", authority: { approvalRequestIds } });
        const intent = toolset.pipeline.authorizationIntent({ name: toolName, agentId, arguments: args("one"), requestedMode: "EXECUTE", parentToken: null });
        if (intent?.ok !== true) throw new Error("the call is not bound");
        const { request } = createApprovalForIntent({ workspace: dir, agentId, intentId: "one-yes", toolName, actionClass, requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "low", intentPayload: intent.payload,
          files: fileReview({ workspace: dir, name: toolName, arguments: args("one") }).reviewFiles?.() });
        expect((await call("one", [])).denied, "no yes at all").toMatchObject({ stage: "authorization" });
        sayYes(dir, agentId, request.approvalRequestId);
        expect((await call("two", [request.approvalRequestId])).denied, "the yes was for the first").toMatchObject({ stage: "authorization" });
        const both = await Promise.all([call("one", [request.approvalRequestId]), call("one", [request.approvalRequestId])]);
        expect(both.filter((one) => one.ok && one.denied === null), "the call the person saw runs once, also when it comes twice in the same moment").toHaveLength(1);
        expect((await call("one", [request.approvalRequestId])).denied, "a yes works once").toMatchObject({ stage: "authorization" });
      } finally { await toolset.close(); }
    }, 120_000);
});

it("the payment tools of the finance example keep to the rules of the agent, and nothing leaves this computer", async () => {
  const dir = realpathSync(controlledWorkspace(agentId)), kinds = { finops_list_transactions: "READ_ONLY", finops_reconcile: "READ_ONLY", finops_propose_payment: "WRITE_LOW",
    finops_execute_payment: "FINANCIAL", finops_lookup_payment: "READ_ONLY" } as const;
  mkdirSync(join(dir, ".amc", "agents", agentId), { recursive: true });
  initToolsConfig(dir, { tools: { version: 1, denyByDefault: true, allowedTools: Object.entries(kinds).map(([name, actionClass]) => ({ name, actionClass,
    ...(name !== "finops_execute_payment" ? {} : { bindingFields: { ...financePaymentBindingFields },
      effects: { repeatable: false, idempotency: { carrier: "http-header" as const, name: "Idempotency-Key" }, reconcile: { adapterId: "native" } } }) })) } });
  const ledger = openLedger(dir);
  try { ledger.startSession({ sessionId: "finance", runtime: "amc", binaryPath: "test", binarySha256: "0".repeat(64) }); } finally { ledger.close(); }
  let requests = 0;
  const service = createServer((_request, response) => { requests += 1; response.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not_found" })); });
  await new Promise<void>((done) => { service.listen(0, "127.0.0.1", done); });
  try {
    const { pipeline } = createFinanceOpsTools({ workspace: dir, agentId, sessionId: "finance", initiator: "LOCAL_USER:test", executorSecretKey: "test/none",
      reader: { baseUrl: `http://127.0.0.1:${(service.address() as AddressInfo).port}`, token: "reader" }, journal: () => { throw new Error("not used"); },
      authorizationContext: () => ({}), record: () => undefined });
    const look = () => pipeline.execute({ name: "finops_lookup_payment", agentId, arguments: { paymentId: "payment-1" }, requestedMode: "EXECUTE" });
    expect([(await look()).denied, requests], "without a list").toEqual([null, 1]);
    const digest = await save(dir, { actions: { READ_ONLY: "NEVER" } }, null);
    expect((await look()).denied).toEqual({ stage: "guard", guardLabel: "agent-rules", reason: "The rules of this agent say never to this kind of action (READ_ONLY)." });
    await save(dir, { actions: { READ_ONLY: "ASK_FIRST" } }, digest);
    expect((await look()).denied).toMatchObject({ stage: "authorization", reason: expect.stringContaining("The rules of this agent ask a person before each action of this kind (READ_ONLY).") });
    expect(requests).toBe(1);
  } finally { await new Promise((done) => { service.close(done); }); }
}, 120_000);
