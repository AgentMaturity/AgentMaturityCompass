import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("./menu.js", import.meta.url), "utf8");
const origin = "http://127.0.0.1:45512";
const waiting = { person:{username:"owner"}, sources:{projects:"ok", approvals:"ok", memory:"ok", evidence:"ok"},
  items:[{you:"decide",agentName:"Drafts"}, {you:"decide",stopped:true}, {you:"decided"}] };
const now = {complete:true, unknownEnds:0, tasks:[{state:"running",alive:true,agentId:"a"}],
  actions:[{state:"started",agentId:"a"}]};
const kill = {active:true,unverifiable:0,kills:[{signature:"unsigned",scope:{kind:"workspace",id:"workspace"},mode:"stop_all"}]};
async function run(data, stop = null, actual = origin) {
  const calls = [];
  const result = await runInNewContext(source + "\ndesktopMenu(origin,stop)", {
    origin,stop,location:{origin:actual},AbortSignal,fetch:async (url,options) => {
      assert.equal(options.redirect,"error");
      calls.push({url,...options});
      const name = url.split("/").pop().split("?")[0];
      return {ok:true,status:options.method === "POST" ? 201 : 200,
        json:async () => name === "me" ? data.me ?? {username:"owner",roles:["OWNER"],nativeCsrfToken:"present"} : {ok:true,data:data[name]}};
    }
  });
  return {calls,result};
}
test("only decisions I can make and distinct working agents count",async () => {
  const {result} = await run({waiting,now,"kill-switch":kill});
  assert.equal(result.count,1);
  assert.equal(result.working,1);
  assert.equal(result.stopped,false);
  assert.equal(result.rows[0],"Drafts");
});
test("incomplete, expired and unknown information clears numbers",async () => {
  for (const patch of [{truncated:true},{person:null},{sources:{memory:"partly"}},{items:[{you:"decide",expiresTs:1}]}]) {
    const {result} = await run({waiting:{...waiting,...patch},now:{...now,unknownEnds:1}});
    assert.equal(result.count,null);
    assert.equal(result.working,null);
  }
  assert.equal((await run({waiting:{...waiting,items:[]}})).result.count,0);
});
test("only a verified workspace stop is global",async () => {
  const signed = {...kill.kills[0],signature:"present"};
  for (const [item,expected] of [[signed,true],[{...signed,scope:{kind:"agent",id:"a"}},false],[{...signed,mode:"stop_new_effects"},false]]) {
    assert.equal((await run({"kill-switch":{...kill,kills:[item]}})).result.stopped,expected);
  }
});
test("stop uses one owner request, never follows redirects and never crosses origins",async () => {
  const {calls,result} = await run({},"Check the records");
  assert.equal(result,201);
  assert.equal(calls.length,2);
  assert.equal(calls[1].url,"/api/v1/runtime/kill-switch");
  assert.deepEqual(JSON.parse(calls[1].body),{scope:{kind:"workspace",id:"workspace"},mode:"stop_all",reason:"Check the records"});
  assert.equal((await run({}, "Stop", "https://example.com")).calls.length,0);
});
test("a chat without an account reads only its own chats and never posts a stop",async () => {
  const limited = {me:{thisComputer:true,account:false,roles:["OPERATOR"],username:"this-computer"},"native-tasks":{tasks:[]}};
  const poll = await run(limited);
  assert.deepEqual({...poll.result,rows:[...poll.result.rows]},{count:0,rows:[],stopped:false,limited:true,working:0});
  assert.deepEqual(poll.calls.map(call => [call.url,call.method]),[["/auth/me",undefined],["/api/v1/native-tasks?agentId=default",undefined]]);
  const chat = state => ({agentId:"default",state});
  const see = async (tasks,me = {}) => (await run({me:{...limited.me,...me},"native-tasks":{tasks}})).result;
  assert.equal((await see([chat("running"),chat("idle"),chat("closed")])).working,1);
  // Where an owner exists, this sign-in cannot know what waits for the owner.
  assert.equal((await see([],{account:true})).count,null);
  assert.equal((await see([],{account:undefined})).count,null);
  for (const odd of [null,"text",[null],[chat("new-state")],[{agentId:"other",state:"idle"}]]) assert.equal((await see(odd)).working,null);
  assert.equal((await run({me:limited.me})).result.working,null);
  const stop = await run(limited,"Check the records");
  assert.equal(stop.result,403);
  assert.equal(stop.calls.length,1);
});
test("a stop requires an owner role list and a session proof",async () => {
  for (const me of [{roles:["OPERATOR"],nativeCsrfToken:"present"},{roles:["OWNER"]},{roles:["OWNER"],nativeCsrfToken:""},
      {roles:"OWNER",nativeCsrfToken:"present"},{roles:["OWNER"],nativeCsrfToken:true}]) {
    const {calls,result} = await run({me},"Check the records");
    assert.equal(calls.length,1);
    assert.equal(result,403);
  }
});
test("only the current person's complete report supplies a badge",async () => {
  for (const patch of [{person:{username:"someone-else"}},{items:[{you:"unknown"}]},
      {items:[{you:"unexpected"}]},{items:[{you:"decide",expiresTs:"later"}]}]) {
    const {result} = await run({waiting:{...waiting,...patch}});
    assert.equal(result.count,null);
    assert.equal(result.rows.length,0);
  }
});
