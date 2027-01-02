import { html } from "../look/html.js";
import { ico, needle } from "../look/icons.js";
import { btn, cmd } from "../look/kit.js";
import { back, lede } from "../look/parts/facts.js";
import { trustButton, trustStep } from "../folders/card.js";
import { notice, unavailable } from "../mine/common.js";
import { kinds } from "../mine/facts.js";
import { askOther, count, current, lineLimit, ofFolder, waitsFor } from "./facts.js";

const doors = s => html`<div class="n-doors" role="group" aria-label="Where do your things come from?">
  <button type="button" class="n-door" data-act="n-way" data-val="found" aria-pressed="${String(!s.paste)}">
    <strong>Claude Code and Codex</strong><small>Where AMC runs</small></button>
  <button type="button" class="n-door" data-act="n-way" data-val="paste" aria-pressed="${String(!!s.paste)}">
    <strong>Paste what any assistant knows about you</strong><small>ChatGPT, Claude, Gemini and others</small></button>
  <a class="n-door" href="./old-chats#bring"><strong>Old chats</strong><small>Read them here, and go on with one</small></a></div>`;

/** An instruction file as it is, for people who keep one text for all their AIs. */
const whole = (s, groups) => !s.paste && !s.readOnly && s.about?.allowed && !s.about.damaged && groups.flatMap((g, i) => g.items.map((item, n) =>
  item.kind === "instructions" && item.text != null && html`<div class="n-looked"><p><strong>${item.name}</strong> from ${g.name}, for every AI you chat with</p>
    <details id="n-whole-${i}-${n}"><summary class="n-see">Read it</summary><div class="n-read"><pre>${item.text}</pre></div></details>
    ${s.about.always?.text === item.text ? html`<p>This is your text now.</p>` : btn("Take it over as one text", { act: "n-whole", val: i + "-" + n })}</div>`));

const steps = s => html`<ol class="n-steps">
  <li class="n-step"><h2>Copy this text</h2><p class="paper n-ask">${askOther}</p>
    ${btn("Copy the text", { act: "amc-copy", val: askOther, icon: "copy" })}</li>
  <li class="n-step n-out"><h2>Send it to your other assistant</h2><span class="n-node">${ico("chat", 34)}</span>
    <p>ChatGPT, Claude, Gemini or another one. Ask for what it knows about you.</p></li>
  <li class="n-step"><h2><label for="n-answer">Paste its answer here</label></h2>
    <textarea id="n-answer" name="answer" class="n-answer" rows="8">${s.answer}</textarea>
    <p>AMC asks no AI and saves nothing until you choose the lines.</p>
    ${btn("Show me the lines", { act: "n-cut", go: true })}</li></ol>`;

const details = item => html`${item.text != null && html`<pre>${item.text}</pre>`}
  ${item.files.map(f => html`<p>${f.path} · ${f.bytes} bytes</p>`)}
  ${item.changed.map(t => html`<p>${t}</p>`)}
  ${item.leftOut.map(f => html`<p>${f.what} · ${f.why}</p>`)}
  ${item.kind === "tool" && html`<p>It has not started. Review the command and address before you copy it.</p>`}
  ${item.needsKey.map(k => html`<p>Save the key for ${k.name} as <code>${k.saveAs}</code>.</p>`)}`;

function editing(row) {
  return html`<li class="n-it n-line n-edit"><form data-act="n-keep" data-val="${row.key}">
    <label for="n-line-${row.key}">The words of this line</label>
    <textarea id="n-line-${row.key}" name="words" rows="3" required>${row.line.text}</textarea>
    <button type="submit" class="btn">Keep these words</button>
    ${btn("Cancel", { act: "n-edit", val: "" })}</form></li>`;
}

function itemView(s, row, depth) {
  if (s.edit === row.key) return editing(row);
  const { item, group, key, kind, line, blocked } = row;
  const label = line ? kinds[line.kind] : group.name;
  const main = html`<span><strong>${line ? line.text : item.name}</strong>
    ${line && !s.paste && html`<small>${item.kind === "instructions" ? "You told " + group.name : group.name + " noted this"}</small>`}
    ${line?.unsure && html`<small>The other assistant was guessing.</small>`}
    ${blocked && html`<small>${blocked}</small>`}</span>`;
  return html`<li class="n-it n-${kind} ${blocked && "no"}" style="--b:${Math.min(4, depth)}">
    <span class="n-label">${label}</span>
    ${blocked || s.readOnly ? html`<p class="n-tick">${main}</p>` : html`<button type="button" class="n-tick"
      role="checkbox" aria-checked="${String(!!s.picked[key])}" data-act="n-tick" data-val="${key}">
      <i class="n-box" aria-hidden="true">${ico("check", 18)}</i>${main}</button>`}
    ${line ? !s.readOnly && line.text != null && html`<button class="n-see" type="button" data-act="n-edit"
      data-val="${key}" aria-label="Change: ${line.text}">Change</button>` : html`
      ${item.warnings.map(t => html`<p class="n-warning">${t}</p>`)}
      <details id="n-file-${key}"><summary class="n-see">${kind === "tool" ? "Look at" : "Read"} ${item.name} ${ico("down", 18)}</summary>
        <div class="n-read">${details(item)}</div></details>`}</li>`;
}

function column(s, rows, kind) {
  const list = rows.filter(r => r.kind === kind);
  return html`<div class="n-col ${kind === "line" && "n-c1"}"><h2>${count(list.length, kind)}${kind === "line" && " about you"}</h2>
    <ul class="${kind === "tool" ? "n-plugs" : "n-pile"}">${list.map((row, i) => itemView(s, row, list.length - 1 - i))}</ul></div>`;
}

function stays(s, groups) {
  const left = groups.flatMap(g => g.items.filter(it => it.kind === "instructions" || it.kind === "note")
    .flatMap(it => [...it.leftOut, ...(!it.comes ? [{ what: it.name, why: it.why }] : [])]));
  if (!s.paste) left.push(...s.found.flatMap(p => p.stays.filter(f => !trustStep(f.why).asks).map(f => ({ what: p.name + " · " + f.what, why: f.why, hooks: f.what === "Hooks" }))));
  else left.push({ what: "The answer itself", why: "AMC keeps only the lines you copy." });
  return left.length > 0 && html`<section class="n-stays"><h2>Stays behind</h2><ul>
    ${left.map(f => html`<li>${ico("lock")}<p><strong>${f.what}</strong>${trustStep(f.why ?? "").words}${f.hooks && html` <a href="./hooks?take=1">Look at them</a>`}</p></li>`)}</ul></section>`;
}

function found(s, { groups, rows }) {
  const at = s.first ?? 0, chunk = rows.slice(at, at + 40);
  // What this folder has and AMC opens only after a yes. It is why many come here, so it does not wait at the end.
  const waits = s.paste ? "" : waitsFor(s.here, s.found.some(p => p.stays.some(f => trustStep(f.why).asks))), more = s.paste || waits ? [] : ofFolder(s.here);
  const empty = !rows.length && !s.pending && !s.errors?.length, nothing = empty && !waits && !more.length;
  return html`${!s.paste && html`${s.errors?.map(e => html`<p role="alert">${e}</p>`)}
      ${!nothing && html`<div class="n-looked"><p>${s.found.filter(p => p.items.length > 0).map(p => p.name + " · " + count(p.items.length, "thing")).join(", ") || "AMC found nothing to copy from Claude Code or Codex."}</p>
        ${s.pending ? html`<p role="status">Reading the next group…</p>` : btn("Look again", { act: "n-refresh" })}</div>`}
      ${!s.readOnly && s.found.filter(p => p.asks).map(p => html`<div class="n-looked"><p>${p.asks}</p>
        ${btn(p.asked ? "Ask Codex again" : "Ask Codex for its tool programs", { act: "n-codex", off: !!s.pending })}</div>`)}
      ${waits && html`<div class="n-looked"><p>${waits}</p>${!s.readOnly && trustButton()}</div>`}
      ${more.map(one => html`<div class="n-looked"><p><strong>${one.what} in this folder.</strong> ${one.why}</p>${btn(one.press, { to: one.to })}</div>`)}`}
    ${whole(s, groups)}
    ${s.paste && btn("Change the answer", { act: "n-reset" })}
    ${rows.length > 40 && html`<div class="actions">${btn("Previous", { act: "n-page", val: at - 40, off: at === 0 })}
      <span role="status">Showing ${at + 1} to ${at + chunk.length} of ${rows.length}</span>
      ${btn("Next", { act: "n-page", val: at + 40, off: at + 40 >= rows.length })}</div>`}
    ${rows.length ? html`<div class="n-cols ${s.paste && "n-one"}">
      ${column(s, chunk, "line")}${!s.paste && html`<div class="n-c2">${column(s, chunk, "skill")}${column(s, chunk, "tool")}</div>`}</div>` :
      nothing && html`<div class="n-empty"><span class="n-none" aria-hidden="true"><i></i><i></i><i></i></span>
        <h2>${s.paste ? "No lines to bring." : "Nothing is here."}</h2>
        ${!s.paste && html`<p>AMC looked for Claude Code and Codex on the computer it runs on. It found nothing to copy.</p>
          <div class="actions">${btn("Paste an answer instead", { act: "n-way", val: "paste" })}${btn("Look again", { act: "n-refresh" })}</div>`}</div>`}
    ${stays(s, groups)}`;
}

function slot(chosen, kind, name, already, waiting) {
  const n = chosen.filter(row => row.kind === kind).length;
  return html`<li class="n-slot n-s-${kind}"><span class="n-edges" aria-hidden="true">
    ${Array.from({ length: Math.min(3, n) }, (_, i) => html`<i class="next" style="--k:${i}"></i>`)}</span>
    <div class="n-div"><h3>${name}</h3><p><strong>${count(n, kind)}</strong>
      <span class="n-far">${already != null ? already + " here already." + (waiting ? " " + waiting + (waiting === 1 ? " waits" : " wait") + " for your yes." : "") :
        kind === "line" ? "You choose each line." : kind === "skill" ? "Each copy waits for review." : "Nothing starts."}</span></p></div></li>`;
}

function destination(s, { chosen }) {
  const amount = chosen.length, lines = chosen.filter(row => row.line).length;
  const limit = lineLimit(s.about, lines), picking = !s.paste || s.pasted;
  return html`<section class="n-amc deep" aria-label="AMC"><ul class="n-slots">
    ${slot(chosen, "line", "About you", s.about?.damaged ? null : s.about?.lines.length)}
    ${slot(chosen, "skill", "Skills", s.skills?.filter(one => one.state === "ready").length, s.skills?.filter(one => ["waiting", "changed"].includes(one.state)).length)}${slot(chosen, "tool", "Tools")}</ul>
    <div class="n-front"><p class="n-name">${needle(30)}AMC</p>
    ${limit && html`<p role="alert">${limit}</p>`}
    ${!s.readOnly && picking && btn(amount ? "Copy " + count(amount, s.paste ? "line" : "thing") : "Tick what you want",
      { act: "n-copy", go: true, off: !amount || !!limit || !!s.edit || (!s.paste && !!s.pending) })}
    <p class="n-far">Lines you keep can go to the AI you chat with. Your choices of AI stay with AMC.</p>
    </div></section>`;
}

export function review(chosen) {
  return html`<h2 tabindex="-1">Copy these things?</h2>
    <p>Read each instruction and command. Check other files yourself. AMC can miss a key. Lines you keep can go to your AIs.</p>
    ${chosen.map(r => html`<section><h3>${r.group.name} · ${r.line ? kinds[r.line.kind] : r.item.name}</h3>
      ${r.line ? html`<p>${r.line.text}</p>` : html`${r.item.warnings.map(w => html`<p>${w}</p>`)}${details(r.item)}`}</section>`)}
    <div class="actions">${btn("Copy now", { act: "n-apply", go: true })}${btn("Not now", { act: "amc-shut" })}</div>`;
}

export function bringView(s) {
  const fallback = unavailable(s, "Bring your things");
  if (fallback) return fallback;
  const data = current(s);
  return html`<div class="n-top">${back("./integrations", "Connections")}
    ${lede("You used another assistant?", "Bring your things.", "You see everything first. Nothing changes in the other program.")}</div>
    ${notice(s)}${s.results?.map(line => html`<p>${line}</p>`)}
    ${s.receipts.length > 0 && html`<div class="actions">${!s.readOnly && btn("Take it all back", { act: "n-back" })}
      ${btn("See the lines about you", { to: "./about-you" })}${btn("Read the skills", { to: "./skills" })}
      ${s.tools ? btn("Look at the tool programs", { to: "./integrations?view=servers" }) : btn("Open Connections", { to: "./integrations" })}</div>`}
    <div class="n-room" data-lamp="1"><div class="n-path" aria-hidden="true"><svg viewBox="0 0 440 170"><path d="M6 168C60 10 330 -20 396 166"/></svg></div>
      <div class="n-other">${doors(s)}<section class="n-body" aria-label="From your other assistant">
        ${s.paste && !s.pasted ? steps(s) : found(s, data)}</section>
        <p class="n-near n-then">Lines you keep can go to the AI you chat with. Your choices of AI stay with AMC.</p></div>${destination(s, data)}</div>
    <section class="pro"><h2>Preview in the terminal</h2>
      ${[".claude", ".codex"].map(dir => cmd("amc import ~/" + dir + " --skills-and-settings", "Copies nothing"))}</section>`;
}
