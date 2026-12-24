// The parts of the settings page that are not settings of a person: copies, this computer, and where the workspace is run.
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { close, command } from "../self/parts.js";
import { backup, canMeasure, locations } from "./facts.js";

const MAKE = "amc backup create --workspace . --out copy.amcbackup";
const VERIFY = "amc backup verify copy.amcbackup";
const TRUST = "An unknown signing key can leave an unchanged copy marked untrusted. Use --pubkey with a key you trust.";

/** Without an account there are only the person's own settings: the server keeps the rest for people with a name. */
export const moreParts = ({ me }) => me.thisComputer ? [] : [
  { id: "records", title: "Copies and space", about: "Keep a copy of the workspace, and see what the records take up." },
  { id: "computer", title: "This AMC", about: "The version, a check of the set-up, and where things are." },
  { id: "workspace", title: "The workspace", about: "These settings count for everybody here. Each place says who may change them." }
];

const PLACES = [
  ["house-rules", "House rules", "Which AIs may work here, and what no agent may do."],
  ["users", "People and roles", "Who may sign in, and what each person may do."],
  ["integrations", "Connections", "AIs, tools and places for messages."],
  ["budgets", "Budgets", "How much an agent may use."],
  ["leases", "Leases", "Passes for agents, and when they end."],
  ["trust", "Trust", "Whose signatures count."],
  ["ops", "Maintenance", "How long records stay, and tidying up."]
];

const lines = (rows) => html`<ul class="y-lines">${rows.map(([title, text, control]) => html`<li><h3>${title}</h3><p>${text}</p>${control}</li>`)}</ul>`;
const said = (s) => s.message && html`<p data-result>${s.message}</p>`;

const PARTS = {
  records: (s) => html`${lines([
    ["Copies", html`${canMeasure(s.me) ? s.copy === undefined ? "Looking for a copy…" : backup(s.copy) : "An owner or operator can check the last copy."} Keep one on another computer.`,
      btn("How to make a copy", { act: "backup" })],
    ...(canMeasure(s.me) ? [["Space for records", "This reads the stored files and can take a while.", btn("Measure space", { act: "measure" })]] : [])
  ])}${said(s)}
    ${cmd(MAKE, "Makes a locked copy. AMC_BACKUP_PASSPHRASE_FILE names the file with its password.")}
    ${cmd(VERIFY, `Checks that copy with the same password. ${TRUST}`)}${cmd("amc maintenance stats", "How much space AMC uses.")}`,
  computer: (s) => html`${lines([
    ["Version", html`${s.version && `AMC ${s.version}. `}AMC does not look for a newer one.`, btn("Where to get AMC", { to: "https://agentmaturity.co/" })],
    ["Check this AMC", "The check covers the set-up, the keys and the running parts.", btn("Check this AMC", { act: "doctor", go: true })]
  ])}${said(s)}
    ${s.result?.length > 0 && html`<div class="pro block"><h3>What AMC checked</h3>
      ${table(["Result", "Check", "What to do"], s.result.map(row => [row?.status, row?.message, row?.fixHint]))}</div>`}
    <div class="pro block"><h3>Where things are</h3><div class="card">${table(["What","Where","Details"], locations(s.config, s.origin, s.studio))}</div>
      ${s.config === null && html`<p>AMC cannot read the workspace settings now.</p>`}${btn("Show gateway address", { act: "gateway" })}</div>
    ${cmd("amc doctor", "Checks the set-up, the keys and the running parts.")}${cmd("amc logs --lines 200", "The last 200 lines AMC wrote about itself.")}`,
  workspace: () => lines(PLACES.map(([path, title, text]) => [title, text, btn("Open", { to: `./${path}` })]))
};
export const morePart = (s, part) => PARTS[part]?.(s);

export function askForCopy({ ask }) {
  ask("Make a copy", "This works only in the terminal, on the computer where AMC runs. First write a password into a private file outside the workspace. Keep it away from the copy. Without it, nobody can open the copy.",
    html`${command("export AMC_BACKUP_PASSPHRASE_FILE=password.txt", "Replace password.txt with the path to that file.")}
      ${command(MAKE, "Run in the workspace. This makes a locked copy.")}${command(VERIFY, TRUST)}${close()}`);
}
