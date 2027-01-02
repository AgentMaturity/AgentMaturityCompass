// What a real job needs besides answers: an AI, other people, a server. Each says only what AMC knows now.
import { onYourOwn } from "../a4Plain.js";
import { companyOf } from "../chat/ais.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { pic } from "./pics.js";

/** The company or the program behind an AI, by the name that the chats use. */
export function named(id) {
  if (id === "stub") return "made-up answers, no AI";
  const name = companyOf({ provider: id });
  return name === id ? `${id[0].toUpperCase()}${id.slice(1)}` : name;
}
/** The AI of a plan, which keeps it as "company:model", in words. */
export const aiWords = (value) => (value === "stub" ? "Made-up answers. No AI runs." : /^[\w-]+:\S+$/.test(value) ? `${named(value.split(":")[0])}, ${value.slice(value.indexOf(":") + 1)}` : value);
export const listed = (names, last = "and") => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} ${last} ${names.at(-1)}`);

/** `ais` and `people` are undefined while AMC looks them up, and null when it could not. `usual` is the AI that Setup proposes. */
function anAi(ais, usual, project) {
  if (project && project.stage !== "aspire") return ["The second part, Setup, names its AI. You change it there.", null];
  if (ais === undefined) return ["AMC looks which AI is connected.", null];
  if (usual) return [`Your usual AI is ${usual}. This agent uses it too, until you choose another in the second part, Setup.`, null];
  if (ais === null) return ["AMC could not look up which AI is connected.", btn("Open Connections", { to: "./integrations" })];
  const keys = ais.filter((ai) => !ai.local && ai.credential?.configured === true).map((ai) => named(ai.id));
  if (keys.length) return [`${listed(keys)} ${keys.length > 1 ? "have" : "has"} a key here. You choose one in the second part, Setup.`, null];
  return ["No online AI has a key here yet. An AI that runs on this computer, like Ollama, needs none.", btn("Choose an AI", { to: "./integrations" })];
}

const canSayYes = (user) => user.status === "ACTIVE" && user.roles.some((role) => role === "APPROVER" || role === "OWNER");
/** An owner sees names. Everybody else gets a number from the server, or nothing. */
export function otherPeople(people, me, count, rules) {
  if (Array.isArray(people)) {
    const others = people.filter((user) => user.userId !== me?.userId && canSayYes(user)).map((user) => user.username);
    return others.length ? [`${listed(others.slice(0, 3))}${others.length > 3 ? ` and ${others.length - 3} more` : ""} can say yes to a plan.`, null]
      : [`With a low or medium risk you need nobody else at first. ${onYourOwn(rules)}`, btn("Invite someone", { to: "./users" })];
  }
  if (!Number.isSafeInteger(count)) return ["AMC could not count the people in this workspace.", null];
  return [count > 1 ? `${count} people can sign in here. An owner decides who may say yes.` : "Nobody else can sign in here yet. An owner can invite people.", null];
}

const aServer = (start) => (start?.deployFromHere === true ? ["AMC runs on a server here, so an agent can go live from here.", null]
  : ["Here you can define the job, the setup and the rules. Real work runs on a server.", btn("See what it needs", { act: "server" })]);

export function needs({ ais, usual, people, me, workspace, project }) {
  const three = [["key", "An AI", anAi(ais, usual, project)], ["people", "Other people", otherPeople(people, me, workspace.start?.people, workspace.start?.gateRules)], ["server", "A server", aServer(workspace.start)]];
  return html`<section class="m-real"><h2>What a real job also needs</h2><div class="glass m-needs">${three.map(([picture, title, [text, more]]) =>
    html`<div>${pic(picture, 26)}<h3>${title}</h3><p>${text}</p>${more}</div>`)}</div></section>`;
}
/** The server's own steps, with its commands as code. */
export const serverBox = (text) => html`<h2>Real work needs a server</h2><p>An agent cannot move yet. You make it once more on the server.</p>
  <p>${String(text ?? "AMC could not say what the server needs.").split("`").map((part, at) => (at % 2 ? html`<code>${part}</code>` : part))}</p>`;
