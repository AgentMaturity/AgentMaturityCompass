// The "How AMC works" guide on Home, and the plain-language help Home shows beside its status words. The HTML builders
// are pure (tests/console/welcomeGuide.test.ts); installWelcomeGuide wires a native <dialog>. The guide never opens by
// itself: the top bar's "How AMC works" link (./home?guide=1) opens it. A close is still remembered in localStorage when
// the browser allows it, which changes nothing now that it never opens on its own. No counts here: scripts/gen-counts.mjs
// owns every published number.

import { picture } from "./iconSet.js";
import { routeTrack, moreInfo } from "./pageKit.js";

export const GUIDE_STORAGE_KEY = "amc.welcomeGuide.dismissed.v1";

const esc = (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

/** The words Home and the score pages use, one plain sentence each. */
export const GLOSSARY = [
  ["Evidence", "Information about what an agent did, such as a recorded tool call or a statement from a reviewer."],
  ["Claim", "A statement about your agent, labelled with where it came from: example, self-reported, observed or reviewed."],
  ["Vault", "A locked store on your computer that holds the keys AMC uses to sign its records."],
  ["Lease", "A short-lived permission slip that lets an agent use a tool for a limited time."],
  ["Signed", "A trusted key lets you check who signed a record and whether it changed. You still need to check the facts."],
  ["Freeze", "A pause that stops an agent from taking certain actions until a person lifts it."],
  ["Trust label", "An indication of how strongly the evidence supports a claim."]
];

/** The guide's steps: a title and a body of static, trusted markup. Few words on sight; the rest one click away. */
export const GUIDE_STEPS = [
  {
    title: "What AMC is",
    body: `<div class="welcome-guide-picture">${picture("check") ?? ""}</div>
      <p class="welcome-guide-lead">Build, run and check AI agents for regulated work.</p>
      <p>Start with a fictional case. In A4, you can test a reply, check the evidence and improve the agent before release.</p>
      ${moreInfo("How does it check?", `<p>Agent Maturity Compass can record actions such as tool calls. It checks which questions those records help answer and can withhold a maturity level when the evidence falls short.</p>
      <p>Wording checks can miss factual mistakes. Compare the reply with the source before using it.</p>`)}`
  },
  {
    title: "How it works, in three moves",
    body: `${routeTrack([{ label: "Choose a case", state: "todo" }, { label: "Test and tune", state: "todo" }, { label: "Review", state: "todo" }], { label: "How AMC works", className: "welcome-guide-route", diagram: true })}
      <p>On Home, choose an industry. In the demo, select <strong>Try the example</strong> to edit a reply. In your own workspace, review the task and choose a model.</p>
      ${moreInfo("Inside an A4 project", `<ol class="welcome-guide-list">
        <li><strong>Test</strong> a case with known facts. Check the reply against them.</li>
        <li>Open <strong>Score</strong> to see what the records support. Use <strong>Tune</strong> to change one thing and repeat the same test.</li>
        <li>Open <strong>Deploy</strong> to review hosting and approval requirements. Opening the panel starts no deployment.</li>
      </ol>`)}
      <p class="muted">For a single task outside a project, choose "Run a task" or "Try a demo task".</p>`
  },
  {
    title: "Words you will see",
    body: `<div class="welcome-guide-glossary">${GLOSSARY.map(([term, text]) => `<details class="welcome-guide-term"><summary>${esc(term)}</summary><p>${esc(text)}</p></details>`).join("")}</div>
      <p class="muted">Press a word to read what it means. The ? button at the top opens this guide again.</p>`
  }
];

/** The dialog's inner markup for step `index` (clamped). */
export function guideStepHtml(index) {
  const at = Math.min(Math.max(Number(index) || 0, 0), GUIDE_STEPS.length - 1);
  const step = GUIDE_STEPS[at];
  const last = at === GUIDE_STEPS.length - 1;
  return `
    <div class="welcome-guide-head">
      <span id="welcomeGuideProgress" class="muted">Step ${at + 1} of ${GUIDE_STEPS.length}</span>
    </div>
    <progress max="${GUIDE_STEPS.length}" value="${at + 1}" aria-labelledby="welcomeGuideProgress"></progress>
    <h2 id="welcomeGuideTitle" tabindex="-1">${esc(step.title)}</h2>
    <div class="welcome-guide-body">${step.body}</div>
    <div class="row spaced wrap welcome-guide-nav">
      <button type="button" class="secondary" data-guide="close">Close guide</button>
      <div class="row wrap">
        <button type="button" class="secondary" data-guide="back"${at === 0 ? " disabled" : ""}>Back</button>
        <button type="button" data-guide="${last ? "close" : "next"}">${last ? "Finish" : "Next"}</button>
      </div>
    </div>
  `;
}

/** Plain-language tooltips for the Unified Clarity banner's labels. */
export const BANNER_TIPS = {
  agent: "The agent these numbers are about.",
  trust: "How much the latest score can be relied on, based on the strength of its evidence. N/A means no scored run yet.",
  integrity: "A number from 0 to 1 for how complete and consistent the evidence behind the score is. N/A means no scored run yet.",
  evidence: "Whether the latest run has enough trustworthy evidence. NO RUN means nothing has been scored yet.",
  claims: "Can be claimed means the evidence is strong enough to make a claim about this agent. Blocked means it is not yet.",
  freezes: "How many pauses are stopping actions right now. 0 means none.",
  config: "SIGNED means AMC's settings carry a valid signature. Otherwise AMC switches to read-only to stay safe.",
  trustMode: "Where AMC's signing keys live: Local vault is a locked store on this computer; NOTARY is a separate signing service.",
  transparency: "Whether AMC's public log of signed records checks out. OK means no changes were found."
};

/** The collapsed "What do these mean?" list under the banner. */
export function bannerHelpHtml() {
  const names = { agent: "Agent", trust: "Trust", integrity: "Integrity", evidence: "Evidence", claims: "Claims",
    freezes: "Active freezes", config: "Config", trustMode: "Trust mode", transparency: "Transparency" };
  return `<details class="banner-help"><summary>What do these mean?</summary><ul>${Object.entries(BANNER_TIPS)
    .map(([key, text]) => `<li><strong>${esc(names[key])}:</strong> ${esc(text)}</li>`).join("")}</ul></details>`;
}

/** What each activation milestone means and, until it is complete, what to do next. */
export const ACTIVATION_HELP = {
  connected_agent: ["AMC knows your agent and can see what it does.",
    (agent) => `On Home, press "Connect an agent" under First steps, or run <code>amc connect --agent ${esc(agent)}</code> in your terminal.`],
  observed_action: ["AMC has recorded at least one action by your agent.",
    (agent) => `Run one task: open <a href="./chat?agent=${encodeURIComponent(agent)}&amp;chat=new&amp;folder=1">Run a task</a>, or use your connected agent once. A console task counts once its turn completes and is sealed, on the stand-in model too; an action of your connected agent counts once AMC records it with a signed receipt.`],
  control_decision: ["An AMC guardrail checked an action and allowed or stopped it. Text detectors use pattern checks. Accuracy not measured.",
    (agent) => `Turn on control mode: run <code>amc connect hooks install --provider claude-code --agent ${esc(agent)} --mode control</code> in your terminal (use <code>gemini-cli</code> or <code>pi</code> as the provider if that is your agent), then run one action.`],
  signed_proof: ["AMC has sealed that decision in a signed record you can show to others.",
    () => `This appears by itself after the first control decision. Then look at it on the <a href="./evidence">Evidence</a> page.`]
};

const STATUS_WORDS = {
  COMPLETE: "Done.",
  READY: "Set up; waiting for the first action.",
  WAITING: "Not yet.",
  BLOCKED: "AMC cannot trust its records right now. Run <code>amc doctor --strict --json</code> in your terminal to see why."
};

/** The plain-words lines under one activation milestone. */
export function activationHelpHtml(row, agentId) {
  const help = ACTIVATION_HELP[row?.id];
  if (!help) return "";
  const status = String(row?.status || "WAITING");
  const blocked = status === "BLOCKED";
  const todo = status === "COMPLETE" ? "" : blocked ? STATUS_WORDS.BLOCKED : `What to do: ${help[1](String(agentId ?? ""))}`;
  const word = blocked ? "" : STATUS_WORDS[status] ?? "";
  return `<p class="activation-help">${esc(help[0])}${word ? ` <span class="muted">${word}</span>` : ""}</p>`
    + (todo ? `<p class="activation-help muted">${todo}</p>` : "");
}

const NEXT_STEP = {
  connected_agent: "run one task in the console or with your connected agent",
  observed_action: "run one task in the console or with your connected agent",
  control_decision: "turn on control mode",
  signed_proof: "look at the signed record on the Evidence page"
};

/** Home's one progress line: how many of the four outcomes are done and, in plain words, what comes next. */
export function progressLineText(activation) {
  const rows = Array.isArray(activation?.milestones) ? activation.milestones : [];
  const total = Number(activation?.progress?.total) || 4;
  const done = Math.min(Number(activation?.progress?.completed) || 0, total);
  const next = rows.find((row) => row?.status !== "COMPLETE");
  const tail = next?.status === "BLOCKED" ? "Needs attention: AMC cannot trust its records right now."
    : done >= total ? "All steps done." : `Next: ${NEXT_STEP[next?.id] ?? NEXT_STEP.observed_action}.`;
  // Progress is counted per agent, from signed records of real actions only.
  const who = activation?.agentId ? ` for agent ${activation.agentId}` : "";
  return `Your progress${who}: ${done} of ${total}. ${tail}`;
}

function storage(win) {
  try { return win.localStorage ?? null; } catch { return null; }
}

/** True once the guide was closed in this browser; false when storage is unavailable, so the guide shows again. */
export function guideDismissed(win) {
  try { return storage(win)?.getItem(GUIDE_STORAGE_KEY) === "1"; } catch { return false; }
}

/** Remembers the close; private windows and blocked storage just forget it. */
export function rememberGuideDismissed(win) {
  try { storage(win)?.setItem(GUIDE_STORAGE_KEY, "1"); } catch { /* storage unavailable: the guide shows next visit */ }
}

function ensureDialog(doc) {
  let dialog = doc.getElementById("welcomeGuide");
  if (dialog) return dialog;
  dialog = doc.createElement("dialog");
  dialog.id = "welcomeGuide";
  dialog.className = "welcome-guide";
  dialog.setAttribute("aria-labelledby", "welcomeGuideTitle");
  doc.body.appendChild(dialog);
  return dialog;
}

function showStep(dialog, index) {
  dialog.dataset.step = String(index);
  dialog.innerHTML = guideStepHtml(index);
  dialog.querySelector("#welcomeGuideTitle")?.focus();
}

function bindDialog(dialog, win) {
  if (dialog.dataset.bound === "1") return;
  dialog.dataset.bound = "1";
  dialog.addEventListener("close", () => rememberGuideDismissed(win));
  dialog.addEventListener("click", (event) => {
    const button = event.target.closest?.("button");
    if (!button) return;
    const step = Number(dialog.dataset.step || 0);
    if (button.dataset.guide === "next") showStep(dialog, step + 1);
    else if (button.dataset.guide === "back") showStep(dialog, step - 1);
    else if (button.dataset.guide === "close") dialog.close();
  });
}

/** Opens the guide at step 1 (no-op while it is already open). */
function openWelcomeGuide(doc, win) {
  const dialog = ensureDialog(doc);
  bindDialog(dialog, win);
  if (dialog.open) return;
  showStep(dialog, 0);
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
  dialog.querySelector("#welcomeGuideTitle")?.focus();
}

/** Called after each Home render: wires the opener and opens the guide only when asked (?guide=1), never by itself. */
export function installWelcomeGuide(doc, win) {
  // Home re-renders on refresh; only the page's first render may answer ?guide=1.
  const firstRender = !doc.getElementById("welcomeGuide");
  const open = (event) => { event?.preventDefault(); openWelcomeGuide(doc, win); };
  for (const id of ["guideOpenLink"]) {
    const opener = doc.getElementById(id);
    if (opener && opener.dataset.guideBound !== "1") {
      opener.dataset.guideBound = "1";
      opener.addEventListener("click", open);
    }
  }
  const asked = new URLSearchParams(win.location?.search || "").get("guide") === "1";
  if (firstRender && asked) openWelcomeGuide(doc, win);
}
