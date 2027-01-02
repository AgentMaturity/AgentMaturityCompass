/**
 * A turn waiting on a person is not killed by the client's clock (Studio, SDK): a scripted ACP peer stands in for the
 * runtime, the clock is a short injected `timeoutMs`, and the person wait is the runtime's `_amc/session/person_wait`
 * notice. Transport and lifecycle only: no history, provider or signed approval is exercised here.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { AMCNativeClient, AMCNativeUnresponsiveError, type AMCNativeClientOptions } from "../src/sdk/nativeAgentClient.js";
import { bindStudioTurn } from "../src/sdk/nativeSdkLaunch.js";

const TIMEOUT_MS = 400; // the client's clock; heartbeat 100 ms, so three missed notices are 300 ms
const peerSource = String.raw`
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const [mode, capture, waitMs] = process.argv.slice(2);
const record = value => appendFileSync(capture, JSON.stringify(value) + '\n');
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const update = (sessionId, update) => send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update}});
const notice = (sessionId, wait) => send({jsonrpc:'2.0',method:'_amc/session/person_wait',params:{sessionId,wait}});
const wait = mode === 'liar-expired' ? {kind:'approval',approvalRequestId:'invented-not-in-any-store',expiresTs:Date.now() - 3600000}
  : {kind:'approval',approvalRequestId:'apprreq_fixture',expiresTs:Date.now() + 3600000};
const advertise = mode !== 'liar-unnegotiated';
let beatMs = 0, steer;
const lines = createInterface({input:process.stdin});
lines.on('line', line => {
  const frame = JSON.parse(line); record(frame);
  const id = frame.params?.sessionId;
  if (frame.method === 'initialize') {
    beatMs = frame.params.clientCapabilities._meta['dev.agentmaturity.amc'].personWaits.heartbeatMs;
    send({jsonrpc:'2.0',id:frame.id,result:{protocolVersion:1,agentInfo:{name:'agent-maturity-compass'},agentCapabilities:{loadSession:true,
      promptCapabilities:{image:false,audio:false},_meta:{'dev.agentmaturity.amc':{executionApi:1,steerTurn:true,steerPromptId:true,...(advertise ? {personWaits:'amc-person-wait-v1'} : {})}}}}});
  } else if (frame.method === 'session/new') send({jsonrpc:'2.0',id:frame.id,result:{sessionId:'wait-session'}});
  else if (frame.method === '_amc/session/steer') steer = frame;
  else if (frame.method === 'session/prompt') {
    if (mode === 'work-hang') return;
    update(id, {sessionUpdate:'tool_call',toolCallId:'call-1',title:'fs.write',status:'pending'});
    notice(id, wait);
    if (mode === 'wait-hang') return; // one notice, then nothing: a runtime that stopped answering
    if (mode === 'malformed') { const beat = setInterval(() => send({jsonrpc:'2.0',method:'_amc/session/person_wait',params:{sessionId:id,wait:{kind:'approval'}}}), beatMs); return; }
    const beat = setInterval(() => notice(id, wait), beatMs);
    setTimeout(() => {
      clearInterval(beat); notice(id, null);
      if (steer) send({jsonrpc:'2.0',id:steer.id,result:{status:'consumed',turn:1,requestEventId:'request-2'}});
      update(id, {sessionUpdate:'tool_call_update',toolCallId:'call-1',status:'completed'});
      update(id, {sessionUpdate:'agent_message_chunk',content:{type:'text',text:'written'}});
      send({jsonrpc:'2.0',id:frame.id,result:{stopReason:'end_turn'}});
    }, Number(waitMs));
  }
});
`;

const clients: AMCNativeClient[] = [], roots: string[] = [];
async function start(mode: string, waitMs = 0, bind = (options: AMCNativeClientOptions) => options) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-person-wait-"))); roots.push(root);
  const path = join(root, "peer.mjs"), capture = join(root, "capture.jsonl");
  writeFileSync(path, peerSource); writeFileSync(capture, "");
  const client = await AMCNativeClient.start(bind({ workspace: root, provider: "stub", command: [process.execPath, path, mode, capture, String(waitMs)], timeoutMs: TIMEOUT_MS }));
  clients.push(client);
  const session = await client.newSession();
  return { client, session, requests: () => readFileSync(capture, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as { method?: string; params?: Record<string, unknown> }) };
}
afterEach(async () => {
  try { for (const client of clients.splice(0)) await client.close(); }
  finally { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); }
});

describe("a turn waiting on a person", () => {
  test("the client opts in with its heartbeat at initialize", async () => {
    const { requests } = await start("wait-grant", 0);
    expect(requests()[0]!.params!.clientCapabilities).toEqual({ _meta: { "dev.agentmaturity.amc": {
      currentPlanUpdates: "amc-current-plan-v1", steerPromptId: true, personWaits: { format: "amc-person-wait-v1", heartbeatMs: 100 } } } });
  });

  test("survives a wait of several times the clock, then the granted tool runs and the turn finishes", async () => {
    const { client, session } = await start("wait-grant", TIMEOUT_MS * 4);
    const result = await session.prompt("write the file").result;
    expect(result.text).toBe("written");
    expect(result.updates.map(update => update.update.sessionUpdate)).toEqual(["tool_call", "tool_call_update", "agent_message_chunk"]);
    expect(client.state).toBe("open");
    expect(client.processClosed).toBe(false);
  });

  test("a steer sent during the wait is answered after it, past the clock, and kills nothing", async () => {
    const { client, session } = await start("wait-grant", TIMEOUT_MS * 3);
    const turn = session.prompt("write the file");
    await new Promise(resolve => setTimeout(resolve, 50));
    await expect(turn.steer("use the staging folder")).resolves.toEqual({ status: "consumed", turn: 1, requestEventId: "request-2" });
    await expect(turn.result).resolves.toMatchObject({ text: "written" });
    expect(client.state).toBe("open");
  });

  test("a runtime that stops confirming its wait is stopped as unresponsive, with that reason", async () => {
    const { client, session } = await start("wait-hang");
    const error = await session.prompt("write the file").result.catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(AMCNativeUnresponsiveError);
    expect(error).toMatchObject({ during: "person-wait", limitMs: 300,
      message: "The native runtime stopped confirming its wait on a person (no notice for 1 second), so the client stopped it as unresponsive." });
    expect(client.state).toBe("failed");
  });

  test("a turn that works past the clock without waiting on anyone is still stopped", async () => {
    const { session } = await start("work-hang");
    const error = await session.prompt("write the file").result.catch((failure: unknown) => failure);
    expect(error).toMatchObject({ name: "AMCNativeUnresponsiveError", during: "work", limitMs: TIMEOUT_MS });
  });

  test("Studio gives the answer its own, longer time; every other request keeps the client's clock", async () => {
    const longer = TIMEOUT_MS * 3, bind = (options: AMCNativeClientOptions) => bindStudioTurn(options, { turnTimeoutMs: longer });
    const { session } = await start("work-hang", 0, bind);
    const asked = performance.now(), error = await session.prompt("write a long text").result.catch((failure: unknown) => failure);
    expect(error).toMatchObject({ name: "AMCNativeUnresponsiveError", during: "work", limitMs: longer });
    expect(performance.now() - asked).toBeGreaterThan(longer - 50);
    const silent = await start("work-hang", 0, bind);
    await expect(silent.client.resumeSession("another-session")).rejects.toThrow("native request timed out: session/load");
    expect(silent.client.state).toBe("failed");
  });
});

// Review M1-1, inverted from the review's proof of concept: each of these notices kept the turn alive past its clock.
describe("a notice the client cannot trust is not a heartbeat (review M1-1)", () => {
  test("from a runtime that never agreed to send notices: the work clock stops the turn", async () => {
    // MUTATION: drop the negotiation test (this.personWaits) in nativeAgentClient and the turn waits the full fixture.
    const { session } = await start("liar-unnegotiated", TIMEOUT_MS * 6);
    const error = await session.prompt("write the file").result.catch((failure: unknown) => failure);
    expect(error).toMatchObject({ name: "AMCNativeUnresponsiveError", during: "work", limitMs: TIMEOUT_MS });
  });

  test("for an invented approval that expired an hour ago: the work clock stops the turn", async () => {
    const { session } = await start("liar-expired", TIMEOUT_MS * 6);
    const error = await session.prompt("write the file").result.catch((failure: unknown) => failure);
    expect(error).toMatchObject({ name: "AMCNativeUnresponsiveError", during: "work", limitMs: TIMEOUT_MS });
  });

  test("a malformed notice is not a protocol failure; it is ignored and the work clock stops the turn", async () => {
    const { session } = await start("malformed");
    const error = await session.prompt("write the file").result.catch((failure: unknown) => failure);
    expect(error).toMatchObject({ name: "AMCNativeUnresponsiveError", during: "work", limitMs: TIMEOUT_MS });
  });
});
