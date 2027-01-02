import { z } from "zod";
import { VARIABLE_NAME_PATTERN } from "../prompt/assembly/promptTypes.js";

const maxVariables = 32;
const text = z.string().max(16384);
export const playgroundInput = z.strictObject({
  baseline: text, candidate: text.min(1),
  variables: z.record(z.string().max(64).regex(VARIABLE_NAME_PATTERN), z.string().max(1024))
    .refine(values => Object.keys(values).length <= maxVariables, "Use at most 32 variables.").meta({ maxProperties: maxVariables }),
});

export const stageName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/);
export const stageDigest = z.string().regex(/^[a-f0-9]{64}$/);
const selection = z.string().min(1).max(96);
const transition = z.strictObject({ expected: stageDigest.nullable(), target: selection });
export const stageAction = z.discriminatedUnion("action", [
  z.strictObject({action:z.literal("stream"),event:stageDigest,prompt:z.string().min(1).max(4096),maxTokens:z.number().int().min(1).max(512)}),
  z.strictObject({ action: z.literal("open"), snapshot: selection }),
  z.strictObject({ action: z.literal("save"), snapshot: selection, parentSha256: stageDigest, instructions: z.string().min(1).max(16384) }),
  transition.extend({ action: z.literal("prepare") }), transition.extend({ action: z.literal("apply"), subject: stageDigest }),
]);
