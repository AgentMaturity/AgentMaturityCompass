import { day } from "../look/dates.js";

export function population(users, count) {
  const n = users ? users.filter(p => p.status === "ACTIVE").length : count;
  if (!Number.isInteger(n)) return "AMC cannot say how many people can sign in.";
  if (n === 0) return "No active accounts.";
  if (n === 1) return "You are alone here.";
  return `${["", "", "Two","Three","Four","Five","Six","Seven","Eight","Nine","Ten"][n] ?? n} people.`;
}

const several = (count, one) => `${count} ${one}${count === 1 ? "" : "s"}`;
export const lasting = hours => hours % 24 === 0 ? several(hours / 24, "day") : several(hours, "hour");

/** "Friday 8 January" in the order that the person chose, with the year when it is another one. */
export const dayWords = (ts) => day(ts, { name: true, year: new Date(ts).getFullYear() !== new Date().getFullYear() });
/** The value of a date field, and back to the last moment of that day on this computer. NaN: no day. */
export const fieldDay = ts => new Date(ts).toLocaleDateString("sv-SE");
export const endOfDay = day => new Date(`${day}T23:59:59.999`).getTime();
export const inAYear = () => { const day = new Date(); day.setFullYear(day.getFullYear() + 1); return fieldDay(day); };

/** What somebody may do now, with what is lent. */
export const counting = p => [...p.roles, ...(p.lent?.roles ?? [])];

export const signInName = text => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[^a-z0-9]+/g, ".").replace(/^\.|\.$/g, "");

export const where = host => !host ? "AMC cannot tell where this person can sign in. Check with the person who runs AMC."
  : ["127.0.0.1", "localhost", "::1"].includes(host) ? "On this computer, sign out from the menu behind your picture. Then sign in as the other person."
  : "Give them the sign-in address. Check that it opens on their computer.";

/** The addresses of a page for another computer. They work only while an owner lets its network in: `data` is what Settings knows about it. */
export const addresses = ({ networks, chosen, now, waits }, page = "/console/login") => !now.on || waits ? [] :
  networks.filter(({ cidr }) => chosen.includes(cidr)).map(({ address }) => `http://${address}:${now.port}${page}`);

// Discard the short tail so each character has the same chance.
export function password() {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  let result = "";
  while (result.length < 20) {
    for (const n of crypto.getRandomValues(new Uint8Array(32))) {
      if (n < 256 - 256 % alphabet.length) result += alphabet[n % alphabet.length];
      if (result.length === 20) break;
    }
  }
  return result.match(/.{5}/g).join("-");
}

export function biggerChanges(policy) {
  const rule = policy?.state === "signed" && policy.kinds?.WRITE_HIGH;
  if (!rule) return "Check who can approve bigger changes.";
  if (!rule.votes) return "Bigger changes need no approval.";
  if (rule.votes === 1) return "One person says yes to bigger changes.";
  if (!rule.twoPeople) return `Bigger changes need ${rule.votes} approvals. One person may answer more than once.`;
  return `${rule.votes === 2 ? "Two" : rule.votes} people say yes to bigger changes.`;
}

export function tables(policy, active) {
  if (policy?.state !== "signed") return [];
  const kinds = policy.kinds;
  const money = kinds.FINANCIAL, security = kinds.SECURITY;
  const same = money && security && money.minutes === security.minutes && money.votes === security.votes &&
    money.twoPeople === security.twoPeople && money.roles.length === security.roles.length &&
    money.roles.every(role => security.roles.includes(role));
  const group = (title, rule) => ({ title, rule,
    members: rule?.votes ? active.filter(p => counting(p).some(role => rule.roles.includes(role))) : [] });
  return [
    { title: "Plans and sign-offs", members: [], project: true },
    group("Small changes", kinds.WRITE_LOW), group("Bigger changes", kinds.WRITE_HIGH),
    group(same ? "Money and security" : "Money", money),
    ...(!same && security ? [group("Security", security)] : [])
  ];
}
