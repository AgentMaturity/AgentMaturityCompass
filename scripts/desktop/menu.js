// Evaluated in a private WKContentWorld. The page cannot supply a URL or request a stop.
const REST = ["idle","released","failed","closed"], BUSY = ["starting","running","cancel-requested","releasing","verifying"];
const knownChats = (list, agent) => Array.isArray(list) && list.every(t => t?.agentId === agent && [...REST,...BUSY].includes(t.state));
const READY = "Your answer is ready.";
// The steps that ask most often, in words. The page has the whole list (chat/workFacts.js), and a menu cannot load it.
const STEPS = {"fs.write":"Save a file","fs.edit":"Change a file",apply_patch:"Change files",bash:"Run a command",web_fetch:"Open a web page",web_search:"Search the web"};
// The choices about notices that an account keeps (src/settings/register/messages.ts), under the names of the app. Without an account the ticks of the app count.
const accountChoices = settings => ({"messages.answer-ready":settings?.["messages.answer-ready"] ?? "away",
  "messages.needs-me":settings?.["messages.needs-me"] === false ? "off" : "on", "messages.show-names":settings?.["messages.show-names"] === true ? "on" : "off",
  "messages.sound":settings?.["messages.sound"] === true ? "on" : "off", "messages.quiet":settings?.["messages.quiet"] ?? "",
  "messages.progress":settings?.["messages.progress"] ?? "never"});
// As in look/quiet.js.
function quietNow(value, date = new Date()) {
  const parts = (/^(\d\d):(\d\d)-(\d\d):(\d\d)$/.exec(value ?? "") ?? []).slice(1).map(Number);
  if (!parts.length) return false;
  const from = parts[0] * 60 + parts[1], to = parts[2] * 60 + parts[3], now = date.getHours() * 60 + date.getMinutes();
  return from <= to ? now >= from && now < to : now >= from || now < to;
}
const oneLine = (text, most) => String(text ?? "").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,"").slice(0,most);

async function desktopMenu(origin, reason) {
  if (location.origin !== origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) return null;
  const options = {mode:"same-origin", credentials:"same-origin", redirect:"error", cache:"no-store",
    signal:AbortSignal.timeout(10000)};
  const me = await fetch("/auth/me", options);
  if (!me.ok) return reason !== null ? me.status : me.status === 401 ? {signedOut:true} : null;
  const person = await me.json();
  if (!person || !Array.isArray(person.roles) || (person.thisComputer && reason !== null)) return reason === null ? null : 403;
  const read = async path => {
    try {
      const response = await fetch("/api/v1/" + path, options);
      const result = response.ok && await response.json();
      return result?.ok === true ? result.data : null;
    } catch { return null; }
  };
  if (person.thisComputer) {
    // Without an account the three reports below are closed, so do not ask for them. The list of chats is open.
    // Such a chat has no tools, so it never waits for a yes. Where an owner exists, their approvals stay unknown.
    const chats = (await read("native-tasks?agentId=default"))?.tasks;
    const known = knownChats(chats, "default");
    const working = known ? chats.filter(t => BUSY.includes(t.state)).length : null;
    return {count:person.account === false ? 0 : null, rows:[], stopped:false, limited:true, working, busy:working,
      who:person.username, agents:working ? ["default"] : [], asked:[]};
  }
  if (reason !== null) {
    if (!person.roles.includes("OWNER") || typeof person.nativeCsrfToken !== "string" || !person.nativeCsrfToken) return 403;
    const response = await fetch("/api/v1/runtime/kill-switch", {...options, method:"POST",
      headers:{"content-type":"application/json", "x-amc-native-intent":"task-workspace-v1",
        "x-amc-native-csrf":person.nativeCsrfToken},
      body:JSON.stringify({scope:{kind:"workspace",id:"workspace"},mode:"stop_all",reason})});
    return response.status;
  }
  const [waiting, now, stop] = await Promise.all(["console/waiting","runtime/now","runtime/kill-switch"].map(read));
  const globalStop = stop?.active === true && stop.unverifiable === 0 && Array.isArray(stop.kills) &&
    stop.kills.find(k => k?.scope?.kind === "workspace" && k.scope.id && k.mode === "stop_all" &&
      typeof k.signature === "string" && !!k.signature && k.signature !== "unsigned");
  // who, agents and asked are for desktopNews: my agents that work now, and what waits for my decision.
  // busy keeps the Mac awake: what the menu counts, and my chats that are being answered, also while the menu cannot count.
  const result = {count:null,rows:[],working:null,busy:null,stopped:!!globalStop,who:person.username,agents:[],asked:null,
    chosen:accountChoices(person.settings)};
  if (typeof person.username === "string" && person.username && waiting?.person?.username === person.username &&
      !waiting.truncated && Array.isArray(waiting.items) &&
      ["approvals","projects","memory","evidence"].every(k => ["ok","off","not_allowed"].includes(waiting.sources?.[k])) &&
      waiting.items.every(i => ["decide","only_no","decided","no_role","terminal","blocked"].includes(i?.you) &&
        (i.stopped === undefined || typeof i.stopped === "boolean") &&
        (i.expiresTs == null || (Number.isSafeInteger(i.expiresTs) && i.expiresTs > Date.now())))) {
    const pending = waiting.items.filter(i => i.you === "decide" && !i.stopped);
    result.count = pending.length;
    result.asked = pending.map(i => ({id:String(i.id), name:oneLine(i.projectName || i.agentName,60), call:["call","step"].includes(i.kind),
      ...(i.expiresTs && {minutes:Math.ceil((i.expiresTs-Date.now())/60000)})}));
    result.rows = pending.slice(0,5).map(i => {
      const what = {memory:"Review a note", evidence:"Review evidence", gate:"Review a project",
        step:"Review a step", call:(Object.hasOwn(STEPS,i.toolName) ? STEPS[i.toolName] : i.toolName) || "Review an action"}[i.kind];
      const name = i.projectName || i.agentName;
      const label = [name,what].filter(Boolean).join(" · ") || "Review request";
      const minutes = Math.ceil((i.expiresTs-Date.now())/60000);
      return oneLine(label,48) +
        (minutes > 0 ? " · " + minutes + (minutes === 1 ? " minute left" : " minutes left") : "");
    });
  }
  if (Array.isArray(now?.tasks)) {
    // A long step leaves no signed row for a minute, and an open chat at rest looks the same there. The list of chats knows which it is.
    const mine = states => now.tasks.filter(t => t?.mine === true && states.includes(t.state)).map(t => String(t.agentId));
    const sure = new Set(mine(["starting","running"])), agents = [...new Set([...sure,...mine(["unknown"])])].slice(0,5);
    const lists = await Promise.all(agents.map(agent => read("native-tasks?agentId=" + encodeURIComponent(agent))));
    const chats = new Map(); // how many chats of an agent are being answered, for each list that AMC could read
    agents.forEach((agent, i) => {
      if (knownChats(lists[i]?.tasks,agent)) chats.set(agent, lists[i].tasks.filter(t => BUSY.includes(t.state)).length);
      if (chats.get(agent) || (!chats.has(agent) && sure.has(agent))) result.agents.push(agent);
    });
    // The number in the menu: everything that runs is known, or the list of my chats says it. A step that waits for a yes has not started.
    // A chat that looks unknown while the list knows no work stays unknown, so AMC asks before it stops.
    if (now.complete === true && now.unknownEnds === 0 && Array.isArray(now.actions) &&
        now.tasks.every(t => typeof t?.agentId === "string" && t.agentId && (["idle","released"].includes(t.state) ||
          (t.state === "running" && t.alive === true) || (t.mine === true && ["starting","unknown"].includes(t.state) && chats.get(t.agentId) > 0))) &&
        now.actions.every(a => typeof a?.agentId === "string" && a.agentId && (a.state === "started" || chats.get(a.agentId) > 0)))
      result.working = new Set([...now.tasks.filter(t => t.state === "running"),...now.actions].map(row => row.agentId)
        .concat([...chats].filter(([,busy]) => busy).map(([agent]) => agent))).size;
    const busy = [...chats.values()].reduce((all, some) => all + some, 0);
    result.busy = Math.max(busy, result.working ?? 0) || (chats.size < agents.length ? null : 0);
  }
  return result;
}

// Puts words from another program into the field of a new chat, after what stands there, as if the person had typed them. It never sends them.
async function desktopFill(origin, words) {
  for (let beat = 0; beat < 150; beat++) {
    if (location.origin !== origin || !location.pathname.endsWith("/chat") || location.search !== "?chat=new") return false;
    const box = document.getElementById("c-in");
    if (box && !box.disabled && !box.readOnly) {
      const both = [box.value.trimEnd(),words].filter(Boolean).join("\n\n");
      box.defaultValue = ""; // so the page takes them for typed words (write in chat/bar.js)
      box.value = both;
      box.dispatchEvent(new Event("input",{bubbles:true}));
      box.focus();
      return true;
    }
    await new Promise(done => setTimeout(done,100));
  }
  return false;
}

// Presses the file box of the checker, so that the page asks the app for its file (StudioFiles.h). Then the cursor waits for the code.
function desktopCheck(origin) {
  const file = document.getElementById("evidence"), code = document.getElementById("code");
  if (location.origin !== origin || location.pathname !== "/console/assets/desktop-check.html" || !file || !code) return false;
  file.click();
  code.focus();
  return true;
}

// What is new since the last look, for a notice of macOS. The first look only remembers. `status` is what desktopMenu found,
// `before` is `seen` of the last look, `want` holds the choices of the person, whether AMC is in front, and the address of the
// page in the front window. `first`: that window is the first one, where this script runs.
async function desktopNews(origin, status, before, want) {
  if (location.origin !== origin || !status || typeof status.who !== "string") return null;
  const mine = before?.who === status.who ? before : null, busy = [], news = [];
  const agents = [...new Set([...(mine?.busy ?? []).map(one => one.agent),...status.agents])].slice(0,5);
  const here = want.at?.startsWith(origin + "/") ? new URL(want.at) : null, page = here?.pathname.split("/").pop();
  const minutes = n => !(n > 0) ? "" : n === 1 ? " 1 minute left." : " " + n + " minutes left.";
  const open = page !== "chat" ? null : here.searchParams.get("chat") ??
    (want.first ? document.querySelector('.c-open[aria-current="true"]')?.dataset.val : null);
  // A chat shows its own requests only.
  const shown = want.front && (page === "approvals" || (page === "chat" && want.first && !!document.querySelector(".c-request")));
  const get = async path => {
    const response = await fetch("/api/v1/native-tasks" + path, {mode:"same-origin", credentials:"same-origin", redirect:"error",
      cache:"no-store", signal:AbortSignal.timeout(10000)});
    return response.ok ? (await response.json())?.data : null;
  };
  // How it ended. The list does not say it for a chat at rest, so read this one chat.
  const every = parseInt(want.progress,10) || 0, long = [];
  // While the person shows their screen (look/coverRule.js) no name stands in a notice.
  const named = want.names && !(Number(globalThis.localStorage?.getItem("amc-cover")) > Date.now());
  const given = chat => chat.named === true && chat.settings?.["chat.private"] !== true; // else the name holds words of the chat
  const place = chat => ({id:chat.taskId, page:"chat?" + (chat.agentId === "default" ? "" : "agent=" + chat.agentId + "&") + "chat=" + chat.taskId,
    title:!named ? "" : given(chat) ? oneLine(chat.title,60) : "A chat"}); // never the first words of a question
  const ending = async chat => {
    const end = chat.state === "failed" ? "error" : await get("/" + encodeURIComponent(chat.taskId) + "?agentId=" + encodeURIComponent(chat.agentId))
      .then(data => data?.task?.turnEndReason).catch(() => null);
    return end === "cancelled" ? null : end === "complete" ? READY :
      end ? "Your AI stopped before the answer was ready." : "Your AI stopped writing. Open the chat to see how far it got.";
  };
  for (const one of mine && want.needs && !shown ? status.asked ?? [] : [])
    if (!mine.asked.includes(one.id)) news.push({id:"needs-" + one.id, page:"approvals", title:named ? one.name : "",
      text:(one.call ? "An agent asks you something." : "Something waits for your yes.") + minutes(one.minutes)});
  const answers = await Promise.all(agents.map(async agent => {
    const worked = (mine?.busy ?? []).filter(one => one.agent === agent), found = {busy:worked, news:[]};
    try {
      const list = (await get("?agentId=" + encodeURIComponent(agent)))?.tasks;
      if (!knownChats(list,agent)) return found; // AMC could not check, so the next look compares again
      // Without `answers` a chat was only being closed or checked.
      const answered = chat => worked.some(one => one.id === chat.taskId && one.answers);
      // The time goes on for the same answer. The next one has another revision.
      found.busy = list.filter(t => BUSY.includes(t.state)).map(t => {
        const old = worked.find(one => one.id === t.taskId && one.revision === t.revision), since = old?.since ?? Date.now();
        const parts = every ? Math.floor((Date.now() - since) / 60000 / every) : 0;
        if (parts > (old?.told ?? 0) && !want.front && !t.approvals?.length) long.push({...place(t), text:"Still working after " + parts * every + " minutes."});
        return {id:t.taskId, agent, answers:["starting","running"].includes(t.state) || answered(t), revision:t.revision, since, told:parts};
      });
      for (const chat of list) {
        // Work that goes on after the person left ends as "closed".
        if (!answered(chat) || BUSY.includes(chat.state)) continue;
        if (want.ready === "never" || (want.front && (want.ready !== "always" || open === chat.taskId))) continue;
        const text = await ending(chat);
        if (text) found.news.push({...place(chat), text});
      }
    } catch { /* The next look compares again. */ }
    return found;
  }));
  for (const one of answers) { busy.push(...one.busy); news.push(...one.news); }
  const asks = news.filter(one => one.page === "approvals").length, all = news.length;
  // In quiet hours notices are counted, and afterwards one says how many there were. News of long work would be old by then.
  const quiet = quietNow(want.quiet), held = (mine?.held ?? 0) + (quiet ? all : 0);
  const seen = {who:status.who, busy, asked:status.asked ? status.asked.map(one => one.id) : mine?.asked ?? [], held:quiet ? held : 0};
  if (quiet) return {seen, news:[]};
  const late = held ? [{id:"quiet", page:"", title:"", text:"While it was quiet: " + held + (held === 1 ? " thing." : " things.")}] : [];
  return {seen, news:[...late, ...long, ...(all < 3 ? news : [{id:"many", page:news[0].page, title:"",
      text:all + (asks === all ? " things need you." : asks ? " things wait for you." :
        news.every(one => one.text === READY) ? " answers are ready." : " chats are done.")}])]};
}
