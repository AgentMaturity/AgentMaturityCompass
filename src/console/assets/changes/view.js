// How the changes look: who stands behind them, one group for each file, and its lines in one column or in two.
import { checksView } from "./checks.js";
import { known, madeUp, nameOf } from "../chat/ais.js";
import { moment } from "../chat/turns.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, seg } from "../look/kit.js";
import { back, lede } from "../look/parts/facts.js";
import { pairsOf, rowsOf } from "./lines.js";
import { filesView } from "./files.js";
import { firstLine, openButtons } from "./open.js";
import { SERVER } from "./pullRequest.js";
import { placeOf } from "./remarks.js";
import { copyPart } from "./takeOver.js";

const OPEN_AT_ONCE = 8;
const many = (number, one, more = `${one}s`) => `${number} ${number === 1 ? one : more}`;
const listed = (words) => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

const SIGNS = { new: ["+", "New: "], old: ["−", "Gone: "], same: ["", ""], end: ["", ""] };
const sign = (kind) => html`<td class="h-sign"><span aria-hidden="true">${SIGNS[kind][0]}</span><span class="sr">${SIGNS[kind][1]}</span></td>`;
/** The number of a line is the button for a remark. One of them stands in the tab order, the arrows reach the others. */
const numberCell = (row, number, { at, first }, cls = "") => html`<td class="h-no${cls}">${number === null || at === undefined ? number
  : html`<button type="button" class="h-plus" data-act="h-line" data-val="${placeOf(at, row)}" tabindex="${row === first ? 0 : -1}" aria-label="${row.now === null ? "Old line" : "Line"} ${number}, write a remark">${number}</button>`}</td>`;
const line = (row, number, where) => html`${numberCell(row, number, where)}${sign(row.kind)}<td class="h-text">${row.words}</td>`;
const gap = (columns) => html`<tr class="is-gap"><td colspan="${columns}"><span aria-hidden="true">⋯</span><span class="sr">Some lines did not change.</span></td></tr>`;

const oneColumn = (rows, where) => rows.map((row) => row.kind === "gap" ? gap(3) : html`<tr class="is-${row.kind}">${line(row, row.now ?? row.old, where)}</tr>`);
/** A line that did not change stands on both sides. Its button is on the right one. */
const half = (row, side, where) => row === null ? html`<td class="h-none" colspan="3"></td>`
  : html`${numberCell(row, row[side], side === "old" && row.now !== null ? {} : where, ` is-${row.kind}`)}<td class="h-sign is-${row.kind}"><span aria-hidden="true">${SIGNS[row.kind][0]}</span><span class="sr">${SIGNS[row.kind][1]}</span></td><td class="h-text is-${row.kind}">${row.words}</td>`;
const twoColumns = (rows, where) => pairsOf(rows).map(([left, right]) => left?.kind === "gap" ? gap(6) : html`<tr>${half(left, "old", where)}${half(right, "now", where)}</tr>`);

/** The lines of one file. A table, so that a screen reader can go through it line by line. `at`: the place of the file in the list, for remarks. */
export function linesView(file, side, at) {
  const rows = rowsOf(file.text), where = { at, first: rows.find((row) => row.now !== null || row.old !== null) };
  return html`<div class="h-frame" tabindex="0" role="region" aria-label="Lines of ${file.path}"><table class="h-lines${side && " is-two"}">
    <colgroup>${(side ? [1, 2] : [1]).map(() => html`<col class="h-c-no"><col class="h-c-sign"><col>`)}</colgroup>
    ${side && html`<thead class="sr"><tr><th colspan="3" scope="colgroup">Before</th><th colspan="3" scope="colgroup">After</th></tr></thead>`}
    <tbody>${side ? twoColumns(rows, where) : oneColumn(rows, where)}</tbody></table></div>`;
}

const counts = ({ added, removed }) => added === null || removed === null ? "" : html`<span class="h-count">${
  (added > 0 || removed === 0) && html`<b class="is-new">+${added}<span class="sr"> new lines</span></b>`}${removed > 0 && html`<b class="is-old">−${removed}<span class="sr"> lines gone</span></b>`}</span>`;

/** "Answer 3, by Claude. Sam said yes at 14:02. Checks passed." What the record does not say is left out. */
export function behind(file, facts) {
  if (!file.answers.length) return "";
  const mine = facts.filter(({ answer }) => file.answers.includes(answer));
  const writers = [...new Set(mine.filter(({ provider }) => provider && !madeUp({ provider })).map((one) => nameOf(known(one))))];
  const yes = [...new Map(file.yes.map((one) => [one.name, one])).values()].map(({ name, at }) => `${name} said yes ${moment(at)}.`);
  const checks = mine.at(-1)?.checks; // of the newest answer that changed this file
  return [`${file.answers.length === 1 ? "Answer" : "Answers"} ${listed(file.answers.map(String))}${writers.length ? `, by ${listed(writers)}` : ""}.`,
    mine.some(madeUp) && "Made-up data. No AI ran.", ...yes, checks && (checks === "passed" ? "Checks passed." : "Checks failed.")].filter(Boolean).join(" ");
}

const isBack = (time) => html`<p class="soft">Back since ${moment(time).slice(3)}.</p>`;
const KIND = { new: "New file", removed: "Removed", changed: "" };
function fileView(file, at, { data, side, scope, owner, opens }) {
  const goesBack = owner && scope !== "git" && data.files.length > 1 && !data.copyGone, there = !data.copyGone && (file.back ? file.kind !== "new" : file.kind !== "removed");
  const words = behind(file, data.facts ?? []);
  return html`<li><details class="h-file" id="h-file-${at}"${data.files.length <= OPEN_AT_ONCE && html` open`}>
    <summary><h2><bdi>${file.path}</bdi></h2>${KIND[file.kind] && html`<span class="h-kind">${KIND[file.kind]}</span>`}${counts(file)}</summary>
    ${words && html`<p class="soft">${words}</p>`}
    ${file.edits && html`<p class="soft">The file changed again since. These are the single changes of the AI, one after the other.</p>`}
    ${file.why && html`<p>${file.why}</p>`}
    ${file.text && linesView(file, side, at)}
    ${file.cut && html`<p class="soft">More lines changed than AMC shows here. Open the file to see them all.</p>`}
    ${(goesBack || there) && html`<div class="h-do">${there && openButtons(file.path, firstLine(file.text), opens)}${file.back ? data.files.length > 1 && isBack(file.back) : goesBack && btn(html`Put back<span class="sr"> ${file.path}</span>`, { act: "h-back", val: file.path })}</div>`}
  </details></li>`;
}

const total = (files, key) => files.reduce((sum, file) => sum + (file[key] ?? 0), 0);

function headline({ scope, answer, data }) {
  const files = data?.files ?? [], what = scope === "git" ? data?.folderCopy ? "Everything new in the copy." : "All open changes in the Git folder." : scope === "chat" ? "What this chat changed." : `What answer ${answer} changed.`;
  if (!data) return lede(what, "AMC cannot show it.");
  if (!files.length) return lede(what, scope !== "git" ? "No file." : data.folderCopy ? "Your folder has it all." : "Every change is in a commit.",
    scope === "git" ? "" : "AMC lists what its own file tools changed.");
  const sum = { added: total(files, "added"), removed: total(files, "removed") };
  return html`${lede(what, `${many(files.length, "file")}${data.more ? " and more" : ""}.`)}<p class="h-sum">${counts(sum)}</p>`;
}

const others = ({ otherSteps }) => otherSteps > 0 && html`<p class="h-note">The AI also took ${many(otherSteps, "other step")}, such as a command or a helper. What these changed is not in this list.${
  html`<span class="pro"> All open changes shows that too, if this is a Git folder.</span>`}</p>`;

/** The steps of a copied chat came along, but the record of its changes belongs to the first chat. */
const before = ({ scope, data, agent }) => scope !== "git" && data?.copyOf && html`<p class="h-note">This chat is a copy. What changed before the copy stands <a href="./changes?${
  new URLSearchParams({ ...(agent !== "default" && { agent }), chat: data.copyOf })}">in the chat it comes from</a>.</p>`;

const quoted = (path) => `'${path.replaceAll("'", "'\\''")}'`;
/** For an owner in a terminal: the same files, back to the same point. */
const command = ({ back, files, folderCopy }) => `amc session rewind ${back.session} --to-turn ${back.toTurn}${files.map(({ path }) => ` --file ${quoted(folderCopy ? `.agents/copies/${folderCopy}/${path}` : path)}`).join("")}`;

/** What goes to a server comes after the commit, when no change is open any more. In Simple it stands behind one quiet line. */
const toServer = [btn("Prepare a pull request…", { act: "h-pr" }), btn("Send my branch…", { act: "h-pr", val: "send" })];
const onward = toServer.map((one) => html`<span class="pro">${one}</span>`);
const quietOnward = html`<details class="simple-only soft"><summary>Send your work to GitHub or GitLab</summary>
  <p class="h-hint">Commit your files first. “Send my branch” puts your commits there. “Prepare a pull request” asks others to look at them.</p><div class="h-all">${toServer}</div></details>`;
/** What became of the commit, and what went where. */
const madeNote = ({ commit, record, sent }) => html`<p class="h-note" data-result role="status">${record !== undefined && `${commit ? `Commit ${commit.slice(0, 10)}` : "The commit"} is made. `}${sent
  ? html`Your branch <strong><bdi>${sent.branch}</bdi></strong> went to ${SERVER[sent.host]}, to <strong><bdi>${sent.owner}/${sent.repository}</bdi></strong>. Its latest commit there is ${sent.commit.slice(0, 10)}.`
  : "Nothing was sent anywhere."}${record === null && " AMC could not write the last row of its record about it."}</p>`;

/** What to do with these files. The review is a normal question: `/review` with the number of the answer, or with the word git.
 *  Who may put files back sees that button too. Everybody else reads whom to ask. */
function doing({ scope, data, owner, done }) {
  if (!data?.files.length) return data && !data.working && !data.folderCopy && owner && (data.git || scope === "git") ? html`<div class="h-all">${onward}</div>${quietOnward}` : "";
  const canGoBack = scope !== "git" && data.back && !data.copyGone, left = data.files.filter(({ back: since }) => !since), since = Math.max(...data.files.map((file) => file.back ?? 0));
  return html`${done && canGoBack && html`<p class="h-note" data-result role="status">${done.back.length > 0 && html`${done.back.length === 1 ? "This file is" : "These files are"} back: ${done.back.join(", ")}. The message field of your chat holds a sentence that tells the AI. `}${
    done.left.length > 0 && `AMC could not put back ${done.left.join(", ")}, because it changed at that moment.`}</p>`}
    <div class="h-all">${!left.length ? isBack(since) : html`${!data.working && btn("Let an AI review this", { act: "h-review", val: scope })}${
      canGoBack && owner && btn(data.files.length === 1 ? "Put it back" : left.length < data.files.length ? "Put the rest back" : "Put all back", { act: "h-back", val: "" })}`}${
      !data.working && !data.copyGone && owner && html`${!data.folderCopy && html`<span class="${data.hasChecks ? "" : "pro"}">${btn("Run my checks", { act: "h-checks" })}</span>`}${left.length > 0 && html`<span class="${data.git ? "" : "pro"}">${btn("Commit these files…", { act: "h-commit" })}</span>${!data.folderCopy && onward}`}`}</div>
    ${!data.working && !data.copyGone && owner && data.git && !data.folderCopy && quietOnward}
    ${!data.working && left.length > 0 && html`<p class="soft h-hint">“Let an AI review this” sends these changes to the AI of this chat as your next question.</p>`}
    ${left.some(({ text }) => text) && html`<p class="soft h-hint">Press the number of a line to write a remark for the AI.</p>`}
    ${canGoBack && !owner && left.length > 0 && html`<div class="h-note"><p>Only an owner of this workspace can put files back. Ask one, or run this command in the folder of this chat.</p><div class="cmd"><code>${command(data)}</code><button type="button" class="icon-btn"
      data-act="h-back-copy" data-val="${command(data)}" aria-label="Copy the command">${ico("copy", 18)}</button></div></div>`}`;
}

export function changesView(state) {
  const { chat, agent } = state;
  return html`${back(`./chat?${new URLSearchParams({ ...(agent !== "default" && { agent }), chat })}`, "Back to the chat")}
    <div class="h-tabs">${seg("h-tab", state.tab ?? "changes", [["changes", "What changed"], ["files", "Files"]], "What this page shows")}</div>
    ${state.reading && html`<p class="soft">One moment. AMC reads the files.</p>`}
    ${state.tab === "files" ? filesView(state) : changesPart(state)}`;
}

function changesPart(state) {
  const { answer, scope, side, data, failure, made } = state;
  const scopes = [answer && ["answer", `Answer ${answer}`], ["chat", "Whole chat"], ["git", data?.folderCopy ? "Whole copy" : "All open changes"]].filter(Boolean);
  return html`${headline(state)}
    <div class="h-tools">${answer && html`<div class="${data?.files.length || scope !== "answer" ? "pro" : ""}">${seg("h-scope", scope, scopes, "What to show")}</div>`}
      ${!answer && html`<div class="pro">${seg("h-scope", scope, scopes, "What to show")}</div>`}
      ${data?.files.length > 0 && html`<div class="pro h-side">${seg("h-side", side ? "two" : "one", [["one", "One column"], ["two", "Two columns"]], "How to show it")}</div>`}</div>
    ${failure && html`<p role="alert">${failure}</p><div class="actions">${btn("Try again", { act: "h-scope", val: scope })}</div>`}
    ${data?.working && html`<p class="h-note">The AI still works in this chat, so more can come. ${btn("Look again", { act: "h-scope", val: scope, quiet: true })}</p>`}
    ${made && madeNote(made)}
    <div id="h-gone"></div>
    ${copyPart(state)}
    ${data && others(data)}
    ${before(state)}
    ${doing(state)}
    ${checksView(state.checks)}
    <ol class="h-files">${data?.files.map((file, at) => fileView(file, at, state))}</ol>
    <div id="h-tray"></div>`;
}
