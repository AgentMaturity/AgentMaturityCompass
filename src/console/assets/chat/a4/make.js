// "Make an agent from this chat": what the person wrote becomes the job of a new agent, after the person has read and changed it.
// Making it writes a plan down. No AI gets a word of it, and no agent starts to work.
import { account, localStudio } from "../../self/facts.js";
import { btn } from "../../look/kit.js";
import { html } from "../../look/html.js";
import { showAccount } from "../../look/parts/account.js";
import { sendJob } from "../../make/newProject.js";
import { brought } from "../../make/askWhy.js";
import { field, keepDraft, write } from "../bar.js";
import { now } from "../flow.js";
import { takeFiles } from "../menus.js";
import { isPrivate } from "../private.js";
import { chatDraft } from "../server.js";
import { buildLink } from "../talk.js";
import { showPlan } from "./plan.js";

const MOST = 2000; // letters of a job, as the page of the five questions has it
let kept = {}, busy = false, origin = null; // `kept`: what a try without an answer has sent (sendJob)

/** Only the person's own words: no answer of an AI, no file that was attached. */
function jobOf(turns) {
  const words = [...new Set(turns.map(({ you }) => you?.trim()).filter(Boolean))].join("\n\n");
  return { job: words.slice(0, MOST), cut: words.length > MOST };
}

/** @param {string | undefined} index the answer that it is made from; without one the whole chat counts */
function open(index, _, api) {
  if (!account(api.me)) return showAccount("Make an agent", api.me, undefined, "AMC builds the agent with you: its job, what it may use, its rules and its tests. It needs an account, so that AMC knows who decided.");
  const view = now(api.state), turns = isPrivate(view) ? [] : view.turns;
  const chosen = index === undefined ? turns : turns.slice(0, Number(index) + 1);
  const { job, cut } = jobOf(chosen);
  // The draft route can only attest the final answer at this revision.
  origin = chosen.length && chosen.length === turns.length && api.state.canCopyChat && buildLink(view, turns.at(-1), true)
    ? { taskId: view.task.taskId, revision: view.task.revision } : null;
  kept = {};
  return api.show(html`<h2 tabindex="-1">${job ? "Make an agent from this chat" : "Make an agent"}</h2>
    <p>${job ? "This is what you wrote here. Change it until it says the job." : "Describe the job in your own words. One sentence is enough."}</p>
    <form class="c-agent" data-act="agent-save">
      <label for="c-agent-job">Its job</label><textarea id="c-agent-job" name="job" rows="5" required maxlength="${MOST}"${!job && html` autofocus`}
        placeholder="For example: Read the visits of today and find those without a time.">${job}</textarea>
      ${cut && html`<p class="tiny">The chat is longer than a job can be. Only its beginning stands here.</p>`}
      <label for="c-agent-name">Its name</label><input id="c-agent-name" name="name" required maxlength="80" autocomplete="off" placeholder="For example: Visit Helper"${job && html` autofocus`}>
      <p class="tiny">AMC writes this down as a plan on ${localStudio(location) ? "this computer" : "its own computer"}. No AI gets it, and no agent starts.</p>
      <p class="c-wrong" role="alert"></p>
      <div class="actions"><button type="submit" class="btn go"><span>Make the plan</span></button>${btn("Not now", { act: "amc-shut", quiet: true })}</div>
    </form>`, { label: "Make an agent", look: "ask c-agent-box" });
}

/** The finished answer that the job comes from, so that the plan can say so. A plan without it is as good. */
async function sourceOf() {
  if (!origin) return undefined;
  const { taskId, revision } = origin;
  const draft = await chatDraft(taskId).catch(() => null);
  return draft?.revision === revision ? { taskId, revision, answerSha256: draft.answerSha256 } : undefined;
}

async function save(_, form, api) {
  const wrong = form.querySelector(".c-wrong"), name = form.elements.name.value.trim(), job = form.elements.job.value.trim();
  if (busy) return;
  if (!name || !job) return void (wrong.textContent = "Give the agent a name and a job.");
  busy = true;
  wrong.textContent = "";
  try {
    const { projectId, error, changed, kept: sent } = await sendJob(api.me, { name, job, source: kept.create || kept.projectId ? undefined : await sourceOf() }, kept);
    if (error) {
      kept = sent;
      if (error.status === 401) throw error;
      const { refusal } = await import("../../make/words.js");
      return void (wrong.textContent = changed ? "This chat has just changed. Press once more." : refusal(error).filter(Boolean).join(" "));
    }
    kept = {};
    api.shut();
    await showPlan(api, projectId);
    api.say(`The plan of ${name} stands beside the chat.`);
  } finally {
    busy = false;
  }
}

/** What another page left: the result of a test ("Ask why") goes beside the message, and nothing is sent. A link opens the box, as "./chat?chat=new&make=agent". The address loses the word, so a reload does not ask again. */
export function arrive(api) {
  const params = new URLSearchParams(location.search), result = api.state.open === "new" && brought();
  if (result) {
    const words = field()?.value.trim() || "Why did this test turn out like this? What should I change in the job of my agent?";
    write(words);
    keepDraft("new", words);
    void takeFiles(api, [new File([result], "test-result.txt", { type: "text/plain" })]);
  }
  if (params.get("make") !== "agent") return;
  params.delete("make");
  history.replaceState(history.state, "", `?${params}`);
  open(undefined, undefined, api);
}

export const makeActs = { "agent-make": open, "agent-save": save };
