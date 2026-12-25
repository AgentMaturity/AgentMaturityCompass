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
      const name = url.split("/").pop().split("?")[0], agent = new URLSearchParams(url.split("?")[1]).get("agentId");
      if (name === "me" && data.me === 401) return {ok:false,status:401};
      if (data.lists && name === "native-tasks") return {ok:agent in data.lists,status:200,json:async () => ({ok:true,data:{tasks:data.lists[agent]}})};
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
test("the menu names a step in plain words",async () => {
  const rows = async toolName => (await run({waiting:{...waiting,items:[{you:"decide",kind:"call",agentName:"Drafts",toolName}]}})).result.rows[0];
  assert.deepEqual([await rows("fs.write"),await rows("bash"),await rows("mcp_letters"),await rows("toString"),await rows()],
    ["Drafts · Save a file","Drafts · Run a command","Drafts · mcp_letters","Drafts · toString","Drafts · Review an action"]);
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
  assert.deepEqual(JSON.parse(JSON.stringify(poll.result)),{count:0,rows:[],stopped:false,limited:true,working:0,busy:0,who:"this-computer",agents:[],asked:[]});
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

// What macOS tells a person: desktopNews compares two readings and gives the notices, or nothing.
const chat = (taskId,state,more = {}) => ({agentId:"default",taskId,state,title:"The words of my first question",turnEndReason:null,...more});
const ME = {username:"owner",roles:["OWNER"],nativeCsrfToken:"present"};
const AWAY = {ready:"away",needs:true,names:false,front:false};
// The list says of no chat at rest how it ended, as AMC does. `ends` is what the one chat says; without it that chat cannot be read.
async function news({lists = {},ends = "complete",status = {},before = null,want = {},at = "/console/home?x=1",current = null,request = false}) {
  const calls = [];
  const result = await runInNewContext(source + "\ndesktopNews(origin,status,before,want)", {
    origin,status:{who:"owner",agents:["default"],asked:[],...status},before,want:{...AWAY,at:origin + at,first:true,...want},URL,AbortSignal,location:{origin},
    document:{querySelector:name => name === ".c-request" ? request || null : current && {dataset:{val:current}}},
    fetch:async (url,options) => {
      calls.push(url);
      const agent = new URLSearchParams(url.split("?")[1]).get("agentId"), one = /native-tasks\/([^?]+)/.exec(url)?.[1];
      if (one) return {ok:ends !== undefined && lists[agent].some(t => t.taskId === one),json:async () => ({ok:true,data:{task:{taskId:one,turnEndReason:ends}}})};
      return {ok:agent in lists,json:async () => ({ok:true,data:{tasks:lists[agent]}})};
    }
  });
  return {...JSON.parse(JSON.stringify(result)),calls};
}
test("an answer is told once, and never at the first reading",async () => {
  const began = Date.now();
  const first = await news({lists:{default:[chat("chat-one","running"),chat("chat-two","idle")]}});
  assert.deepEqual(first.news,[]);
  const since = first.seen.busy[0].since;
  assert.ok(since >= began && since <= Date.now());
  assert.deepEqual(first.seen,{who:"owner",busy:[{id:"chat-one",agent:"default",answers:true,since,told:0}],asked:[],held:0});
  const done = {lists:{default:[chat("chat-one","idle"),chat("chat-two","idle")]},status:{agents:[]}};
  const second = await news({...done,before:first.seen});
  assert.deepEqual(second.news,[{id:"chat-one",page:"chat?chat=chat-one",title:"",text:"Your answer is ready."}]);
  assert.deepEqual((await news({...done,before:second.seen})).news,[]);
  // Nobody works and nobody worked, so AMC reads no list at all.
  assert.deepEqual((await news({...done,before:second.seen})).calls,[]);
  // Another person signed in.
  assert.deepEqual((await news({...done,before:{...first.seen,who:"someone-else"}})).news,[]);
  for (const list of [null,[null],[{agentId:"other",taskId:"chat-one",state:"idle"}],[chat("chat-one","new-state")]]) {
    const odd = await news({lists:{default:list},before:first.seen});
    assert.deepEqual([odd.news,odd.seen.busy],[[],first.seen.busy]);
  }
});
test("an answer that broke off is told as that, and one that the person stopped is not",async () => {
  const before = {who:"owner",busy:[{id:"chat-one",agent:"default",answers:true}],asked:[]};
  const after = async (state,ends) => (await news({before,ends,lists:{default:[chat("chat-one",state)]}})).news.map(one => one.text);
  assert.deepEqual(await after("failed","error"),["Your AI stopped before the answer was ready."]);
  assert.deepEqual(await after("idle","cancelled"),[]);
  assert.deepEqual(await after("idle","max_turns"),["Your AI stopped before the answer was ready."]);
  assert.deepEqual(await after("idle",null),["Your AI stopped writing. Open the chat to see how far it got."]);
  // Work that goes on after the person left ends as closed. A chat that was only being closed or checked tells nothing.
  assert.deepEqual(await after("closed","complete"),["Your answer is ready."]);
  assert.deepEqual(await after("closed","cancelled"),[]);
  const step = async (from,state) => news({before:from,lists:{default:[chat("chat-one",state)]}});
  const checked = await step({...before,busy:[]},"verifying");
  assert.deepEqual([checked.seen.busy[0].answers,(await step(checked.seen,"closed")).news],[false,[]]);
  const releasing = await step((await step({...before,busy:[]},"running")).seen,"releasing");
  assert.equal((await step(releasing.seen,"closed")).news.length,1);
  assert.deepEqual((await news({before,lists:{default:[]}})).news,[]);
});
test("the choices decide: never, only while I am away, always, and not for the chat in view",async () => {
  const before = {who:"owner",busy:[{id:"chat-one",agent:"default",answers:true}],asked:[]}, lists = {default:[chat("chat-one","idle")]};
  const count = async (want,more = {}) => (await news({before,lists,want,...more})).news.length;
  assert.equal(await count({ready:"never"}),0);
  assert.equal(await count({ready:"away",front:true}),0);
  assert.equal(await count({ready:"always",front:true}),1);
  assert.equal(await count({ready:"always",front:true},{at:"/console/chat?chat=chat-one"}),0);
  assert.equal(await count({ready:"always",front:true},{at:"/console/chat",current:"chat-one"}),0);
  assert.equal(await count({ready:"always",front:true},{at:"/console/chat?chat=chat-two"}),1);
  assert.equal(await count({ready:"always",front:false},{at:"/console/chat?chat=chat-one"}),1);
  // Two windows: the page of the one in front counts, and the first one cannot speak for it.
  assert.equal(await count({ready:"always",front:true,first:false},{at:"/console/chat?chat=chat-one",current:"chat-two"}),0);
  assert.equal(await count({ready:"always",front:true,first:false},{at:"/console/chat",current:"chat-one"}),1);
  assert.equal(await count({ready:"always",front:true,at:""},{current:"chat-one"}),1);
  assert.equal(await count({ready:"always",front:true,at:"http://127.0.0.1:1/console/chat?chat=chat-one"}),1);
});
test("a request is told once with its minutes, and three new things make one notice",async () => {
  const before = {who:"owner",busy:[],asked:["old"]}, ask = (id,more = {}) => ({id,name:"Drafts",call:true,...more});
  const one = await news({before,status:{agents:[],asked:[ask("old"),ask("new",{minutes:9})]}});
  assert.deepEqual(one.news,[{id:"needs-new",page:"approvals",title:"",text:"An agent asks you something. 9 minutes left."}]);
  assert.deepEqual(one.seen.asked,["old","new"]);
  assert.deepEqual((await news({before:one.seen,status:{asked:[ask("new")]}})).news,[]);
  const text = async (asked,want) => (await news({before,status:{agents:[],asked},want})).news.map(one => one.text);
  assert.deepEqual(await text([ask("new",{minutes:1})]),["An agent asks you something. 1 minute left."]);
  assert.deepEqual(await text([ask("new",{call:false})]),["Something waits for your yes."]);
  assert.deepEqual(await text([ask("new")],{needs:false}),[]);
  assert.deepEqual(await text([ask("a"),ask("b"),ask("c")]),["3 things need you."]);
  // On the pages that show the request there is nothing to tell.
  assert.equal((await news({before,status:{agents:[],asked:[ask("new")]},want:{front:true},at:"/console/approvals"})).news.length,0);
  assert.equal((await news({before,status:{agents:[],asked:[ask("new")]},want:{front:true}})).news.length,1);
  // A chat shows its own requests only, so one of another chat is told.
  const request = async more => (await news({before,status:{agents:[],asked:[ask("new")]},want:{front:true},at:"/console/chat?chat=chat-one",...more})).news.length;
  assert.deepEqual([await request({request:true}),await request({}),await request({request:true,want:{front:true,first:false}})],[0,1,1]);
  // AMC could not check: it keeps what it knew and tells nothing.
  assert.deepEqual((await news({before,status:{agents:[],asked:null}})).seen.asked,["old"]);
  const busy = ["chat-one","chat-two","chat-three"].map(id => ({id,agent:"default",answers:true}));
  const three = await news({before:{...before,busy},lists:{default:busy.map(({id}) => chat(id,"idle"))}});
  assert.deepEqual(three.news.map(one => [one.id,one.page,one.text]),[["many","chat?chat=chat-one","3 answers are ready."]]);
  const broken = await news({before:{...before,busy},ends:"error",lists:{default:busy.map(({id}) => chat(id,"idle"))}});
  assert.deepEqual(broken.news.map(one => one.text),["3 chats are done."]);
  const both = await news({before:{...before,busy},status:{asked:[ask("new")]},lists:{default:busy.map(({id}) => chat(id,"idle"))}});
  assert.deepEqual(both.news.map(one => [one.id,one.page,one.text]),[["many","approvals","4 things wait for you."]]);
});
test("a name stands in a notice only when the person chose it, and never the words of a question",async () => {
  const before = {who:"owner",busy:[{id:"chat-one",agent:"drafts",answers:true}],asked:[]};
  const more = {before,status:{agents:[],asked:[{id:"new",name:"Drafts",call:true}]},lists:{drafts:[chat("chat-one","idle",{agentId:"drafts"})]}};
  const quiet = await news(more);
  assert.ok(!JSON.stringify(quiet).includes("first question") && !JSON.stringify(quiet).includes("Drafts"));
  const named = await news({...more,want:{names:true}});
  assert.deepEqual(named.news.map(one => one.title),["Drafts","A chat"]);
  const given = named => news({...more,want:{names:true},lists:{drafts:[chat("chat-one","idle",{agentId:"drafts",title:"Opening hours",named})]}});
  assert.equal((await given(true)).news[1].title,"Opening hours");
  for (const no of [false,undefined,"yes",1]) assert.equal((await given(no)).news[1].title,"A chat");
  assert.equal(named.news[1].page,"chat?agent=drafts&chat=chat-one");
  const odd = await news({...more,want:{names:true},lists:{drafts:[chat("chat-one","idle",{agentId:"drafts",named:true,title:"a\u202Eb\n" + "x".repeat(90)})]}});
  assert.equal(odd.news[1].title,"ab" + "x".repeat(58));
});
test("the menu reading says which agents of mine work and what waits, for the notices",async () => {
  const item = {id:"r-1",kind:"call",you:"decide",agentName:"Drafts",expiresTs:Date.now() + 9 * 60000 - 500};
  const tasks = [{state:"running",alive:true,agentId:"a",mine:true},{state:"running",alive:true,agentId:"b",mine:false},{state:"idle",agentId:"c",mine:true}];
  const {result} = await run({waiting:{...waiting,items:[item,{id:"r-2",kind:"memory",you:"decided"}]},now:{...now,tasks},lists:{a:[{agentId:"a",state:"running"}]}});
  assert.deepEqual(JSON.parse(JSON.stringify([result.who,result.agents,result.asked])),["owner",["a"],[{id:"r-1",name:"Drafts",call:true,minutes:9}]]);
  const blind = (await run({waiting:{...waiting,truncated:true}})).result;
  assert.deepEqual([blind.asked,blind.agents.length],[null,0]);
});

test("the Mac stays awake for each chat of mine that is being answered, also while the menu cannot count",async () => {
  const task = (agentId,state,more = {}) => ({agentId,state,mine:true,alive:state === "running" ? true : "unknown",...more});
  const see = async (tasks,lists,actions = []) => { const {result} = await run({now:{...now,tasks,actions},lists}); return [result.busy,result.working,[...result.agents]]; };
  const at = (agentId,...states) => ({[agentId]:states.map(state => ({agentId,state}))});
  // It waits for a yes. One step takes longer than a minute. The list of my chats says so, and the menu counts it.
  assert.deepEqual(await see([task("a","running")],at("a","running"),[{agentId:"a",state:"requested"}]),[1,1,["a"]]);
  assert.deepEqual(await see([task("a","unknown")],at("a","running","idle")),[1,1,["a"]]);
  assert.deepEqual(await see([task("a","unknown"),task("b","running",{mine:false})],at("a","running")),[2,2,["a"]]);
  // A step of an agent that has no chat at work, a chat of somebody else, and an agent that AMC only watches stay unknown.
  assert.deepEqual(await see([task("a","unknown")],at("a","idle"),[{agentId:"b",state:"requested"}]),[0,null,[]]);
  assert.deepEqual(await see([task("a","unknown",{mine:false})],at("a","running")),[0,null,[]]);
  assert.deepEqual(await see([task("a","running"),{agentId:"w",state:"watched",mine:false,alive:"unknown"}],at("a","running")),[1,null,["a"]]);
  // An open chat at rest looks unknown there. An agent that runs outside a chat, as one from a terminal, counts too.
  assert.deepEqual(await see([task("a","unknown")],at("a","idle")),[0,null,[]]);
  assert.deepEqual(await see([task("a","running",{mine:false})],{}),[1,1,[]]);
  // Nobody could say it.
  assert.deepEqual(await see([task("a","running")],{},[{agentId:"a",state:"requested"}]),[null,null,["a"]]);
  assert.deepEqual(await see([task("a","unknown")],{}),[null,null,[]]);
});
test("a sign-in that ended is not the same as an AMC that does not answer",async () => {
  assert.equal((await run({me:401})).result.signedOut,true);
  assert.equal((await run({me:401},"Check the records")).result,401);
});

async function fill({typed = "",from = 0,at = "/console/chat?chat=new",words = "marked words"} = {}) {
  const events = [], address = new URL(at,origin);
  let beats = 0;
  const box = {value:typed,defaultValue:"start",focus:() => events.push("focus"),dispatchEvent:event => events.push([event.type,event.bubbles,box.value])};
  // Any call of fetch would end the test: the words are only put in, never sent.
  const result = await runInNewContext(source + "\ndesktopFill(origin,words)", {origin,words,Event,
    location:{origin:address.origin,pathname:address.pathname,search:address.search},
    setTimeout:done => { beats++; done(); }, document:{getElementById:id => id === "c-in" && beats >= from ? box : null}});
  return {result,events,box,beats};
}
test("words from another program stand once in the field of a new chat, after what stands there, and nothing is sent",async () => {
  const empty = await fill({from:3});
  assert.equal(empty.result,true);
  assert.equal(empty.beats,3);
  assert.deepEqual(empty.events,[["input",true,"marked words"],"focus"]);
  assert.equal(empty.box.defaultValue,"");
  assert.equal((await fill({typed:"mine \n"})).box.value,"mine\n\nmarked words");
});
test("without a field AMC gives up after 15 seconds, and it writes on no other page",async () => {
  const none = await fill({from:Infinity});
  assert.deepEqual([none.result,none.beats,none.events],[false,150,[]]);
  for (const at of ["/console/home?chat=new","/console/chat?chat=chat-one","/console/chat?chat=new&start=1","http://127.0.0.1:1/console/chat?chat=new"])
    assert.deepEqual([(await fill({at})).result,(await fill({at})).events],[false,[]]);
});
