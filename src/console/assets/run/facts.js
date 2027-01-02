const titles = { READ_ONLY: "Read files", WRITE_LOW: "Write a small change", WRITE_HIGH: "Make a major change",
  DEPLOY: "Release a version", SECURITY: "Change security or keys", FINANCIAL: "Spend money",
  NETWORK_EXTERNAL: "Use the network", DATA_EXPORT: "Export data", IDENTITY: "Change accounts" };
export const action = kind => Object.hasOwn(titles, kind) ? titles[kind] : kind;
/** What the lanes say together, in one sentence: "" when a lane is missing or unknown, or when this agent may do more than read. */
export function inShort(rows) {
  if (rows.length > 0 && rows.every(r => r.noTool)) return "This agent uses no tools. It gives advice only.";
  const happens = { own: "runs", dry: "simulated" }, words = { never: "blocked", dry: "only tried out" };
  const [read, ...rest] = Object.keys(titles).map(kind => rows.find(r => r.actionClass === kind))
    .map(r => r?.afterYes == null || !happens[r.lane] || happens[r.lane] === r.afterYes ? r?.lane : "unknown");
  if (rows.length !== rest.length + 1 || read !== "own" || rest.some(lane => lane !== "ask" && !words[lane])) return "";
  const others = Object.keys(words).filter(lane => rest.includes(lane)).map(lane => words[lane]).join(" or ");
  if (!rest.includes("ask")) return `This agent may read. Everything else is ${others}.`;
  return others ? `This agent may read. Some steps need a yes. The rest is ${others}.` : "This agent may read. It asks before anything else.";
}
export function after(row) {
  if (!row?.sentence) return "AMC cannot say yet what happens after a yes.";
  const label = {waiting:"Waiting", allowed:"Allowed", ran:"Ran", simulated:"Simulated", unclear:"Unclear", ended:"Ended"};
  return Object.hasOwn(label,row.happened) ? label[row.happened] + " · " + row.sentence : row.sentence;
}
export function boardRows(rules) {
  const lanes = { runs: "own", "asks a person": "ask", blocked: "never", "dry run": "dry" };
  return (rules?.outcomes ?? []).map(row => rules.planned && !row.tools?.some(tool => rules.planned.includes(tool))
    ? { actionClass: row.actionClass, name: action(row.actionClass), lane: "never", noTool: true, outcome: "blocked", afterYes: "refused",
      sentence: "The Setup of this agent gives it no tool of this kind." }
    : { ...row, name: action(row.actionClass),
      lane: row.afterYes === "refused" ? "never" : row.afterYes === "simulated" ? "dry" : lanes[row.outcome] || "unknown" });
}
export function version(s,p) {
  if (!p) return "House rules";
  const release = s.releases?.releases?.find(r => r.releaseId === p.deployedReleaseId);
  if (p.deployedReleaseId) return release ? `Version ${release.revisionNo}, in use.` : "The version in use is not known.";
  const gate = s.gates?.gates?.find(g => g.revisionNo === p.revisionNo && g.status === "PENDING");
  return gate ? `Version ${p.revisionNo} waits for a decision.` : `Version ${p.revisionNo}.`;
}
export const verdict = status => ({ passed: "Passed", failed: "Did not pass", "did-not-pass": "Did not pass",
  unfinished: "Unfinished", unchecked: "No check" })[status] || "Not known";
export function taskRows(s) {
  let number = 0;
  return (s.tasks?.tasks ?? []).filter(t => t.agentId === s.id).sort((a,b) => a.createdAt - b.createdAt)
    .map(t => ({ ...t, label: t.trial ? "Test run " + (++number) : t.title || t.model || "Chat",
      failed: t.state === "failed" || !!t.error,
      stopped: /cancel|stop|interrupt/i.test(t.turnEndReason || t.state) })).reverse();
}
export const active = t => ["starting","running","cancel-requested","verifying"].includes(t?.state);
export function gap(ts, now) {
  if (!Number.isFinite(ts)) return "Last record time unknown";
  if (ts > now) return "Last record is ahead of this clock";
  const mins = Math.floor((now-ts)/60000), hours = Math.floor(mins/60);
  const span = (n, unit) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  return (hours ? span(hours, "hour") + " " : "") + span(mins%60, "minute") + " since the last record";
}
