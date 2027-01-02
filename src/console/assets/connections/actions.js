import { apiGet, apiNativeRequest } from "../api.js";
import { forgetAi, keepNext, known, modelOf, recall, remember, same, useNames } from "../chat/ais.js";
import { keys, modelsOf, plan } from "../chat/server.js";
import { openWays, wayActs } from "../look/parts/ways.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { ais, family, hooks, pick, when } from "./facts.js";
import { canChoose, editable, exact, jobs } from "./ai.js";
import { cameByItself, moreActs } from "./aiMore.js";
import { changeActs } from "./change.js";
import { healthOf } from "./data.js";
import { placeActs } from "./places.js";
import { addActs } from "./serverAdd.js";
import { manyActs } from "./serverMany.js";
import { serverActs } from "./servers.js";
import { passActs } from "./passes.js";
import { askActs } from "./program.js";

const current = api => pick(ais(api.state), api.state.open);
const patch = (api,body) => apiNativeRequest("/api/v1/about-you", { method:"PATCH", nativeCsrfToken:api.me.nativeCsrfToken, body });
async function choices(api,body,result) {
  const about = await patch(api,body);
  useNames(about.order);
  if (api.me) api.draw({ about, job:"", result });
  return about;
}

async function move(value,_,api) {
  const [i,step] = value.split(" ").map(Number), list = ais(api.state);
  const [one,two] = [list[i],list[i+step]], was = api.state.about.order;
  const is = was.slice();
  for (const c of list.slice(0, Math.max(i,i+step)+1).filter(canChoose)) if (!c.rank) is.push(exact(c));
  const indices = [one,two].map(c => is.findIndex(a => same(a,c)));
  const [a,b] = indices;
  [is[a],is[b]] = [is[b],is[a]];
  const place = ais({ ...api.state, about:{ ...api.state.about, order:is } }).findIndex(c => same(c,one)) + 1; // the ones without a place stand last
  const about = await choices(api,{ order:{ was,is } },`${one.ai} is in place ${place}.`);
  if (api.me && about.order[0]) remember(known(about.order[0]));
}

async function note(id,_,api) {
  const c = current(api), a = api.state.about, was = a.hiddenFrom;
  const company = a.companies.find(co => co.ais.includes(c.provider));
  const is = company.gets ? [...new Set([...was,...company.ais])] : was.filter(key => !company.ais.includes(key));
  await choices(api,{ hiddenFrom:{ was,is } }, `Saved your choice for ${company.name}.`);
}

async function go(api,ai) {
  if (!api.me) return;
  if (ai.provider !== "stub" && editable(api.state) && canChoose(ai)) {
    const was = api.state.about.order;
    if (!was.some(a => same(a,ai)) && was.length < 40) {
      try { await patch(api,{ order:{ was, is:[...was,exact(ai)] } }); }
      catch (e) {
        if (!api.me || e.status === 401) return;
        remember(ai);
        keepNext(ai);
        api.draw({ offerChat:true, result:"Your AI is ready in this browser. AMC could not save your order. Open Your AIs to check it." });
        return;
      }
    }
  }
  if (api.me) { remember(ai); keepNext(ai); location.assign("./chat?chat=new"); }
}

const choose = (way,_,api) => openWays(api,{ can:api.state.can, way, ...(way === "place" && { provider:current(api).provider }), done:ai => go(api,ai) });

async function model(id,_,api) {
  const c = pick(ais(api.state),id);
  if (c.blocked) return api.toast(c.text);
  if (canChoose(c)) return go(api,known(exact(c)));
  return openWays(api,{ can:api.state.can, provider:family(c.provider), done:ai => go(api,ai) });
}

function remove(id,_,api) {
  const c = current(api);
  const text = c.kind === "chatgpt" ? "This ends your plan chats here. You can sign in again." :
    c.kind === "local" ? "It leaves your order and your chat menu. The program stays on this computer." :
    "Chats and agents using this key may stop at their next question. AMC keeps the old records.";
  api.ask(`Take out ${c.kind === "local" ? c.ai : c.name}?`, text, html`${btn("Cancel", { act:"amc-shut" })}${btn("Take it out", { act:"confirmed",val:id })}`);
}

async function confirmed(id,_,api) {
  const c = current(api);
  if (!c || c.id !== id) return;
  api.shut();
  let removed = `${c.name} is taken out.`;
  if (c.kind === "local") {
    const was = api.state.about.order;
    await patch(api,{ order:{ was,is:was.filter(a => !same(a,c)) } });
    forgetAi(c);
    api.set({ remembered:recall() });
    removed = `${c.ai} is out of your order.`;
  } else if (c.kind === "chatgpt") {
    const result = await plan("disconnect");
    removed = result.notice || (result.revoked === false ? "You signed out here. OpenAI did not confirm it. Remove AMC in ChatGPT settings too." : "You signed out of ChatGPT.");
  } else await keys("remove",{ provider:family(c.provider),confirmed:true });
  api.draw({ removed, result:"", models:null });
}

async function check(provider,_,api) {
  const before = api.state;
  const h = await healthOf(provider).catch(() => null);
  if (api.state !== before) return;
  const health = { ...api.state.health,[provider]:h }, now = Date.now();
  const p = hooks({ ...api.state,health,now }).find(one => one.provider === provider);
  api.draw({ health, result:`Checked at ${when(now, now)}. ${p.text}` });
}

async function copySetup(text,button,api) {
  const s = api.state;
  if (!await api.copy(text,{ button }) || s !== api.state) return;
  if (s.dry || s.letter || s.app === "own") {
    api.draw({ copiedAt:s.app === "own" && !s.letter ? Date.now() : 0, result:s.letter ? "Copied. AMC sent nothing." : "Copied. Paste it in Terminal." });
    return;
  }
  api.draw({ waitUntil:Date.now()+600000, previous:s.health?.[s.app]?.evidence.lastEvent?.eventId,
    result:"Copied. Paste it in Terminal. AMC will look for a new record for ten minutes." });
}

/** Puts an AI into the menu of the chat, behind the others, or takes it out. */
async function inMenu(id,_,api) {
  const c = pick(ais(api.state),id), was = api.state.about.order, before = cameByItself(api.state, c);
  if (c.rank || before) { forgetAi(c); api.set({ remembered:recall() }); }
  if (before) {
    history.replaceState(null,"","./integrations?view=ais");
    return api.draw({ view:"ais", open:null, models:null, result:`${c.ai} is out of your chat menu.` });
  }
  if (!c.rank && was.length >= 40) return api.toast("Your menu holds 40 AIs. Take one out first.");
  const is = c.rank ? was.filter(a => !same(a,c)) : [...was,exact(c)];
  await choices(api,{ order:{ was,is } }, c.rank ? `${c.ai} is out of your chat menu.` : `${c.ai} is in your chat menu, in place ${is.length}.`);
  // Its page would show the other AI of that company now. The list shows what is left.
  if (!api.me || !c.rank || !is.some(a => family(a.provider) === family(c.provider))) return;
  history.replaceState(null,"","./integrations?view=ais");
  api.draw({ view:"ais", open:null, models:null });
}

async function nameIt(id,form,api) {
  const c = pick(ais(api.state),id), was = api.state.about.order, called = form.elements.namedItem("name").value.trim();
  const is = was.map(a => same(a,c) ? { ...exact(a), ...(called && { called }) } : a);
  return choices(api,{ order:{ was,is } }, called ? `${modelOf(known(c))} is called ${called} now.` : `${modelOf(known(c))} has its own name again.`);
}

export const acts = {
  ...wayActs, ...changeActs, ...moreActs, ...serverActs, ...addActs, ...manyActs, ...placeActs, ...passActs, ...askActs, inMenu, nameIt, choose, model, move, note, remove, confirmed, check, copySetup,
  ownRecord: async (_,__,api) => {
    const s = api.state, { data } = await apiGet("/api/v1/fleet/inventory?window=30d");
    const ts = [...data.agents, ...data.unregistered].find(a => a.agentId === "default")?.lastSeenTs;
    if (s === api.state) api.draw({ result:!data.lastSeenKnown ? "AMC could not check the records." :
      ts > s.copiedAt ? `A record came at ${when(ts, Date.now())}. Other work can use the name default too.` : "No new record for default yet." });
  },
  by: (by,_,api) => api.draw({ by }),
  job: (job,_,api) => api.draw({ job }),
  work: (id,_,api) => {
    const c = pick(ais(api.state),id), kind = api.state.job;
    return choices(api,{ work:{ [kind]:c ? exact(c) : null } }, `For ${jobs[kind]}, your choice is ${c ? c.ai : "the first one"}.`);
  },
  testKey: async (id,_,api) => {
    const answer = await keys("test",{ provider:family(current(api).provider) });
    api.draw({ result:answer.reason });
  },
  way: async (ai,_,api) => {
    const { words, opened } = await apiNativeRequest("/api/v1/account/network/try", { method:"POST", nativeCsrfToken:api.me.nativeCsrfToken, body:{ ai } });
    api.draw({ result:opened ? `${words} ${opened}` : words });
  },
  models: async (id,_,api) => api.draw({ models:await modelsOf(family(current(api).provider)), result:"" }),
  take: (index,_,api) => {
    const c = current(api), m = api.state.models.models[index];
    return go(api,{ provider:c.provider, model:m.id, name:m.name, leaves:m.leaves, pictures:m.pictures, reads:m.reads });
  },
  app: (app,_,api) => api.draw({ app, programDir:"", agentId:"default", command:null, failure:"", drift:null, copiedAt:0, mode:"observe", dry:false, result:"", waitUntil:0 }),
  mode: (mode,_,api) => api.draw({ mode, result:"" }),
  language: (language,_,api) => api.draw({ language, copiedAt:0, result:"" }),
  dry: (_,__,api) => api.draw({ dry:!api.state.dry, result:"" }),
  letter: (_,__,api) => api.draw({ letter:!api.state.letter, dry:false, result:"" }),
  kind: (kind,_,api) => api.draw({ kind, result:"" }),
  write: (write,_,api) => api.draw({ write, result:"" })
};
