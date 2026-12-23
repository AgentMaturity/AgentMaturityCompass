import { plainCode } from "../plainError.js";

export const rolesOf = (roles) => roles?.map(plainCode).join(", ") || "Role unknown";
export const account = (me) => Boolean(me && !me.thisComputer && !["bootstrap-admin", "local-demo"].includes(me.userId));
export const owner = (me) => account(me) && me.roles?.includes("OWNER");
export const localStudio = ({ hostname, protocol }) => ["localhost", "127.0.0.1", "[::1]"].includes(hostname) && protocol === "http:";
export const connectionNote = me => owner(me) ? "Open AMC on the computer where it runs to connect an AI." : "An owner connects AIs and accounts here.";
export function chatRole(me) {
  if (me?.thisComputer || me?.userId === "local-demo" || me?.roles?.some(role => ["OPERATOR", "OWNER"].includes(role))) return null;
  if (me?.roles?.includes("APPROVER")) return { text: "Your role is Approver. You say yes or no to what agents ask.", label: "Open Approvals", to: "./approvals" };
  const text = me?.roles?.includes("AUDITOR") ? "Your role is Auditor. You read what happened." : "Your role is Viewer. You can look around.";
  return { text, label: "Open Evidence", to: "./evidence" };
}

export const clock = (ts) => new Date(ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
export const time = (ts) => Number.isFinite(ts) && Number.isFinite(new Date(ts).getTime())
  ? `${new Date(ts).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}, ${clock(ts)}` : "";
