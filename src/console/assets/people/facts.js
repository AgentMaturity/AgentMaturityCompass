export function population(users, count) {
  const n = users ? users.filter(p => p.status === "ACTIVE").length : count;
  if (!Number.isInteger(n)) return "AMC cannot say how many people can sign in.";
  if (n === 0) return "No active accounts.";
  if (n === 1) return "You are alone here.";
  return `${["", "", "Two","Three","Four","Five","Six","Seven","Eight","Nine","Ten"][n] ?? n} people.`;
}

export const signInName = text => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[^a-z0-9]+/g, ".").replace(/^\.|\.$/g, "");

export const where = host => !host ? "AMC cannot tell where this person can sign in. Check with the person who runs AMC."
  : ["127.0.0.1", "localhost", "::1"].includes(host) ? "On this computer, sign out from the menu behind your picture. Then sign in as the other person."
  : "Give them the sign-in address. Check that it opens on their computer.";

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
