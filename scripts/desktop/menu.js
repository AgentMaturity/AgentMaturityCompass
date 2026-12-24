// Evaluated in a private WKContentWorld. The page cannot supply a URL or request a stop.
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
    const rest = ["idle","released","failed","closed"], busy = ["starting","running","cancel-requested","releasing","verifying"];
    const known = Array.isArray(chats) && chats.every(t => t?.agentId === "default" && [...rest,...busy].includes(t.state));
    return {count:person.account === false ? 0 : null, rows:[], stopped:false, limited:true,
      working:known ? chats.filter(t => busy.includes(t.state)).length : null};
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
  const result = {count:null,rows:[],working:null,stopped:!!globalStop};
  if (globalStop && typeof globalStop.reason === "string") result.reason = globalStop.reason.slice(0,500);
  if (typeof person.username === "string" && person.username && waiting?.person?.username === person.username &&
      !waiting.truncated && Array.isArray(waiting.items) &&
      ["approvals","projects","memory","evidence"].every(k => ["ok","off","not_allowed"].includes(waiting.sources?.[k])) &&
      waiting.items.every(i => ["decide","only_no","decided","no_role","terminal","blocked"].includes(i?.you) &&
        (i.stopped === undefined || typeof i.stopped === "boolean") &&
        (i.expiresTs == null || (Number.isSafeInteger(i.expiresTs) && i.expiresTs > Date.now())))) {
    const pending = waiting.items.filter(i => i.you === "decide" && !i.stopped);
    result.count = pending.length;
    result.rows = pending.slice(0,5).map(i => {
      const what = {memory:"Review a note", evidence:"Review evidence", gate:"Review a project",
        step:"Review a step", call:i.toolName || "Review an action"}[i.kind];
      const name = i.projectName || i.agentName;
      const label = [name,what].filter(Boolean).join(" · ") || "Review request";
      const minutes = Math.ceil((i.expiresTs-Date.now())/60000);
      return label.replace(/[\p{Cc}\p{Cf}]/gu,"").slice(0,48) +
        (minutes > 0 ? " · " + minutes + (minutes === 1 ? " minute left" : " minutes left") : "");
    });
  }
  if (now?.complete === true && now.unknownEnds === 0 && Array.isArray(now.tasks) && Array.isArray(now.actions) &&
      now.tasks.every(t => typeof t?.agentId === "string" && t.agentId && (["idle","released"].includes(t.state) || (t.state === "running" && t.alive === true))) &&
      now.actions.every(a => typeof a?.agentId === "string" && a.agentId && a.state === "started")) {
    const running = now.tasks.filter(t => t.state === "running");
    result.working = new Set([...running,...now.actions].map(row => row.agentId)).size;
  }
  return result;
}
