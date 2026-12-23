interface KeptSkill { name: string; about: string; text: string }
export function skillFromChat(draft: { firstQuestion: string; lastAnswer: string }): KeptSkill;
export function keptSkillFile(skill: KeptSkill): string;
export const reviewSkill: string;
