import { plainCode } from "../plainError.js";

export const rolesOf = (roles) => roles?.map(plainCode).join(", ") || "Role unknown";
export const account = (me) => Boolean(me && !me.thisComputer && !["bootstrap-admin", "local-demo"].includes(me.userId));
export const owner = (me) => account(me) && me.roles?.includes("OWNER");
export const clock = (ts) => new Date(ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
export const time = (ts) => Number.isFinite(ts) && Number.isFinite(new Date(ts).getTime())
  ? `${new Date(ts).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}, ${clock(ts)}` : "";
