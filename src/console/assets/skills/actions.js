import { change, get, loadMine, problem, writes } from "../mine/common.js";
import { onReturn } from "../self/reads.js";
import { fill } from "../look/html.js";
import { among, detailPath } from "./facts.js";
import { letItPick, password, shown, takeMany, ticks } from "./view.js";

export const loadList = ({ me }) => loadMine(me, "skills", () => get("skills"));
export const loadPaper = (name, digest) => ({ me }) => loadMine(me, "skills", async () => {
  if ([".", ".."].includes(name)) throw Object.assign(new Error(), { code: "SKILL_UNKNOWN" });
  const paper = await get(detailPath(name, digest));
  if (paper.skill.name !== name || digest && paper.skill.digest !== digest) {
    throw Object.assign(new Error("It changed while you were reading. Open it again."), { code: "SKILL_CHANGED" });
  }
  return { paper, user: me.userId };
});

export function confirmSkill(api, decision, name) {
  const skipped = [...document.querySelectorAll(".q-prog")].some(el => !el.open && !el.dataset.read);
  api.show(password(decision, name, skipped), { label: "Confirm your decision", look: "ask" });
}

export function takePassword(form) {
  const field = form.elements.password;
  const value = field.value;
  field.value = "";
  return value;
}

async function decide(decision, form, api) {
  const password = takePassword(form);
  const { paper } = api.state, { name, digest } = paper.skill;
  if (!password || !digest) return;
  const skill = await change(api, detailPath(name) + "/decision", { decision, digest, password });
  api.shut();
  if (skill.name !== name || skill.digest !== digest) {
    return api.draw({ failure: "Its files changed. Open the list again and look at its state." });
  }
  api.draw({ paper: { ...paper, skill }, result: skill.why });
}

const askToPick = (api, name) => api.show(letItPick(name, !name && api.state.byItself.tool === "missing"), { label: "Confirm your decision", look: "ask" });

/** For all skills when `name` is empty, else for the one on the page. */
async function setByItself(name, byItself, api, password) {
  const secret = password && { password };
  if (!name) {
    const list = await change(api, "skills/by-itself", { byItself, ...secret });
    api.shut();
    return api.draw({ ...list, result: byItself ? "Your AIs may pick a skill by themselves, from the next chat on." : "An AI starts a skill only when you type its name. This counts at once." });
  }
  const { paper } = api.state, skill = await change(api, detailPath(name) + "/by-itself", { byItself, digest: paper.skill.digest, ...secret });
  api.shut();
  api.draw({ paper: { ...paper, skill, limits: { ...paper.limits, onlyWhenYouAsk: !!skill.onlyWhenAsked } },
    result: byItself ? "Your AIs may pick it by themselves, from the next chat on." : "An AI starts it only when you type its name. This counts at once." });
}

const again = (api, more) => { api.set({ group: 0, ...more }); fill(document.getElementById("q-shown"), shown(api.state)); };
const tickedSkills = ({ skills, ticked = [] }) => skills.filter(k => k.fitsTheList && ticked.includes(k.digest));
const mostAtOnce = 50;

export const skillActs = {
  "q-kind": (kind, _, api) => api.draw({ kind, group: 0, ticked: [] }),
  "q-all": (_, b, api) => {
    const fit = among(api.state.skills, api.state).filter(k => k.fitsTheList).slice(0, mostAtOnce);
    again(api, { ticked: fit.map(k => k.digest) });
    if (fit.length === mostAtOnce) api.say(`AMC takes at most ${mostAtOnce} at once.`);
    document.querySelector("#q-ticks button").focus();
  },
  "q-pick": (_, b, api) => askToPick(api, ""),
  "q-group": (value, _, api) => {
    api.draw({ group: Number(value) });
    document.getElementById("q-list").focus();
  },
  "q-stay": (_, b, api) => api.draw({ result: "It stays stopped. You can decide later." }),
  "q-out": (_, b, api) => confirmSkill(api, "remove", api.state.paper.skill.name),
  "q-yes": (_, b, api) => {
    const end = document.querySelector(".q-sign"), top = document.querySelector(".q-fixed").getBoundingClientRect().top;
    if (end.getBoundingClientRect().bottom > top && !api.state.reached) {
      end.focus({ preventScroll: true });
      end.scrollIntoView({ block: "end" });
      api.say("Read to the end first. Then press again.");
      return;
    }
    confirmSkill(api, "accept", api.state.paper.skill.name);
  },
  ...writes({ "q-again": async (_, b, api) => api.draw({ ...await get("skills"), group: 0, ticked: [], result: "This is how it is now." }),
  "q-many": async (_, b, api) => {
    const chosen = tickedSkills(api.state);
    if (chosen.length > mostAtOnce) return api.toast(`Take at most ${mostAtOnce} at once.`);
    const papers = await Promise.all(chosen.map(({ name, digest }) => get(detailPath(name, digest))));
    api.show(takeMany(papers), { label: "Read them, then decide", look: "ask" });
  },
  "q-take": async (_, form, api) => {
    const password = takePassword(form), chosen = tickedSkills(api.state);
    if (!password || !chosen.length) return;
    const { accepted, left, ...list } = await change(api, "skills/decisions", { skills: chosen.map(({ name, digest }) => ({ name, digest })), shown: true, password });
    api.shut();
    api.draw({ ...list, group: 0, ticked: [], kind: left.length ? "waiting" : "all",
      result: [accepted.length === 1 ? `${accepted[0]} is ready.` : accepted.length ? `${accepted.length} skills are ready.` : "", ...left.map(one => one.why)].filter(Boolean).join(" ") });
  },
  "q-confirm": decide, "q-only": (name, control, api) => control.getAttribute("aria-checked") === "true" ? askToPick(api, name ?? "") : setByItself(name ?? "", false, api),
    "q-let": async (name, form, api) => {
      const password = takePassword(form);
      if (password) await setByItself(name ?? "", true, api, password);
    } })
};

export function watch(main, api) {
  if (!api.state.skills && !api.state.paper) return;
  const end = main.querySelector(".q-sign");
  for (const file of main.querySelectorAll(".q-prog")) file.ontoggle = () => {
    if (file.open) file.dataset.read = "yes";
  };
  const find = main.querySelector("#q-find"), from = main.querySelector("#q-from"), listed = main.querySelector("#q-shown");
  if (find) find.oninput = () => again(api, { find: find.value });
  if (from) from.onchange = () => again(api, { from: from.value });
  if (listed) listed.onchange = ({ target: { dataset: { tick }, checked } }) => {
    if (!tick) return;
    const others = (api.state.ticked ?? []).filter(one => one !== tick), ticked = checked ? [...others, tick] : others;
    api.set({ ticked });
    fill(document.getElementById("q-ticks"), ticks(ticked.length));
  };
  const check = () => {
    if (!end || api.state.reached) return;
    const bar = main.querySelector(".q-fixed").getBoundingClientRect();
    if (end.getBoundingClientRect().bottom <= Math.min(bar.top, innerHeight) + 1) {
      api.set({ reached: true });
      main.querySelector(".q-stage").classList.add("q-done");
    }
  };
  check();
  window.addEventListener("scroll", check, { passive: true });
  const stop = onReturn(api, async (_, safe) => {
    if (end) return api.toast("Skills changed. Open the list again to check.", { stay: true });
    try {
      const data = await get("skills");
      if (safe()) api.draw({ ...data, group: 0, ticked: [] });
    } catch (error) { if (safe()) api.toast(problem(error), { stay: true }); }
  }, ["SKILLS_CHANGED"]);
  return () => { stop?.(); window.removeEventListener("scroll", check); };
}
