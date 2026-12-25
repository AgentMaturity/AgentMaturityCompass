/** Plain text for the editor and the owner's one decision. Render all fields with textContent or value. */
export function skillFromChat({ firstQuestion, lastAnswer }) {
  const about = firstQuestion.split(/[\r\n\u0085\u2028\u2029]/u).find(line => line.trim())?.trim() || "";
  const words = about.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  // A person types this name in a chat: whole words, at most 32 signs.
  const name = (words.length > 32 ? words.slice(0, 33).replace(/-[^-]*$/, "").slice(0, 32) : words) || "my-skill";
  return { name, about, text: lastAnswer };
}

/** The exact SKILL.md read by planKeptSkill. In chat, $5 is an amount, not an argument. */
export function keptSkillFile({ name, about, text, blanks = [] }) {
  const body = text.replace(/\$(?=\d{1,2}\b)/g, "\\$");
  const named = blanks.length > 0 ? `\narguments: ${JSON.stringify(blanks)}\nargument-hint: ${JSON.stringify(blanks.map(blank => `[${blank}]`).join(" "))}` : "";
  return `---\nname: ${name}\ndescription: ${JSON.stringify(about)}${named}\n---\n${body}\n`;
}

export const reviewSkill = "These steps came from an AI answer. Read the steps. A future chat may send them to an AI.";
