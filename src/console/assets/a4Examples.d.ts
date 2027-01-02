import type { industryStarters } from "../../a4/industryStarters.js";
import type { ReplyRules } from "../../attest/replyCheckSchema.js";

// copy-build-assets projects the public fields into a standalone module at build time.
type Starter = ReturnType<typeof industryStarters>[number];
type Example = Pick<Starter, "id" | "name" | "stationId" | "task" | "example" | "check" | "never">;
export declare const examples: ReadonlyArray<Example & { rules: ReplyRules; reply: string }>;
