/** Plain text for the editor and the owner's one decision. Render all fields with textContent or value. */
export function skillFromChat({ firstQuestion, lastAnswer }) {
  const about = firstQuestion.split(/[\r\n\u0085\u2028\u2029]/u).find(line => line.trim())?.trim() || "";
  const name = about.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 48).replace(/^-|-$/g, "") || "my-skill";
  return { name, about, text: lastAnswer };
}

/** The exact SKILL.md read by planKeptSkill. In chat, $5 is an amount, not an argument. */
export function keptSkillFile({ name, about, text }) {
  const body = text.replace(/\$(?=\d{1,2}\b)/g, "\\$");
  return `---\nname: ${name}\ndescription: ${JSON.stringify(about)}\n---\n${body}\n`;
}

export const reviewSkill = "These steps came from an AI answer. Read the steps. A future chat may send them to an AI.";
