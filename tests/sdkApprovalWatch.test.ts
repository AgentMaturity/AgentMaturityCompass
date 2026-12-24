import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { denyApproval, watchApprovals, type AMCNativeClient, type WaitingQuestion } from "../src/sdk/index.js";

/** A program in the place of AMC. As `amc acp` it says that it waits for a person; as `amc approvals` it notes the call. */
const PROGRAM = String.raw`import { appendFileSync, readFileSync } from "node:fs"; import { createInterface } from "node:readline";
const [mode, log, first, ...rest] = process.argv.slice(2);
const calls = () => { try { return readFileSync(log, "utf8"); } catch { return ""; } };
if (first === "approvals") {
  appendFileSync(log, JSON.stringify(rest) + "\n");
  if (rest[0] === "list") {
    if (mode === "slow") await new Promise(done => setTimeout(done, 400));
    console.log(mode === "broken" ? "words" : JSON.stringify({ requests: mode === "answered" ? [] : [{ approvalRequestId: "apr_1", requestDigestSha256: "d", actionClass: "WRITE_LOW", riskTier: "low" }] }));
  }
} else {
  const send = value => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n");
  const sign = (sessionId, wait) => send({ method: "_amc/session/person_wait", params: { sessionId, wait } });
  createInterface({ input: process.stdin }).on("line", line => {
    const { id, method, params } = JSON.parse(line), session = params?.sessionId;
    if (method === "initialize") send({ id, result: { protocolVersion: 1, agentInfo: { name: "agent-maturity-compass" }, agentCapabilities: { loadSession: true, promptCapabilities: { image: false, audio: false },
      _meta: { "dev.agentmaturity.amc": { executionApi: 1, ...(mode === "old" ? {} : { personWaits: "amc-person-wait-v1" }) } } } } });
    else if (method === "session/new") send({ id, result: { sessionId: "s-1" } });
    else if (method === "session/prompt") {
      const wait = { kind: "approval", approvalRequestId: "apr_1", expiresTs: Date.now() + 3600000 };
      const beat = setInterval(() => sign(session, wait), 50); sign(session, wait);
      const end = setInterval(() => {
        const denied = calls().includes('["deny"');
        if (!denied && !(mode === "answered" && calls().includes("list"))) return;
        clearInterval(beat); clearInterval(end); sign(session, null);
        send({ method: "session/update", params: { sessionId: session, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: denied ? "refused" : "done" } } } });
        send({ id, result: { stopReason: "end_turn" } });
      }, 100);
    }
  });
}`;

const open: AMCNativeClient[] = [], folders: string[] = [];
afterEach(async () => { for (const client of open.splice(0)) await client.close(); for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); vi.restoreAllMocks(); });
const start = async (mode: string, onQuestion: (question: WaitingQuestion) => unknown) => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "amc-watch-"))), cli = join(folder, "program.mjs"), log = join(folder, "log");
  folders.push(folder); writeFileSync(cli, PROGRAM);
  const client = await watchApprovals({ workspace: folder, provider: "stub", command: [process.execPath, cli, mode, log], timeoutMs: 20_000 }, onQuestion);
  open.push(client);
  return { client, calls: () => readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]) };
};
const ANA = { approvalRequestId: "apr_1", username: "ana", roles: ["APPROVER"], reason: "Not today" };

describe("a program that is called when a step waits for a person", () => {
  it("is called once, although the sign is repeated, and what it returns is no yes; a no ends the step", async () => {
    const heard: WaitingQuestion[] = [];
    const { client, calls } = await start("normal", question => { heard.push(question); return true; });
    const turn = (await client.newSession()).prompt("Tidy up");
    await vi.waitFor(() => { expect(heard).toHaveLength(1); }, 10_000);
    await new Promise(done => setTimeout(done, 300)); // Six more signs.
    expect(heard).toEqual([{ sessionId: "s-1", approvalRequestId: "apr_1", expiresAt: expect.any(Date), step: { approvalRequestId: "apr_1", requestDigestSha256: "d", actionClass: "WRITE_LOW", riskTier: "low" } }]);
    expect(calls().map(call => call[0])).toEqual(["list"]);
    await denyApproval(client, ANA);
    expect((await turn.result).text).toBe("refused");
    expect(calls().at(-1)).toEqual(["deny", "apr_1", "--agent=default", "--reason=Not today", "--username=ana", "--roles=APPROVER"]);
  });

  it("refuses a yes and a no without a name, a role or a reason", async () => {
    const { client } = await start("normal", () => undefined);
    for (const missing of [{ reason: " " }, { username: "" }, { roles: [] }]) {
      await expect(denyApproval(client, { ...ANA, ...missing })).rejects.toThrow("A no needs a request ID, a reason, and the reviewer's username and roles");
      await expect(client.approve({ ...ANA, ...missing })).rejects.toThrow("An approval needs a request ID, a reason");
    }
  });

  it("calls nobody for an answered question, and nobody after the client is closed", async () => {
    const heard = vi.fn();
    expect((await (await (await start("answered", heard)).client.newSession()).prompt("Tidy up").result).text).toBe("done");
    const { client, calls } = await start("slow", heard);
    const turn = (await client.newSession()).prompt("Tidy up").result.catch(() => null);
    await vi.waitFor(() => { expect(calls()).toHaveLength(1); }, 10_000);
    await client.close(); await turn;
    await new Promise(done => setTimeout(done, 600));
    expect(heard).not.toHaveBeenCalled();
  });

  it("tells of a question also when the list cannot be read, and an error of the function ends nothing", async () => {
    const warned = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined), heard: WaitingQuestion[] = [];
    const { client } = await start("broken", question => { heard.push(question); throw new Error("secret words"); });
    const turn = (await client.newSession()).prompt("Tidy up");
    await vi.waitFor(() => { expect(warned).toHaveBeenCalled(); }, 10_000);
    expect(heard[0]).toMatchObject({ approvalRequestId: "apr_1", step: null });
    expect(JSON.stringify(warned.mock.calls)).not.toContain("secret words");
    await denyApproval(client, ANA);
    expect((await turn.result).text).toBe("refused");
  });

  it("does not start with an AMC that gives no sign, or without a function", async () => {
    await expect(start("old", () => undefined)).rejects.toThrow("This AMC does not say when it waits for a person.");
    await expect(start("normal", undefined as never)).rejects.toThrow(TypeError);
  });
});
