import { apiNativeRequest } from "../api.js";
import { events, privateAddress } from "./addChannel.js";
import { channels, delivery, canSend } from "./messages.js";
import { canManage, notice } from "./review.js";

const send = (api,path,body) => apiNativeRequest(path,{method:"POST",body,nativeCsrfToken:api.me.nativeCsrfToken});
const endpoint = kind => "/api/v1/a4/connections/" + kind;
const clear = { review:null, expired:false, drift:null, failure:"", choice:"", result:"", changing:false, command:null };
const field = (form,key) => form.elements.namedItem(key);

function failure(e,kind,id) {
  const code = e.status === 429 ? "SLOW_DOWN" : e.code || "UNKNOWN";
  return { ...clear, failure:code, remote:code === "A4_LOCAL_OWNER_ONLY",
    drift:code === "HOOK_DRIFT" && kind === "watch" ? e.data?.detail : null,
    recoverId:kind === "channels" && code === "WRITE_INCOMPLETE" ? id : null };
}

// Remove the form before awaiting the answer. Only the review being displayed can be accepted.
async function once(api,work,kind,id) {
  const s = api.state;
  if (!canManage(s) || s.changing || s.completed) return;
  api.draw({ ...clear, changing:true });
  try {
    const result = await work();
    if (api.me) api.draw({ ...clear, ...result, now:Date.now() });
  } catch (e) {
    if (api.me && e.status !== 401) api.draw(failure(e,kind,id));
  }
}

// Only Studio knows the home directory. Match the requested suffix and show the full path.
function sameFolder(input, path) {
  if (typeof path !== "string" || !/^(?:\/|[A-Za-z]:\\)/.test(path)) return false;
  const raw = /^(['"])(.*)\1$/.exec(input)?.[2] ?? input;
  const name = /^[A-Za-z]:\\/.test(raw) ? raw.replace(/\\$/, "") : raw.replace(/\/$/, "");
  return name.startsWith("~/") ? path.endsWith(name.slice(1)) : path === name;
}

function preview(api,kind,change,extra = {}) {
  if (api.state.review) return;
  return once(api,async () => {
    const r = await send(api,endpoint(kind),{action:"preview",change});
    const recovery = kind === "channels" && r.op === "recover";
    if (kind === "watch" && change.mode === "control" && r.capability !== "control") return {failure:"UNSUPPORTED_MODE"};
    if (!r.reviewId || !r.digest || !Number.isFinite(r.expiresTs) || !r.files?.length || !Array.isArray(r.warnings) ||
        (!recovery && (r.op !== change.op || (kind === "channels" ? r.id !== change.id :
          r.provider !== change.provider || r.mode !== change.mode || !sameFolder(change.programDir,r.programDir) || r.agentId !== change.agentId)))) {
      return {failure:"REVIEW_CHANGED"};
    }
    // What stands behind the host is the secret, and a review never holds it. The paths of AMC's own files can look like a short one.
    const secret = kind === "channels" && change.address ? change.address.replace(/^https:\/\/[^/?]*/i, "") : "";
    if (secret.length > 1 && JSON.stringify({...r,files:r.files.map(({diff}) => diff)}).includes(secret)) return {failure:"REVIEW_CHANGED"};
    if (kind === "channels" && (extra.recoveryOnly && !recovery || /\/workflows\/|[?&]sig=/i.test(JSON.stringify(r)))) return {failure:"REVIEW_CHANGED"};
    return { review:r, reviewKind:kind, ...(recovery ? {} : extra) };
  },kind,change.id);
}

function applyReview(id,_,api) {
  const s = api.state, r = s.review, kind = s.reviewKind;
  if (!r || id !== r.reviewId || s.changing || !canManage(s)) return;
  if (s.expired || Date.now() >= r.expiresTs) return api.draw({...clear,failure:"REVIEW_CHANGED"});
  const started = Date.now();
  return once(api,async () => {
    const answer = await send(api,endpoint(kind),{action:"apply",reviewId:id,digest:r.digest});
    const saved = { result:notice(answer), completed:kind };
    if (kind === "channels") return { ...saved, host:r.op === "add" ? s.host : "" };
    return { ...saved, app:r.provider, started, watching:answer.installed, arrived:false, previous:s.health?.[r.provider]?.evidence?.lastEvent?.eventId,
      waitUntil:answer.installed ? Date.now() + 600000 : 0, watchExpiry:answer.expiresAt };
  },kind,r.id);
}

function watch(op,button,api) {
  const form = button.form ?? button;
  if (op !== "command" && !form.reportValidity()) return;
  const provider = form.dataset.provider, h = api.state.health?.[provider];
  const programDir = field(form,"programDir").value, agentId = field(form,"agentId").value;
  const mode = op === "control" ? "control" : op === "observe" ? "observe" : h?.mode || "observe";
  if (op === "command") return once(api,async () => ({
    command:await send(api,endpoint("watch"),{action:"command",provider,mode,agentId}), programDir,agentId
  }),"watch");
  const change = {provider,programDir,agentId,mode,op:["observe","control"].includes(op) ? (h?.installation.state === "not-installed" ? "install" : "mode") : op};
  api.set({programDir,agentId});
  return preview(api,"watch",change);
}

function addChannel(_,form,api) {
  const secret = field(form,"address"), address = secret.value;
  secret.value = "";
  secret.type = "password";
  const id = field(form,"channel").value;
  let host;
  try {
    const url = new URL(address);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error();
    host = url.hostname;
  } catch { return api.draw({...clear,failure:"INPUT_INVALID"}); }
  const selected = [...form.querySelectorAll('input[name="events"]:checked')].map(box=>box.value);
  return preview(api,"channels",{op:"add",kind:form.dataset.place,id,address,events:selected,test:field(form,"test").checked},
    {host,choice:selected.length ? `${selected.map(key=>events[key]).join(". ")}.` : "No automatic messages."});
}

function channel(op,button,api) {
  const c = channels(api.state).find(row => row.id === button.closest("[data-channel]").dataset.channel);
  if (!c || !privateAddress(c.type)) return;
  const id = c.channelId;
  if (op === "disable" || op === "remove") return preview(api,"channels",{op,id});
  if (!c.enabled || !Object.hasOwn(events,op)) return;
  const on = !c.routedEvents.includes(op);
  return preview(api,"channels",{op:"event",id,event:op,on},{choice:events[op] + (on ? " · On" : " · Off")});
}

function message(id,_,api) {
  const c = channels(api.state).find(row => row.id === id);
  if (!c || !canSend(api.state,c) || api.state.review) return;
  return once(api,async () => {
    try {
      const result = await send(api,"/integrations/test",{channelId:c.channelId});
      return { result:delivery(c,result,Date.now()) };
    } catch (e) {
      if (e.status === 401 || e.status === 403 || e.code && e.code !== "HTTP_ERROR") throw e;
      return {result:`AMC cannot confirm delivery. Look in ${c.name} before trying again.`};
    }
  },"test",c.channelId);
}

export const changeActs = {
  place: (place,_,api) => api.draw({ place }),
  watch, applyReview, addChannel, channel, message,
  editWatch: (editWatch,_,api) => api.draw({...clear,editWatch,programDir:""}),
  dismissReview: (_,__,api) => api.draw({...clear,host:""}),
  lookAgain: () => location.reload(),
  showAddress: (_,button) => {
    const input = field(button.form,"address");
    input.type = input.type === "password" ? "text" : "password";
    button.textContent = input.type === "password" ? "Show" : "Hide";
  },
  recover: (_,__,api) => {
    // The server offers recovery before validating a new address. An empty address cannot create a channel.
    if (api.state.recoverId) return preview(api,"channels",{op:"add",id:api.state.recoverId,address:"",events:[],test:false},{recoveryOnly:true});
  }
};
