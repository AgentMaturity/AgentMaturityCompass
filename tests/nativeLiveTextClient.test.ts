import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { LiveTextNotice } from "../src/acp/acpLiveText.js";
import { AMCNativeClient, AMCNativeProtocolError, type AMCNativeClientOptions } from "../src/sdk/nativeAgentClient.js";
import { bindStudioTurn } from "../src/sdk/nativeSdkLaunch.js";

/** The client side of live words (amc-live-text-v1), against a scripted ACP peer: only Studio asks for them. */
const peer = String.raw`
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const send = value => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...value}) + '\n');
const live = params => send({method:'_amc/session/live_text',params});
createInterface({input:process.stdin}).on('line', line => {
  const frame = JSON.parse(line), sessionId = frame.params?.sessionId, headerEventId = 'header-1';
  appendFileSync(process.argv[2], line + '\n');
  if (frame.method === 'initialize') send({id:frame.id,result:{protocolVersion:1,agentInfo:{name:'agent-maturity-compass'},agentCapabilities:{
    promptCapabilities:{image:false,audio:false},_meta:{'dev.agentmaturity.amc':{executionApi:1}}}}});
  else if (frame.method === 'session/new') send({id:frame.id,result:{sessionId:'live-session'}});
  else if (frame.method === 'session/prompt') {
    live({sessionId,headerEventId,text:'Two '});
    live({sessionId,headerEventId,words:'not in the agreed form'});
    live({sessionId,headerEventId,text:'words.'});
    send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Two words.'}}}});
    live({sessionId,headerEventId,end:{truncated:false}});
    send({id:frame.id,result:{stopReason:'end_turn'}});
  }
});
`;

const clients: AMCNativeClient[] = [], roots: string[] = [];
async function start(bind = (options: AMCNativeClientOptions) => options) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-live-client-"))); roots.push(root);
  const path = join(root, "peer.mjs"), capture = join(root, "capture.jsonl");
  writeFileSync(path, peer); writeFileSync(capture, "");
  const client = await AMCNativeClient.start(bind({ workspace: root, provider: "stub", command: [process.execPath, path, capture], timeoutMs: 10_000 }));
  clients.push(client);
  const asked = (JSON.parse(readFileSync(capture, "utf8").split("\n")[0]!) as { params: { clientCapabilities: { _meta: Record<string, Record<string, unknown>> } } })
    .params.clientCapabilities._meta["dev.agentmaturity.amc"]!;
  return { client, asked, session: await client.newSession() };
}
afterEach(async () => {
  try { for (const client of clients.splice(0)) await client.close(); }
  finally { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); }
});

describe("live words at the client", () => {
  it("reach Studio in order; a notice in another form is left out", async () => {
    const notices: LiveTextNotice[] = [], id = { sessionId: "live-session", headerEventId: "header-1" };
    const { asked, session } = await start(options => bindStudioTurn(options, { onLiveText: notice => notices.push(notice) }));
    expect(asked.liveText).toBe("amc-live-text-v1");
    expect((await session.prompt("hello").result).text).toBe("Two words.");
    expect(notices).toEqual([{ ...id, text: "Two " }, { ...id, text: "words." }, { ...id, end: { truncated: false } }]);
  });

  it("cannot end the answer when showing them fails", async () => {
    const { client, session } = await start(options => bindStudioTurn(options, { onLiveText: () => { throw new Error("the display broke"); } }));
    expect((await session.prompt("hello").result).text).toBe("Two words.");
    expect(client.state).toBe("open");
  });

  it("are not asked for by any other client, and then they break the protocol", async () => {
    const { client, asked, session } = await start();
    expect(asked).not.toHaveProperty("liveText");
    await expect(session.prompt("hello").result).rejects.toBeInstanceOf(AMCNativeProtocolError);
    expect(client.state).toBe("failed");
  });
});
