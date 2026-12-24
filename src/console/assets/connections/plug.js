import { html } from "../look/html.js";
import { btn, cmd, seg } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { dial } from "../look/parts/dial.js";
import { installed } from "../home/routes.js";
import { outlet } from "./art.js";
import { again, back, command, info, lede, open, plug } from "./parts.js";
import { canManage, ends } from "./review.js";
import { when } from "./facts.js";

const ways = [
  ["key", "An AI", "ChatGPT, a key, OpenRouter, or an AI on this computer.", "You ask it in Chat.", "./connect?what=ai"],
  ["terminal", "An agent I already have", "Claude Code, Codex or your own program.", "AMC records what it reports.", "./connect?what=agent"],
  ["folder", "A tool for agents", "A folder or a web address.", "Agents use it under your rules.", "./connect?what=tool"],
  ["bell", "Messages to people", "A web address from Microsoft Teams.", "People decide in AMC.", "./integrations?view=messages"],
  ["box", "My things from another assistant", "Skills and settings.", "See what can come first.", installed("bring") ? "./bring" : "./connect?what=bring"]
];

export function wall(s, { ai, known }) {
  return html`${back}<div class="l-top">${lede("What do you want to connect?", "",
    known[0] && !ai.length && s.keys ? "Not sure? Start with an AI. Agents need one to work." : "")}</div>
    <nav class="l-wall" aria-label="What you can connect">${ways.map(([icon,name,text,why,to],i) =>
      html`<a class="l-way ${!i && "l-main"}" href="${to}" ${!i && html`data-lamp="1"`}>${outlet(icon)}
        <span class="l-wayt"><strong>${name}</strong><span>${text}</span><span class="soft">${i && s.me.thisComputer ? "This needs an account." : why}</span>
        <span class="${i ? "l-cue" : "btn go big"}" aria-hidden="true">${i === 4 ? "Bring them" : "Connect"}</span></span></a>`)}</nav>
    ${cmd("amc credentials list","Names of keys")}
    ${cmd("amc mcp list","Tool programs")}${cmd("amc integrations status","Messages")}${cmd("amc import . --skills-and-settings","Preview this folder") }`;
}

export const bring = () => html`${back}${lede("Bring your things from another assistant.", "", "In Terminal, open the folder with your skills and settings.")}
  <div class="block l-bring" data-lamp="1">${command("amc import . --skills-and-settings")}
    <p>This only shows what AMC found. It copies nothing. To copy the skills for review, add <code>--write</code>. Settings stay behind.</p>
    ${btn("Back to Connections", { to: "./integrations", go: true })}</div>`;

const config = { "claude-code": ".claude/settings.local.json", codex: ".codex/hooks.json", pi: ".pi/extensions/amc.js",
  "gemini-cli": ".gemini/settings.json" };
const languages = [["python-amc-sdk","Python"],["generic-cli","Node"],["langchain-python","LangChain"],["langgraph-python","LangGraph"],["crewai-cli","CrewAI"]];
const trust = "Start Codex in this folder and trust it. Type /hooks there. Trust the hooks that start with “AMC records”.";
const keeps = "AMC keeps the name of the tool, for a command the name of the program, the AI when the tool tells it, the time and a fingerprint. It does not keep prompts, the rest of a command, or any text.";
const folder = "Open Terminal in the folder where this AMC works. Use the program in that same folder.";
const own = { name: "My own program", provider: "own" };

export function installation(s, p) {
  if (p.provider === "own") {
    const id = s.language || languages[0][0];
    return `amc adapters configure --agent default --adapter ${id} --route /openai --model gpt-4o-mini
amc adapters run --agent default --adapter ${id} -- ${id === "generic-cli" ? "node agent.js" : "python3 main.py"}`;
  }
  if (!Object.hasOwn(config,p.provider)) return "";
  const mode = s.mode === "control" && p.control ? "control" : "observe";
  return `amc connect hooks install --provider ${p.provider} --mode ${mode}${s.dry ? " --dry-run" : ""}`;
}

function scene(s, p, text) {
  const watch = reviewed(p), last = watch ? s.arrived : p.h?.evidence.lastEvent;
  return html`<div class="u-side"><div class="u-scene ${last && "on"}" data-lamp="1.15"><div class="u-disc">
    ${dial({ id: "watch", done: 2, next: last ? 2 : 24, size: 420, look: last ? "" : "gone" })}</div>
    <svg class="u-cable" viewBox="0 0 200 260" aria-hidden="true"><path d="M44 260C44 214 48 194 92 194"/></svg>
    <i class="u-plug" aria-hidden="true"></i><i class="u-sock" aria-hidden="true">${ico("eye",28)}</i>
    <section class="u-term" aria-label="${p.name}"><div class="u-bar">${ico("computer")} <span>${watch ? p.name : "Terminal"}</span>
      <b>${watch ? last ? "Record received" : s.waitUntil ? "Waiting for a record" : "What AMC keeps" : p.name}</b></div>
    ${!watch && !s.letter && html`<pre class="u-code pro"><code>${text}</code></pre>`}</section></div>
    ${(watch || s.letter) && html`<div class="paper u-letter"><p>${watch ? keeps : text}</p></div>`}
    ${!watch && last && html`<div class="paper l-record">${info([["Last verified event",when(last.observedAt,s.now)],["Fingerprint",last.eventHash]])}</div>`}</div>`;
}

function setup(p, control) {
  const app = p.provider;
  if (app === "own") return html`<p>Replace the model and start command with yours. AMC sees only questions sent through its address.
    Your program gets a temporary pass. Start it again for a new one.</p>
    ${cmd("amc connect --print-env --runtime otel","For programs that send traces")}`;
  const remove = `amc connect hooks remove --provider ${app}`;
  return html`<section class="u-what"><div class="paper u-files"><h2>What changes on this computer</h2><p>These are examples. Use “See it first” for the exact list.</p>
    <ul>${[config[app],".gitignore", ...["lease","json","json.sig"].map(ext => `.amc/hooks/${app}.${ext}`),
      ...control ? [".amc/approval-policy.yaml",".amc/approval-policy.yaml.sig"] : []].map(path =>
      html`<li><code>${path}</code>${path.includes("approval-policy") && "Only if missing"}</li>`)}</ul></div>
    <div class="u-aside"><p>${keeps}</p><p>${p.fig || "The usual pass lasts seven days."} To renew it, remove it and install it again.</p>
    <p>${control && app === "pi" ? "Only Pi with the extension loaded can refuse actions." : control ? "When AMC is down or the pass ends, actions are refused." : "When AMC is down or the pass ends, the program can go on without records."}
      ${control && app === "claude-code" && "Claude Code also refuses questions."}</p>
    <h3>Take it out again</h3>${cmd(remove+" --dry-run","Preview removal")}${cmd(remove,"Stop watching")}
    ${cmd(`amc connect hooks status --provider ${app}`,"Is it installed?")}${cmd(`amc connect hooks health --provider ${app}`,"Check records")}</div></section>`;
}

const reviewed = p => ["claude-code","codex"].includes(p.provider);
const ownerOnly = html`<p>Only the owner on the computer running AMC can change how AMC watches a program.</p>`;

function terminal(command,provider) {
  if (!command) return "";
  // Keep the quoting from Studio, including quotes inside workspace names.
  const at = command.command.indexOf(" --workspace ");
  if (at < 0) return "";
  const line = op => `amc connect hooks ${op} --provider ${provider}${command.command.slice(at)}`;
  return html`<p>${command.instruction}</p>
    ${cmd(command.command+" --dry-run","Preview installation")}
    ${cmd(command.command,"Install or renew for the selected agent")}
    ${btn("Copy a message for the person who builds your agents",{
      act:"amc-copy",val:`${command.instruction}\n${command.command}\n${provider === "codex" ? trust : "Use Claude Code in this folder."}\n${keeps}`
    })}
    ${cmd(line("status"),"Check the installation")}
    ${cmd(line("health"),"Check records")}
    ${cmd(line("remove")+" --dry-run","Preview removal")}${cmd(line("remove"),"Stop watching")}`;
}

function watchForm(s,p) {
  if (!canManage(s)) return ownerOnly;
  if (!p.h) return html`<p>${p.text}</p>${again()}`;
  const installed = p.installed;
  const current = p.h.agentId || s.agentId || "default";
  const agents = [...new Set(["default", ...s.fleet?.agents.map(a=>a.id) ?? [],current])];
  const op = installed ? s.editWatch : "install";
  const action = (label,val) => btn(label,{act:"watch",val});
  return html`<form class="l-watch" data-act="watch" data-val="${op}" data-provider="${p.provider}" autocomplete="off">
    <div ${installed && "data-result"}><h2><label for="program-folder">Which folder?</label></h2>
    <p>${installed ? "This page does not keep the program folder. Type it once more." :
      html`Enter the path of the folder where you use ${p.name}. For example, <code>${s.platform?.startsWith("Win") ? "C:\\Users\\alex\\Clinic" : "~/Clinic"}</code>.`}</p>
    <input class="l-input" id="program-folder" name="programDir" required maxlength="4096" value="${s.programDir || ""}" aria-describedby="path-help">
    <p id="path-help" class="soft">${s.platform?.startsWith("Mac") ? "Open the folder in Finder, then press Option, Command and C to copy its path." :
      s.platform?.startsWith("Win") ? "Shift and right click, then Copy as path." : "Paste the full path or start with ~/ for your home folder."}</p></div>
    ${installed ? html`<input type="hidden" id="watch-agent" name="agentId" value="${current}">` : html`<div>
    <h2><label for="watch-agent">Which agent?</label></h2>
    <select id="watch-agent" name="agentId" class="l-input">
      ${agents.map(id=>html`<option value="${id}" ${id===current && "selected"}>${id}</option>`)}
    </select>
    ${s.fleet === null && html`<p>AMC could not list your agents. You can use default.</p>`}</div>
    <div><h2>What may AMC do?</h2><p>Only watch. The program can keep working if AMC stops.</p>
    ${!p.control && html`<p>AMC cannot refuse actions here.</p>`}
    ${p.control && html`<p>AMC can refuse actions only in its own trusted folder with a supported version of Claude Code.</p>`}</div>`}
    <div class="actions">
      <button type="submit" class="btn go">Show me what changes</button>
      ${!installed && p.control && action("Check if AMC can refuse actions here","control")}
      ${installed && btn("Go back",{act:"editWatch",val:""})}
    </div>
    <div class="pro">${action("Show the Terminal command","command")}
      ${terminal(s.command,p.provider)}</div>
  </form>`;
}

function program(s,p,all) {
  return html`${back}<div class="u-ai u-ag u-post">
    <div class="u-top">${lede("You have an agent.", "Let AMC watch it.")}</div>
    <div class="u-list">${seg("app",s.app,all.map(a => [a.provider,a.name]),"Which program?")}
      ${p.installed ? btn("Open " + p.name,{to:open(p.id),go:true}) : watchForm(s,p)}
      ${!p.installed && !canManage(s) && btn("Back to Connections",{to:"./integrations",go:true})}
    </div>${scene(s,p)}</div>`;
}

export function started(s) {
  const codex = s.app === "codex", name = codex ? "Codex" : "Claude Code";
  return html`${back}<div class="u-ai u-ag">
    <div class="u-top">${lede("Watching " + name + ".", "", ends(s.watchExpiry))}</div>
    <div class="u-list"><ol class="u-steps">
      <li class="l-done"><span class="sr">Done. </span>The file is in the folder.</li>
      <li class="${s.arrived ? "l-done" : ""}">${s.arrived && html`<span class="sr">Done. </span>`}${codex ?
        html`Open Codex in that folder and trust the hooks: type <code>/hooks</code>. ${btn("Copy",{act:"amc-copy",val:"/hooks",icon:"copy"})}` :
        "Open Claude Code in that folder."}</li>
      <li class="${s.arrived ? "l-done" : ""}" data-result>${s.arrived ? s.result :
        html`Ask ${name} something.<p class="soft">${s.waitUntil ? "Nothing has arrived yet." : s.result}</p>`}</li>
    </ol><div class="actions">${s.arrived && btn("Open Evidence",{to:"./evidence",go:true})}
      ${btn("Open the program",{to:open("hook:"+s.app),go:!s.arrived})}</div></div>
    ${scene(s,{provider:s.app,name})}</div>`;
}

export function agent(s, { watched }) {
  const all = [...watched, own], p = all.find(a => a.provider === s.app);
  if (!p || !installation(s,p)) return html`${back}${lede("AMC could not find that program.")}${again()}`;
  if (reviewed(p)) return program(s,p,all);
  const mine = p === own, control = p.control && s.mode === "control";
  const next = mine ? "Change the model and the last command to match your program." : `Use ${p.name} in this folder.`;
  const text = s.letter ? `Connect ${p.name} to AMC. ${folder}\n${installation({ ...s, dry:false },p)}\n${next}\n${mine ? "AMC sees questions sent through its address." : keeps}` : installation(s,p);
  return html`${back}<div class="u-ai u-ag"><div class="u-top">${lede("You have an agent.", "Let AMC watch it.")}</div>
    <div class="u-list">${seg("app",s.app,all.map(a => [a.provider,a.name]),"Which agent?")}
    ${mine ? seg("language",s.language || languages[0][0],languages,"Language") :
      p.control && seg("mode",s.mode || "observe",[["observe","Only watch"],["control",p.controlLabel]],"What may AMC do?")}
    <p>${folder}
    ${s.app === "pi" && "Pi loads the extension only in a trusted folder."}</p>
    ${!mine && html`<p>${control && s.app === "pi" ? "Only a Pi session that loads the extension can ask AMC before acting." : control ? `AMC refuses what your rules forbid. After a yes, ${p.name} must try again. Tried with ${p.qualifiedVersions.join(", ")}.` :
      "AMC only watches. It cannot refuse an action."} ${s.health && p.text}</p>`}
    ${p.installed && btn("Open " + p.name, { to: open(p.id) })}
    ${s.dry && html`<p>This shows what would change and writes nothing.</p>`}
    <div class="actions">${btn(s.letter ? "Copy a message for the person who builds your agents" : mine ? "Copy both lines" : "Copy the line",
      { act:"copySetup", val:text, go:true })}
    ${!mine && !s.letter && btn(s.dry ? "Show the real line" : "See it first", { act:"dry" })}
    ${btn(s.letter ? "Show the line" : "Write a message instead", { act:"letter" })}</div>
    ${(!mine || s.copiedAt) && btn("Look for a record", { act:mine ? "ownRecord" : "check", val:p.provider })}</div>
    <ol class="u-steps"><li>${s.letter ? "Send the message yourself." : "Paste the command in Terminal."}</li><li>${next}</li></ol>
    ${scene(s,p,text)}</div>${setup(p,control)}
    ${btn("Connect another", { to:"./connect" })}`;
}

function manageWatch(s,p) {
  if (!canManage(s)) return ownerOnly;
  if (s.editWatch) return html`<section class="block pane l-edit">${watchForm(s,p)}</section>`;
  const edit = (label,val,cls) => btn(label,{act:"editWatch",val,cls});
  return html`<section class="block l-do" aria-label="What you can do">
    <div><h2>Is it still there?</h2><p class="soft">${p.text}</p>
      ${btn("Look again",{act:"check",val:p.provider,go:true})}</div>
    <div><h2>Watch it longer</h2><p class="soft">${ends(p.h.installation.expiresAt) || "Check the current pass."}</p>
      ${edit("Seven more days","renew")}</div>
    <div><h2>No longer needed?</h2><p class="soft">AMC keeps earlier records.</p>${edit("Stop watching","remove","l-stop")}</div>
    </section>${p.h.mode === "control" ? edit("Change to Only watch","observe") :
      p.control && edit("Check if AMC can refuse actions here","control")}`;
}

export function hookDetails(s,p) {
  const h = p.h, last = h?.evidence.lastEvent, id = h?.agentId;
  const manage = reviewed(p) && p.installed;
  return { title: p.name + ".", text: [p.text,ends(h?.installation.expiresAt)].filter(Boolean).join(" "),
    primary: manage && canManage(s) ? "" : btn("Look for a record", { act:"check", val:p.provider, go:true }),
    lines: html`${id && plug({ icon:"agents", name:id, text:"Agent", to:"./agent?agent="+encodeURIComponent(id) })}
      ${plug({ icon:"eye", name:p.waiting ? "Waiting for Pi" : h?.mode === "control" ? p.controlLabel : "Only watch", text:s.pro ? p.modes : "" })}
      ${plug({ icon:"file", name:"Another program reported this.", text:"AMC did not see it itself." })}`,
    more: html`${manage && manageWatch(s,p)}<section class="block"><h2>What AMC keeps</h2><p>${keeps}</p>
      ${p.provider === "codex" && html`<p>AMC cannot tell whether Codex is running. Check the folder and its trust settings.</p>`}
      ${h.mode === "control" && !p.waiting && html`<p>When the pass ends, AMC refuses actions. After an approval the program must try the action again.</p>`}
      ${s.connect && !manage && btn("Review how to watch or remove it", { to:"./connect?what=agent&app="+p.provider })}
      ${s.reports?.incidents?.map(r => btn(r.title, { to:installed("incident") ? "./incident?id="+encodeURIComponent(r.incidentId) :
        "./monitoring?agent="+encodeURIComponent(id) }))}</section>
      <section class="block pro">${info([["State",h?.status],["Last verified event",last ? last.eventType+" · "+when(last.observedAt,s.now) : "No verified event"],
        ["Reasons", h?.reasonCodes.join(", ") || "None"]])}${!reviewed(p) && h?.repairCommands.map(line => cmd(line,"Repair"))}</section>` };
}

/* A ring of glass stands on the land. Its way in is at the front right. Degrees: 90 is the nearest point. */
const RING = { floor: [372, 318, 104], lip: [236, 336, 112], rim: [241, 326, 106] }, WAY = [44, 70];
const at = (d, part = "floor") => { const a = (d * Math.PI) / 180, [cy, rx, ry] = RING[part]; return `${(380 + rx * Math.cos(a)).toFixed(1)} ${(cy + ry * Math.sin(a)).toFixed(1)}`; };
const arc = (to, part, sweep = 1) => `A${RING[part][1]} ${RING[part][2]} 0 0 ${sweep} ${at(to, part)}`;
const glass = (from, to) => { const d = `M${at(from)}${arc(to, "floor")}L${at(to, "lip")}${arc(from, "lip", 0)}Z`; return html`<path fill="url(#u-side)" d="${d}"/><path fill="url(#u-top)" d="${d}"/><path class="u-rim" d="M${at(from, "rim")}${arc(to, "rim")}"/><path class="u-lip" d="M${at(from, "lip")}${arc(to, "lip")}"/>`; };
const yard = (kind, label) => html`<figure class="u-yard u-is-${kind}"><div class="u-in-light" data-lamp="1"></div>
    <svg class="u-far" viewBox="0 0 760 520" aria-hidden="true"><defs><linearGradient id="u-side" gradientUnits="userSpaceOnUse" x1="44" x2="716">${[[0, .5], [.07, .2], [.3, .05], [.7, .05], [.93, .2], [1, .5]].map(([at, o]) => html`<stop offset="${at}" stop-color="var(--pane)" stop-opacity="${o}"/>`)}</linearGradient><linearGradient id="u-top" x2="0" y2="1"><stop stop-color="var(--pane)" stop-opacity=".22"/><stop offset=".6" stop-color="var(--pane)" stop-opacity="0"/></linearGradient><radialGradient id="u-floor"><stop stop-color="var(--floor-1)"/><stop offset="1" stop-color="var(--floor-2)"/></radialGradient><radialGradient id="u-dark"><stop offset=".5"/><stop offset="1" stop-opacity="0"/></radialGradient></defs><ellipse class="u-base" cx="380" cy="382" rx="318" ry="104"/><ellipse class="u-lawn" fill="url(#u-floor)" cx="380" cy="372" rx="318" ry="104"/>${glass(180, 359.9)}<ellipse class="u-shade" fill="url(#u-dark)" cx="390" cy="392" rx="164" ry="32"/></svg>
<div class="folder u-thing" aria-hidden="true"><span class="front">${ico(kind === "web" ? "globe" : kind === "mcp" ? "toolbox" : "folder",48)}<strong>${label}</strong></span></div>
    <svg class="u-near" viewBox="0 0 760 520" aria-hidden="true">${glass(0.1, WAY[0])}${glass(WAY[1], 180)}<path class="u-rim" d="${WAY.map((d) => `M${at(d)}L${at(d, "lip")}`).join("")}"/></svg></figure>`;

export function instructions(kind, value, write) {
  if (!value || value.length > 200) return null;
  if (kind === "web") {
    if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(value)) return null;
    return `http.fetch → allow.hostAllowlist\n- "${value.toLowerCase()}"`;
  }
  if (value.split("/").some(part => !/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(part) || part !== part.trim())) return null;
  return (write ? ["fs.read","fs.write"] : ["fs.read"]).map(name => `${name} → allow.paths\n- "./${value}/**"`).join("\n");
}

const warning = "Until an owner signs the changed file, AMC refuses every tool. Sign it at once. Start open chats that use tools again.";
const placesNote = s => s.status?.placesOpen === false && html`<small class="soft">${s.status.placesReason}</small>`;
export function tool(s) {
  const folder = s.kind === "folder", mcp = s.kind === "mcp";
  const label = folder ? "Folder inside this workspace" : "Host name without https://";
  return html`${back}<div class="u-ai u-give"><div class="u-top">${lede("Give agents a tool.","What may they use?")}
    ${seg("kind",s.kind,[["folder","A folder"],["web","A web address"],["mcp","Another program"]],"What kind of tool?")}</div>
    ${yard(s.kind,folder ? "Folder" : mcp ? "Program" : "Web")}
    <div class="u-more">${mcp ? html`<p>Such a program brings its own tools, for example your notes or your calendar. You see each tool before you allow it.</p>
    <div class="actions">${btn("Add a tool program", { to: "./integrations?view=add-server", go: true, icon: "plus" })}${btn("See your tool programs", { to: "./integrations?view=servers" })}</div>` : html`<form data-act="instructions"><label class="field-in" for="place-${s.kind}">${label}</label>
    <input class="l-input" id="place-${s.kind}" name="place" type="text" maxlength="200" required autocomplete="off">
    ${folder && seg("write",s.write || "read",[["read","Only read"],["save","Read and save"]],"File tools")}
    ${folder && placesNote(s)}
    <button type="submit" class="btn go">Show the line for Terminal</button></form>
    <p>${folder ?
      "The file tools skip closed files. A command you allow may still read them." : "A request can carry text to this address. Each request in Chat asks first."}</p>
    <p>An owner sets this up in Terminal. AMC cannot refuse actions when it only watches a program.</p>`}</div></div>
    ${s.preview && html`<section class="block" data-result><h2>What changes in .amc/tools.yaml</h2>
      <p>Add each line under the named list in the first matching tool. Keep the other entries.</p>
      <pre>${s.preview}</pre><p>${warning}</p>${command("amc tools sign")}</section>`}
    ${cmd("amc mcp list","Tool programs")}`;
}

export const toolDetails = (s,c) => ({
  title: c.name, text: c.text, primary: btn("Read the house rules", { to:"./house-rules", go:true }),
  lines: c.tools.map(t => plug({ name:t.name, text:c.path || "For your chats", icon:"tool" })),
  more: html`<section class="block"><h2>What agents may use</h2>
    ${c.icon === "folder" && placesNote(s)}
    ${s.connect && btn("Connect a tool", { to:"./connect?what=tool" })}${btn("Tools and open requests", { to:"./toolhub" })}${c.icon === "tool" && btn("See your tool programs", { to:"./integrations?view=servers" })}
    ${c.path && html`<p>To remove this place, take the line out of .amc/tools.yaml. ${warning}</p>${command("amc tools sign")}`}
    <div class="pro">${info(c.tools.map(t => [t.name,[t.actionClass,...t.deniedPaths ?? []].join(" · ")]))}
      <p>${s.tools?.integrity.status}</p>${s.can?.scope?.tools?.filter(t => t.nativeSandbox).map(t =>
        html`<pre>${JSON.stringify(t.nativeSandbox,null,2)}</pre>`)}</div></section>`
});
