export const REGRESSION_GATE = "regression";

/** Minimum score for each grade, in descending order. */
export const GRADE_MINIMUM = Object.freeze({
  "A+": 97, A: 93, "A-": 90, "B+": 87, B: 83, "B-": 80, "C+": 77, C: 73, "C-": 70, "D+": 67, D: 63, "D-": 60, F: 0
});

export type LetterGrade = keyof typeof GRADE_MINIMUM;

export function scoreToGrade(score: number): LetterGrade {
  for (const grade of Object.keys(GRADE_MINIMUM) as LetterGrade[]) {
    if (score >= GRADE_MINIMUM[grade]) return grade;
  }
  return "F";
}
