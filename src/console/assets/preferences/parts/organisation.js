// The rules that a company signed for this computer, each in one sentence, and the line of the company. It stands here only
// when there are any, with the way to a draft for an owner. Everything of the company is text: an address in it is never a link.
import { apiGet } from "../../api.js";
import { html } from "../../look/html.js";
import { btn, cmd } from "../../look/kit.js";
import { companyLine } from "../../look/parts/company.js";
import { table } from "../../look/parts/table.js";

const day = (time) => new Date(time).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

const count = ({ rules, policy }) => rules.length === 0 ? "Your organisation set no rules." : `${rules.length === 1 ? "One rule counts" : `${rules.length} rules count`} for everybody on this computer${policy.expiresAt ? `, until ${day(policy.expiresAt)}` : ""}. Nobody can switch them off here.`;

export const organisation = {
  id: "organisation", group: "rules", early: true, everybody: true,
  load: () => apiGet("/api/v1/account/organisation").then(({ data }) => data),
  lines: (data, { me }) => [me.roles?.includes("OWNER") && { title: "Rules for an organisation", pro: true, find: "managed policy draft administrator company write", control: btn("Write a draft", { to: "./organisation" }),
    text: "Which rules nobody on a computer can loosen, and what every AI there is told. An administrator signs them." },
  data?.state !== "none" && { title: "Rules of your organisation", find: "managed policy company administrator locked fixed floor contact",
    control: data?.text && btn("Read the text for every AI", { to: "./folder-instructions" }), text: !data ? "AMC could not read whether there are any. Open the settings again." : data.policy ? count(data) : "AMC cannot use them now." }].filter(Boolean),
  more: (data) => !data || data.state === "none" ? "" : data.state === "refused" ? html`<p class="s-problem" role="alert">${data.problem}</p>${cmd("amc managed show", "Says what is wrong.")}` : html`<div class="block">
    ${companyLine(data.message)}
    <ul class="org-rules">${data.rules.map(({ setting, words, note }) => html`<li>${words}${note && html` <small>${note}</small>`} <code class="pro">${setting}</code></li>`)}</ul>
    <div class="pro">${table(["What", "Value"], [["Name of the rules", data.policy.label], ["Signed on", day(data.policy.issuedAt)], ["Count until", data.policy.expiresAt ? day(data.policy.expiresAt) : "No end"],
      ["Signed with", data.policy.signers.join(", ")]])}${cmd("amc managed show", "The same rules by their names, beside those of this workspace.")}</div></div>`,
  acts: {}
};
