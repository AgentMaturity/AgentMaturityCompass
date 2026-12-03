import { z } from "zod";

const short = z.string().trim().min(1).max(256);
const defaults = {
  version: z.literal(1),
  subject: z.literal("span"),
  instruction: z.string().trim().min(1).max(2048),
};
export const typedRubric = z
  .discriminatedUnion("type", [
    z.strictObject({
      ...defaults,
      type: z.literal("numeric"),
      minimum: z.number().finite(),
      maximum: z.number().finite(),
      direction: z.enum([
        "higher-is-better",
        "lower-is-better",
        "target-value",
      ]),
    }),
    z.strictObject({
      ...defaults,
      type: z.literal("categorical"),
      categories: z.array(short).min(2).max(64),
      direction: z.literal("nominal"),
    }),
  ])
  .superRefine((r, ctx) => {
    if (
      r.type === "numeric"
        ? r.minimum > r.maximum
        : new Set(r.categories).size !== r.categories.length
    )
      ctx.addIssue({
        code: "custom",
        message: "Rubric bounds or distinct categories are invalid.",
      });
  });
export type TypedTraceRubric = z.infer<typeof typedRubric>;
export const traceLabels = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("reference"),
    value: z
      .string()
      .min(1)
      .max(8192)
      .refine((s) => Boolean(s.trim()), "text is blank"),
  }),
  z.strictObject({ kind: z.literal("numeric"), value: z.number().finite() }),
  z.strictObject({ kind: z.literal("category"), value: short }),
  z.strictObject({ kind: z.literal("reject") }),
  z.strictObject({ kind: z.literal("abstain") }),
]);
export function validateTraceLabel(input: unknown, rubric?: TypedTraceRubric) {
  const label = traceLabels.parse(input);
  if (label.kind === "reject" || label.kind === "abstain") return label;
  if (!rubric && label.kind === "reference") return label;
  if (
    rubric?.type === "numeric" &&
    label.kind === "numeric" &&
    label.value >= rubric.minimum &&
    label.value <= rubric.maximum
  )
    return label;
  if (
    rubric?.type === "categorical" &&
    label.kind === "category" &&
    rubric.categories.includes(label.value)
  )
    return label;
  throw new Error(
    "The submitted label is outside the pinned rubric type, range or categories."
  );
}
