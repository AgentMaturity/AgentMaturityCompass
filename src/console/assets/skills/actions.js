import { change, get, loadMine, problem, writes } from "../mine/common.js";
import { onReturn } from "../self/reads.js";
import { detailPath } from "./facts.js";
import { letItPick, password } from "./view.js";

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

export const skillActs = {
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
  ...writes({ "q-confirm": decide, "q-only": (name, control, api) => control.getAttribute("aria-checked") === "true" ? askToPick(api, name ?? "") : setByItself(name ?? "", false, api),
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
      if (safe()) api.draw({ ...data, group: 0 });
    } catch (error) { if (safe()) api.toast(problem(error), { stay: true }); }
  }, ["SKILLS_CHANGED"]);
  return () => { stop?.(); window.removeEventListener("scroll", check); };
}
