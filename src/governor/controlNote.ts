import { z } from "zod";

/**
 * HL-05: four optional notes a person writes on a control (an Action Policy rule, a tools.yaml tool entry, a hooks.json
 * handler) so that, months later, someone can tell why it exists and when to look at it again. They are notes only: no
 * allow or deny decision reads them. `reviewBy` is a calendar day, as the catalog's `review.nextReview` is.
 */
export const controlNoteFields = {
  why: z.string().trim().min(1).max(500).optional(),
  source: z.string().trim().min(1).max(200).optional(),
  removeWhen: z.string().trim().min(1).max(200).optional(),
  reviewBy: z.iso.date().optional()
};

export type ControlNote = z.infer<z.ZodObject<typeof controlNoteFields>>;

/** True when the UTC date of `now` is later than `reviewBy` (YYYY-MM-DD): the day itself is not yet past. */
export function reviewOverdue(reviewBy: string, now: Date): boolean {
  return reviewBy < now.toISOString().slice(0, 10);
}
