// The AMC on this computer: its version, a check of it, and where its things are.
import { apiGet, apiNativeRequest } from "../../api.js";
import { chosen } from "../../choices.js";
import { readApi } from "../../hpKit.js";
import { html } from "../../look/html.js";
import { btn, cmd } from "../../look/kit.js";
import { weeklyNews } from "../../look/newer.js";
import { openNews } from "../../look/news.js";
import { table } from "../../look/parts/table.js";
import { checks, locations } from "../facts.js";
import { note } from "./note.js";

/** One thing that needs a look: what is wrong, and the command that helps. */
const need = (repairs) => ({ id, serious, says, run, more }) => html`<div class="s-problem"><p>${serious && html`<strong>Put this right first. </strong>`}${says}</p>
  ${!repairs?.some(({ check }) => check === id) && (run ? cmd(run, null) : html`<p class="tiny">${more}</p>`)}</div>`;

/** What AMC can do about it by itself. It stands there before the owner presses. */
const canRepair = (repairs) => repairs?.length > 0 && html`<div class="s-problem"><h3>AMC can put this right</h3>
  <ul>${repairs.map(({ says }) => html`<li>${says}</li>`)}</ul><p class="tiny">Nothing is removed. AMC keeps a record of the repair.</p>
  <div class="actions">${btn("Repair this AMC", { act: "here-repair", go: true })}</div></div>`;

const isOwner = (me) => me?.roles?.includes("OWNER") === true;
const looksWeekly = (me) => isOwner(me) && chosen("news.version") === "weekly";
const PLACE = "https://agentmaturity.co/";
const newest = (found) => found && (found.newer ? `AMC ${found.newest} is out. You have ${found.here}.` : `You have AMC ${found.here}. There is no newer one.`);
/** The way to a newer AMC. The person installs it. AMC does not change itself. */
const toGet = ({ newest: number, get }) => html`<div class="s-problem"><h3>Get AMC ${number}</h3><p>Make a copy of your workspace first. The part Records and copies says how. ${get.says}</p>
  ${get.run ? cmd(get.run, null) : html`<div class="actions">${btn("Go to agentmaturity.co", { to: PLACE })}</div>`}</div>`;

const megabytes = ({ bytes, atLeast }) => `${atLeast ? "More than " : ""}${bytes < 1_048_576 ? "Less than 1" : Math.round(bytes / 1_048_576)} MB`;

const REPAIRS = "/api/v1/computer/repairs";
/** Only the owner at this computer gets a list. For everybody else the commands are enough. */
const readRepairs = () => apiNativeRequest(REPAIRS).then(({ repairs }) => repairs, () => []);

async function check(api) {
  const [answer, repairs] = await Promise.all([readApi("/api/v1/config/doctor").catch(() => null), isOwner(api.me) ? readRepairs() : []]);
  const rows = Array.isArray(answer?.checks) ? answer.checks : null;
  note(api, "here", { result: rows, needs: answer?.needs ?? [], repairs, checked: checks(rows) });
}

let report = "";

export const here = {
  id: "here", group: "computer", first: true,
  async load(me) {
    const [version, config, newer] = await Promise.all([apiGet("/api/v1/health").then((health) => health.version), readApi("/api/v1/config/status").catch(() => null),
      // The part does not wait for an answer from outside. What comes later stands here at the next visit.
      looksWeekly(me) ? Promise.race([weeklyNews(me), new Promise((done) => { setTimeout(done, 1500); })]) : null]);
    return { version, config, ...(newer?.newer && { newer }) }; // a number of last week says nothing about today
  },
  lines: (data, { me }) => [
    { title: "Version", text: `${data?.version ? `AMC ${data.version}. ` : ""}${looksWeekly(me) ? "AMC looks for a newer one once a week, and when you press the button." : "AMC looks for a newer one only when you press the button."}`, result: newest(data?.newer),
      control: isOwner(me) ? btn("Look for a newer version", { act: "here-newer" }) : btn("Where to get AMC", { to: PLACE }), find: "update upgrade release number about" },
    { title: "What is new", text: "What each version brought, in plain words.", control: btn("Read what is new", { act: "here-news" }), find: "changelog release notes news changes" },
    { title: "Check this AMC", text: "The check covers the set-up, the keys and the running parts.", result: data?.checked, control: btn("Check this AMC", { act: "here-check", go: true }), find: "doctor diagnose problem health broken repair" },
    ...(isOwner(me) ? [{ title: "Get help", text: "A report says which AMC you have, what the check found and what the log holds. AMC sends it nowhere.", control: btn("Make a report", { act: "here-report" }), find: "bug feedback support log error crash" },
      { title: "Leave AMC", text: "How to take AMC off this computer, and what stays behind. AMC removes nothing itself.", control: btn("Show the steps", { act: "here-leave" }), find: "uninstall remove delete quit" }] : [])
  ],
  more: (data, { origin }) => html`${data?.newer?.newer && toGet(data.newer)}${canRepair(data?.repairs)}${data?.needs?.map(need(data.repairs))}${data?.needs?.some(({ id, run }) => run && !data.repairs?.some(({ check }) => check === id)) && html`<p class="tiny s-after">Type a command in a terminal, in the folder ${data.config?.workspace ? html`<bdi data-named>${data.config.workspace}</bdi>` : "of this workspace"}.</p>`}
    ${data?.result?.length > 0 && html`<div class="pro block"><h3>What AMC checked</h3>
      ${table(["Result", "Check", "What to do"], data.result.map((row) => [row?.status, row?.message, row?.fixHint]))}</div>`}
    <div class="pro block"><h3>Where things are</h3><div class="card">${table(["What", "Where", "Details"], locations(data?.config, origin, data?.studio))}</div>
      ${data !== undefined && !data?.config && html`<p>AMC cannot read the workspace settings now.</p>`}${btn("Show gateway address", { act: "here-gateway" })}</div>
    ${cmd("amc doctor", "Checks the set-up, the keys and the running parts.")}${cmd("amc logs --lines 200", "The last 200 lines AMC wrote about itself.")}`,
  acts: {
    async "here-check"(_, __, api) {
      api.say("Checking this AMC…");
      await check(api);
      requestAnimationFrame(() => document.querySelector("#set-part .s-problem")?.scrollIntoView({ block: "nearest" })); // what it found can stand below the window
    },
    "here-news": (_, __, api) => openNews(api.state.data.here?.version),
    async "here-newer"(_, __, api) {
      api.say("Looking for a newer version…");
      const newer = await apiNativeRequest("/api/v1/computer/newer", { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: {} });
      note(api, "here", { newer });
      api.say(newest(newer));
    },
    async "here-repair"(_, __, api) {
      const ids = api.state.data.here.repairs.map(({ id }) => id);
      const { repairs } = await apiNativeRequest(REPAIRS, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: { ids } });
      await check(api);
      api.toast(repairs.every(({ done }) => done) ? "Repaired. The check ran again." : "AMC could not repair everything. The check ran again and shows what is left.");
    },
    async "here-report"(_, __, api) {
      api.say("Making the report…");
      const { text } = await apiNativeRequest("/api/v1/computer/report");
      report = text;
      api.show(html`<h2 tabindex="-1">Your report</h2><p>Read it before you give it to somebody. AMC takes out what looks like a key, a password or a sign-in link.</p>
        <pre tabindex="0" aria-label="The report">${text}</pre>
        <div class="actions">${btn("Save the report", { act: "here-save", go: true })}${btn("Copy the report", { act: "amc-copy", val: text })}${btn("Close", { act: "amc-shut", quiet: true })}</div>`,
      { label: "Your report", look: "s-report" });
    },
    async "here-save"(_, __, api) {
      const { saveText } = await import("../../chat/save.js");
      api.toast(`Saved as ${saveText("AMC report", report, "txt")} with your downloads.`);
    },
    async "here-leave"(_, __, api) {
      const { steps, folders } = await apiNativeRequest("/api/v1/computer/leaving");
      api.show(html`<h2 tabindex="-1">Leave AMC</h2><p>AMC removes nothing itself. Type the commands in a terminal, in the folder of this workspace.</p>
        <ol>${steps.map(({ title, text, run }) => html`<li><strong>${title}.</strong> ${text}${run && cmd(run, null)}</li>`)}</ol>
        ${folders.length > 0 && html`<h3>Your folders</h3>${table(["What", "Where", "Size"], folders.map((one) => [one.what, html`<bdi data-named>${one.path}</bdi>`, megabytes(one)]))}<p>This command shows the full path of each folder.</p>${cmd("amc uninstall", null)}`}
        <div class="actions">${btn("Close", { act: "amc-shut", go: true })}</div>`, { label: "Leave AMC", look: "news" });
    },
    async "here-gateway"(_, __, api) {
      const studio = await apiGet("/status").then((status) => status?.studio, () => null);
      if (!studio?.gatewayPort) return api.toast("AMC cannot read the gateway address now.");
      note(api, "here", { studio });
      api.say("The gateway address is in the table.");
    }
  }
};
