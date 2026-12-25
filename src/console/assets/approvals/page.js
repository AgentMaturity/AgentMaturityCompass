import { checkedAiPaper } from "./call.js";
import { aiRequest } from "../home/facts.js";
import { readMemory } from "./memory.js";
import { readGate } from "./gate.js";
import { getCurrentUser } from "../api.js";
import { decisionActs, message, mountDecision, recorded, reviewedRecord } from "./actions.js";
import { listView } from "./list.js";
import { data, get, listActs, mountList, one, readActivity, readQueue } from "./read.js";
import { severalActs } from "./several.js";
import { ideaActs } from "../chat/always.js";
import { decisionView } from "./decision.js";
import { changed, safeId } from "./facts.js";

export async function loadScreen(me, route) {
  const { screen, id } = route;
  if (!screen || me.userId === "local-demo") return { ...await readQueue(me, "you", route.agent), ...(route.filters && await readActivity(route.filters)) };
  if (screen === "memory") return readMemory(route, id ? await readQueue(me) : { me });
  if (!safeId(id)) throw Object.assign(new Error(), { status: 404 });
  if (screen === "gate") return readGate(route, await readQueue(me));
  const [base, record] = await Promise.all([readQueue(me), get(one(id))]);
  if (record?.request?.approvalRequestId !== id || !Array.isArray(record.decisions))
    throw Object.assign(new Error(), { code: "APPROVAL_UNAVAILABLE" });
  const q = base.waiting?.items.find(item => item.id === id && item.agentId === record.request.agentId);
  const rules = q?.kind === "call" && !aiRequest(record.request) ? await data("governor/outcomes?agentId=" + encodeURIComponent(q.agentId)).catch(() => null) : null;
  const copy = record.request.toolName === "audit.binder.export" && record.call?.approveHere === true ?
    await get("/audit/binder/reviews/" + encodeURIComponent(id)).catch(() => null) : null;
  return { ...base, ...route, q, record, copy, rules, aiPaper: await checkedAiPaper(record) };
}

async function openPage(me, route) {
  try {
    const state = await loadScreen(me, route);
    return getCurrentUser() ? state : { signedOut: true };
  } catch (error) {
    if (error.code === "ACCOUNT_NEEDED") throw error;
    return { me, error: message(error), catalog: error.code === "CATALOG_RECOVERY_ONLY", signedOut: error.status === 401 };
  }
}

async function refresh(main, api, route) {
  const s = api.state;
  const idle = () => !document.hidden && !api.state.busy && !api.state.signedOut && !api.state.step && !api.state.several &&
    !main.querySelector(".approval-sign, #approvalActivityFilters:focus-within, details[open]");
  if (!idle() || s.refreshing || (!s.waiting && !s.result) || s.error) return;
  api.set({ refreshing: true });
  try {
    if (s.screen && s.screen !== "call") {
      if (s.result) return;
      const next = await loadScreen(s.me, route);
      if (!idle() || api.state.waiting !== s.waiting) return;
      const same = s.screen === "gate" ? next.gate.bindingDigest === s.gate.bindingDigest :
        next.item.itemSha256 === s.item.itemSha256;
      api.draw(same ? next : { error: changed });
    } else if (!s.screen) {
      const next = await readQueue(s.me, s.tab, s.agent);
      if (idle() && api.state.waiting === s.waiting) api.draw(next);
    } else if (s.screen === "call") {
      if (s.result && ["ran", "simulated", "ended"].includes(s.record.happened) && s.record.sentence) return;
      const record = await get(one(s.id) + (s.result ? "" : "/view"));
      if (!idle() || s.record !== api.state.record) return;
      if (record.request?.approvalRequestId !== s.id || record.requestBindingDigestSha256 !== s.record.requestBindingDigestSha256) return api.draw({ error: changed });
      if (s.result) {
        if (record.happened !== s.record.happened || record.sentence !== s.record.sentence || record.status !== s.record.status || record.decisions.length !== s.record.decisions.length)
          api.draw({ record: reviewedRecord(s.record, record), result: recorded(s.result, record) });
        return;
      }
      const next = await readQueue(s.me);
      if (!idle() || s.record !== api.state.record) return;
      const q = next.waiting.items.find(item => item.id === s.id && item.agentId === record.request.agentId);
      // The read-only view omits the call and outcome. Fetch them again only when the decision or forecast changes.
      if (aiRequest(record.request) || record.status !== s.record.status || record.decisions.length !== s.record.decisions.length ||
        q?.afterYes !== s.q?.afterYes || record.contextIntegrity?.valid !== s.record.contextIntegrity?.valid) {
        const updated = await loadScreen(s.me, route);
        if (!idle() || s.record !== api.state.record) return;
        if (updated.record.requestBindingDigestSha256 !== s.record.requestBindingDigestSha256) return api.draw({ error: changed });
        const closed = updated.record.status !== "PENDING";
        api.draw({ ...updated, record: reviewedRecord(s.record, updated.record), q: closed ? updated.q ?? s.q : updated.q });
      } else api.draw({ ...next, q, record: { ...s.record, ...record } });
    }
  } catch (error) {
    if (idle() && api.state.waiting === s.waiting && !api.state.result) api.draw({ error: message(error) });
  } finally { api.set({ refreshing: false }); }
}

export function pageOptions(route) {
  return {
    load: ({ me }) => openPage(me, route),
    render: s => s.screen ? decisionView(s) : listView(s),
    acts: { ...listActs, ...severalActs, ...decisionActs, ...ideaActs },
    mount(main, api) {
      if (api.state.signedOut) return;
      const leave = api.state.screen ? mountDecision(main, api) : mountList(main, api);
      const end = () => api.draw({ signedOut: true, waiting: null, screen: "", record: null });
      const check = () => void refresh(main, api, route);
      const timer = setInterval(check, 15000);
      const first = api.state.result && api.state.screen === "call" ? setTimeout(check, 5500) : 0;
      document.addEventListener("visibilitychange", check);
      window.addEventListener("amc-session-ended", end);
      window.addEventListener("amc-requests-changed", check);
      return () => {
        clearInterval(timer);
        clearTimeout(first);
        leave?.();
        window.removeEventListener("amc-session-ended", end);
        window.removeEventListener("amc-requests-changed", check);
        document.removeEventListener("visibilitychange", check);
      };
    }
  };
}
