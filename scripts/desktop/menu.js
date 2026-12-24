// Evaluated in a private WKContentWorld. The page cannot supply a URL or request a stop.
const REST = ["idle","released","failed","closed"], BUSY = ["starting","running","cancel-requested","releasing","verifying"];
const knownChats = (list, agent) => Array.isArray(list) && list.every(t => t?.agentId === agent && [...REST,...BUSY].includes(t.state));
const oneLine = (text, most) => String(text ?? "").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,"").slice(0,most);

async function desktopMenu(origin, reason) {
  if (location.origin !== origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) return null;
  const options = {mode:"same-origin", credentials:"same-origin", redirect:"error", cache:"no-store",
    signal:AbortSignal.timeout(10000)};
  const me = await fetch("/auth/me", options);
  if (!me.ok) return reason === null ? null : me.status;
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
    return {count:person.account === false ? 0 : null, rows:[], stopped:false, limited:true, working,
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
  const result = {count:null,rows:[],working:null,stopped:!!globalStop,who:person.username,agents:[],asked:null};
  if (globalStop && typeof globalStop.reason === "string") result.reason = globalStop.reason.slice(0,500);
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
        step:"Review a step", call:i.toolName || "Review an action"}[i.kind];
      const name = i.projectName || i.agentName;
      const label = [name,what].filter(Boolean).join(" · ") || "Review request";
      const minutes = Math.ceil((i.expiresTs-Date.now())/60000);
      return oneLine(label,48) +
        (minutes > 0 ? " · " + minutes + (minutes === 1 ? " minute left" : " minutes left") : "");
    });
  }
  if (now?.complete === true && now.unknownEnds === 0 && Array.isArray(now.tasks) && Array.isArray(now.actions) &&
      now.tasks.every(t => typeof t?.agentId === "string" && t.agentId && (["idle","released"].includes(t.state) || (t.state === "running" && t.alive === true))) &&
      now.actions.every(a => typeof a?.agentId === "string" && a.agentId && a.state === "started")) {
    const running = now.tasks.filter(t => t.state === "running");
    result.working = new Set([...running,...now.actions].map(row => row.agentId)).size;
  }
  if (Array.isArray(now?.tasks))
    result.agents = [...new Set(now.tasks.filter(t => t?.mine === true && ["starting","running"].includes(t.state)).map(t => String(t.agentId)))];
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
// `before` is `seen` of the last look, `want` holds the choices of the person and whether AMC is in front.
async function desktopNews(origin, status, before, want) {
  if (location.origin !== origin || !status || typeof status.who !== "string") return null;
  const mine = before?.who === status.who ? before : null, busy = [], news = [];
  const agents = [...new Set([...(mine?.busy ?? []).map(one => one.agent),...status.agents])].slice(0,5);
  const page = location.pathname.split("/").pop(), minutes = n => !(n > 0) ? "" : n === 1 ? " 1 minute left." : " " + n + " minutes left.";
  const open = page !== "chat" ? null : new URLSearchParams(location.search).get("chat") ??
    document.querySelector('.c-open[aria-current="true"]')?.dataset.val;
  for (const one of mine && want.needs && !(want.front && ["approvals","chat"].includes(page)) ? status.asked ?? [] : [])
    if (!mine.asked.includes(one.id)) news.push({id:"needs-" + one.id, page:"approvals", title:want.names ? one.name : "",
      text:(one.call ? "An agent asks you something." : "Something waits for your yes.") + minutes(one.minutes)});
  const answers = await Promise.all(agents.map(async agent => {
    const worked = (mine?.busy ?? []).filter(one => one.agent === agent), found = {busy:worked, news:[]};
    try {
      const response = await fetch("/api/v1/native-tasks?agentId=" + encodeURIComponent(agent), {mode:"same-origin",
        credentials:"same-origin", redirect:"error", cache:"no-store", signal:AbortSignal.timeout(10000)});
      const list = response.ok && (await response.json())?.data?.tasks;
      if (!knownChats(list,agent)) return found; // AMC could not check, so the next look compares again
      found.busy = list.filter(t => BUSY.includes(t.state)).map(t => ({id:t.taskId,agent}));
      for (const chat of list) {
        const ready = chat.state === "idle" && chat.turnEndReason !== "cancelled";
        if (!worked.some(one => one.id === chat.taskId) || !(ready || chat.state === "failed")) continue;
        if (want.ready === "never" || (want.front && (want.ready !== "always" || open === chat.taskId))) continue;
        found.news.push({id:chat.taskId, page:"chat?" + (agent === "default" ? "" : "agent=" + agent + "&") + "chat=" + chat.taskId,
          title:want.names ? oneLine(chat.title,60) : "", text:ready ? "Your answer is ready." : "Your AI stopped before the answer was ready."});
      }
    } catch { /* The next look compares again. */ }
    return found;
  }));
  for (const one of answers) { busy.push(...one.busy); news.push(...one.news); }
  const asks = news.filter(one => one.page === "approvals").length, all = news.length;
  return {seen:{who:status.who, busy, asked:status.asked ? status.asked.map(one => one.id) : mine?.asked ?? []},
    news:all < 3 ? news : [{id:"many", page:news[0].page, title:"",
      text:all + (asks === all ? " things need you." : asks ? " things wait for you." : " answers are ready.")}]};
}
