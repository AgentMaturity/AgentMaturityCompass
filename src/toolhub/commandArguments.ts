import { z } from "zod";

// Empty and repeated arguments are significant. Refuse misspelled fields, even
// alongside a correctly spelled list, instead of silently running a default.
const words = z.array(z.string());
const folder = { cwd: z.string().nullish() };
const git = z.object({ ...folder, args: words.default([]) }).strict();
const commit = z.object({ ...folder, args: words.optional(), message: z.string().optional() }).strict()
  .refine(input => input.args === undefined || input.message === undefined, { message: "Use args or message, not both" });
const spawn = z.object({
  ...folder, binary: z.string().min(1), argv: words.default([]),
  env: z.record(z.string(), z.string()).optional(),
  // Legacy callers attach these private fields to the approval request. The
  // executor receives only the binary, argv, environment and folder below.
  secret: z.string().optional(), credential: z.string().optional(),
  command: z.null().optional() // older adapters explicitly marked an unused command field
}).strict().transform(({ binary, argv, env, cwd }) => ({ binary, argv, env, cwd }));

export const commandInputs = {
  "git.commit": commit,
  "git.push": git,
  "git.status": git,
  "process.spawn": spawn
};

// Studio exposes one fixed status operation. The native Git tool accepts its own list.
export const statusInput = git.extend({ args: z.tuple([z.literal("--porcelain")]).default(["--porcelain"]) });

export function commitWords(input: z.output<typeof commit>, fallback: string[]): string[] {
  return input.args ?? (input.message === undefined ? fallback : ["-m", input.message]);
}

/** Studio supplies these exact arguments at execution. Apply signed rules to them too. */
export function toolhubGitWords(tool: "git.status" | "git.commit" | "git.push", input: Record<string, unknown>): string[] {
  if (tool === "git.status") return statusInput.parse(input).args;
  if (tool === "git.commit") return commitWords(commandInputs[tool].parse(input), ["-m", "amc commit"]);
  return commandInputs[tool].parse(input).args;
}

/** Validate built-ins separately from optional policy checks. Vendor tools keep their own schema. */
export function commandArgumentError(tool: string, input: Record<string, unknown>, plane: "native" | "toolhub" = "native"): string | null {
  if (!Object.hasOwn(commandInputs, tool)) return null;
  const fixedStatus = tool === "git.status" && plane === "toolhub";
  const schema = fixedStatus ? statusInput : commandInputs[tool as keyof typeof commandInputs];
  const parsed = schema.safeParse(input);
  if (parsed.success) return null;
  const issue = parsed.error.issues[0];
  switch (issue?.path[0]) {
    case "cwd": return "working directory must be a string";
    case "message": return "message must be a string";
    case "binary": return "binary must be a non-empty string";
    case "env": return "env must map names to strings";
    case "argv": return "argv must be a list of strings";
    case "args": return fixedStatus ? "Omit args for the fixed Git status check" : "args must be a list of strings";
    default: return issue?.code === "custom" ? issue.message
      : tool === "process.spawn" ? "Use binary, argv, cwd and env for process.spawn"
      : tool === "git.commit" ? "Use args or message, and optionally cwd for git.commit"
      : "Use args and optionally cwd for Git";
  }
}
