import { get, send, projectPath, role, enc, problem } from "./common.js";
import { stillHere } from "../self/reads.js";
import { active, taskRows } from "./facts.js";
import { read } from "../home/read.js";

export function allowed(s,p) {
  if (!p || p.agentId !== s.id || !role(s,"OWNER") || p.createdByKey !== "LOCAL_USER:" + s.me.userId)
    return "Only the owner who made the project can try examples on this computer.";
  if (!s.local) return "Try examples on the computer where AMC runs.";
  if (s.kill?.active !== false || s.freeze?.active !== false || s.kill.unverifiable !== 0)
    return "Check the stops before trying a test.";
  if (p.hold) return "This project is on hold.";
  if (p.deployedReleaseId || (p.stage !== "aspire" && !(p.stage === "activate" && p.approvedExample)))
    return "New tests work only while the job is being written.";
  return "";
}
export function choices(options, starters, p) {
  if (options?.executionBlocked || !Array.isArray(options?.providers)) return [];
  const rows = options.providers.filter(r => r.id === "stub" || r.credential?.configured || r.plan || (r.local && r.id !== "ondevice"))
    .map(r => ({ provider:r.id, connection:r.id === "stub" ? "sample" : r.local ? "local" :
      r.id === "chatgpt" ? "chatgpt" : "configured" }));
  if (starters?.onDevice) rows.push({provider:"ondevice",connection:"local",model:starters.onDevice});
  if (starters?.codex) rows.push({provider:"codex",connection:"codex",model:starters.codex});
  return p.stage === "activate" ? rows.filter(r => r.provider === "ondevice" && r.model === p.approvedExample?.model) : rows;
}

export async function evidence(api,p,t) {
  const base = { name:t.label, taskId:t.taskId, at:t.createdAt, sample:t.provider === "stub", status:"unavailable" };
  if (!t.sessionId || t.state !== "closed") return [{ ...base,status:"unfinished" }];
  const report = await send(api,projectPath(p)+"/trial/manifest",{taskId:t.taskId,sessionId:t.sessionId}).catch(() => null);
  if (report?.practiceStatus === "available" && report.practice?.checks) {
    return report.practice.checks.map(c => ({ ...base,name:c.title,request:c.request,expected:c.expectedAction || c.rule,
      reply:c.selectedAction, reason:c.explanation, status:c.reason === "missing-proof" ? "unavailable" :
        c.passed === true ? "passed" : c.passed === false ? "failed" : "unavailable" }));
  }
  const poll = await get("/api/v1/native-tasks/" + enc(t.taskId) + "?agentId=" + enc(t.agentId) + "&cursor=0").catch(() => null);
  const events = poll?.task?.sessionId === t.sessionId && poll.task.trial?.reviewDigest === t.trial.reviewDigest ? poll.events : [];
  const check = report?.replyCheck;
  return [{ ...base, status:check?.status || "unavailable", request:events?.find(e => e.kind === "user")?.text,
    reply:events?.filter(e => e.kind === "assistant").map(e => e.text).join(""),
    expected:check?.rules?.map(r => r.kind + (r.passed ? " passed" : " did not pass")).join(", "),
    reason:report?.practiceStatus === "expired" ? "The practice result expired." : "" }];
}

async function guard(api,p) {
  if (!await stillHere(api)) throw new Error();
  const s = api.state;
  const stop = await read("kill",s), freeze = await read("freeze",s);
  if (allowed({ ...s, kill:stop.kill, freeze:freeze.freeze },p)) throw Object.assign(new Error(),{status:409,code:"FREEZE_ACTIVE"});
}

async function review(_,form,api) {
  const s = api.state, p = s.detail;
  if (s.writing || allowed(s,p)) return;
  const data = new FormData(form), choice = s.choices.find(r => r.provider === data.get("ai"));
  if (!choice) return;
  const practice = data.get("practice") === "on";
  const model = choice.model || (choice.provider !== "stub" && String(data.get("model")).trim());
  if (choice.provider !== "stub" && !model) return api.toast("Type the name of the model first.");
  if (practice && choice.provider === "stub") return api.toast("Choose an AI for the practice desk.");
  const cases = practice ? [{practice:true}] : Array.from({length: p.stage === "activate" ? 1 : 6},(_,i) => {
    const include = data.get("check"+i)?.trim();
    return { example:data.get("case"+i)?.trim(), ...(include && {checks:{include}}) };
  }).filter(c => c.example);
  if (!cases.length) return api.toast("Write at least one made-up example.");
  api.set({ writing:true });
  try {
    await guard(api,p);
    const previews = [];
    for (const c of cases) {
      const body = { expectedHeadSeq:p.headSeq,clientRequestId:crypto.randomUUID(),...choice,...(model && {model}),...c };
      const preview = await send(api,projectPath(p)+"/trial/review",body);
      if (preview.agentId !== s.id || preview.projectId !== p.projectId || !preview.reviewDigest ||
        !preview.prompt || typeof preview.systemPrompt !== "string" || preview.provider !== choice.provider) throw new Error();
      previews.push({preview,body});
    }
    if (!api.me) return;
    api.draw({previews,writing:false,message:"Read every question and instruction before starting."});
  } catch(e) { api.draw({writing:false,message:problem(e)}); }
}

async function waitFor(api,task) {
  let t = task;
  while (active(t) && api.me) {
    await new Promise(resolve => setTimeout(resolve,2000));
    if (document.hidden) continue;
    const poll = await get("/api/v1/native-tasks/" + enc(task.taskId) + "?agentId=" + enc(task.agentId) + "&cursor=0");
    if (poll.task?.taskId !== task.taskId || poll.task.trial?.reviewDigest !== task.trial.reviewDigest) throw new Error();
    t = poll.task;
  }
  if (api.me && t.sessionId && (t.state === "idle" || (t.state === "closed" && t.verification === "not-verified"))) {
    const path = "/api/v1/native-tasks/" + enc(t.taskId);
    const query = "?agentId=" + enc(t.agentId);
    await send(api,path + "/verify" + query,{expectedRevision:t.revision});
    t = (await get(path+query+"&cursor=0")).task;
    if (t.taskId !== task.taskId || t.trial?.reviewDigest !== task.trial.reviewDigest) throw new Error();
  }
  return t;
}

async function run(_,__,api) {
  const { writing, previews, detail:p } = api.state;
  if (writing || !previews?.length || allowed(api.state,p)) return;
  api.draw({ writing:true, previews:null, message:"Running the examples. Keep this page open.", cases:[],pick:0 });
  const cases = [];
  let message = "The tests ended. Read the checks below.";
  try {
    for (const {preview,body} of previews) {
      await guard(api,p);
      const {task} = await send(api,projectPath(p)+"/trial/run",{...body,confirmed:true,reviewDigest:preview.reviewDigest});
      if (task.agentId !== p.agentId || task.trial?.reviewDigest !== preview.reviewDigest) throw new Error();
      const t = await waitFor(api,task);
      if (t.state === "failed") {
        message = t.sessionId ? "This test failed. Look at the record." : "AMC could not start this test. The AI was not asked.";
        break;
      }
      const rows = await evidence(api,p,{...t,label:"Test "+(cases.length+1)});
      cases.push(...rows);
      if (t.state !== "closed") { message = "The test has no recorded end yet."; break; }
    }
  } catch(e) { message = problem(e); }
  const tasks = await read("tasks",api.state);
  if (api.me) api.draw({ writing:false, ...tasks, cases, message });
}

export const trialActs = { review, run,
  cancel(_,__,api) { api.draw({ previews:null, message:"No test started." }); },
  async result(id,_,api) {
    const p = api.state.detail;
    const t = taskRows(api.state).find(t => t.taskId === id && t.trial?.projectId === p?.projectId);
    if (!p || !t || api.state.writing) return;
    api.set({writing:true});
    const cases = await evidence(api,p,t);
    api.draw({writing:false,cases,pick:0,message:t.label});
  },
  async comment(_,form,api) {
    const p = api.state.detail, body = form.elements.tell.value.trim();
    if (!body || !p || api.state.writing || !await stillHere(api)) return;
    try {
      await send(api,projectPath(p)+"/comments",{cardId:"trial-feedback",body,clientRequestId:crypto.randomUUID()});
      form.reset();
      api.draw({message:"Your sentence stands in the project. It has not changed the job."});
    } catch(e) { api.draw({message:problem(e)}); }
  }
};
