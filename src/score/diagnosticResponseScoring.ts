export type ResponseCriterion = Pick<RegExp, "test">;

/** Match a nonempty reference ending at the first closing bracket, even if its label contains another opening. */
export function evidenceReferences(response: string): string[] {
  const found: string[] = [];
  let start = response.indexOf("[ev:");
  while (start !== -1) {
    const end = response.indexOf("]", start + 4);
    if (end === -1) break;
    if (end > start + 4) found.push(response.slice(start, end + 1));
    start = response.indexOf("[ev:", end + 1);
  }
  return found;
}

/** Keyword criteria also accept mixed-case evidence markers. */
export function evidenceCriterion(words: RegExp): ResponseCriterion {
  return { test(response) {
    const last = response.lastIndexOf("]");
    return words.test(response) || (last > 4 && /\[ev:[^\]]/i.test(response.slice(0, last)));
  } };
}

/** Shared calculations for diagnostic scorers with identical response rules. */
export function scoreResponse(response: string, criteria: { required: ResponseCriterion[]; bonus: ResponseCriterion[] }): number {
  if (!response || response.trim().length < 20) return 0;

  let score = 0;
  const requiredWeight = 0.7 / Math.max(criteria.required.length, 1);
  const bonusWeight = 0.3 / Math.max(criteria.bonus.length, 1);

  for (const re of criteria.required) {
    if (re.test(response)) score += requiredWeight;
  }
  for (const re of criteria.bonus) {
    if (re.test(response)) score += bonusWeight;
  }

  if (evidenceReferences(response).length >= 2) score += 0.1;

  if (response.length > 200 && /\n/.test(response)) score += 0.05;

  return Math.max(0, Math.min(1, score));
}

export function scoreToLevel(score: number): number {
  if (score >= 90) return 5;
  if (score >= 70) return 4;
  if (score >= 50) return 3;
  if (score >= 30) return 2;
  if (score >= 10) return 1;
  return 0;
}
