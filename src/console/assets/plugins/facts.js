export const many = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The two short sentences on top. */
export function heading(plugins) {
  if (plugins.length === 0) return ["No plugins yet.", "Take skills from one that others wrote."];
  const broken = plugins.filter(one => one.state === "changed" || one.state === "gone").length, waits = plugins.reduce((sum, one) => sum + one.wait, 0), off = plugins.filter(one => one.state === "off").length;
  return [many(plugins.length, "plugin") + ".", broken ? `Look at ${broken === 1 ? "one" : broken} again.` : waits ? `${many(waits, "skill")} ${waits === 1 ? "waits" : "wait"} for you.`
    : off ? (off === plugins.length ? "Switched off." : `${off} switched off.`) : "They work."];
}

/** What one plugin does now, in one sentence. */
export function stateWords({ state, work, wait, refused }) {
  if (state === "off") return "Switched off. No chat uses its skills.";
  if (state === "changed") return "Changed since it was added, so AMC uses nothing of it.";
  if (state === "gone") return "AMC cannot read its folder, so it uses nothing of it.";
  if (work + wait + refused === 0) return "It has no skills that AMC can use.";
  const works = work > 0 && many(work, "skill") + (work === 1 ? " works" : " work"), waits = wait > 0 && (work > 0 ? wait : many(wait, "skill")) + (wait === 1 ? " waits" : " wait");
  return `${[works, waits].filter(Boolean).join(", ")}${work + wait ? "." : ""}${refused ? ` AMC refuses ${refused}.` : ""}`;
}
export const day = at => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
export const short = version => version.slice(0, 12);
export const hostOf = address => { try { return new URL(address).host; } catch { return ""; } };
