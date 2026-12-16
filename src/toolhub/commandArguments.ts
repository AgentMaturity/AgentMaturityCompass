import { z } from "zod";
import { secretRegions } from "../shield/redaction/redactSecrets.js";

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

export function isToolhubCommand(request: { intentId: string; toolName: string }): boolean {
  return /^intent_[a-f0-9]{32}$/.test(request.intentId) && Object.hasOwn(commandInputs, request.toolName);
}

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

/** Use the signed tool name for short flags. A caller choosing a binary
 * called "git" for process.spawn does not get the Git tool's exceptions. */
export function privateCommandOption(toolName: string, argv: readonly string[]): boolean {
  const credential = /(?:apikey|auth(?:orization)?|bearer|cookie|credential|header|key|pass(?:word|phrase)?|secret|token|user)$/i;
  return argv.some(word => {
    if (toolName === "git.push" && word === "-u") return false;
    if (toolName === "process.spawn" && /^-[pHu]/i.test(word)) return true;
    if (!word.startsWith("-") && !/^[a-z0-9_-]+=/i.test(word)) return false;
    const name = word.split(/[=:\s]/, 1)[0] ?? "";
    return credential.test(name.replace(/[-_]/g, ""));
  });
}

/** A command can appear in a receipt's arguments, its consent and the
 * program's output (including simulated output). Decide once for all three. */
export function privateToolhubCommand(tool: string, input: Record<string, unknown>, program = toolhubProgram(tool, input)): boolean {
  if (!Object.hasOwn(commandInputs, tool)) return false;
  if (!program || input.env !== undefined || input.secret !== undefined || input.credential !== undefined) return true;
  if (privateCommandOption(tool, program.argv)) return true;
  const words = [program.binary, ...program.argv, program.cwd ?? ""];
  return words.some(word => secretRegions(word).length > 0) || secretRegions(words.join(" ")).length > 0;
}

/** The effective program and ordered words for both approval and evidence.
 * A rejected input can have a refusal record but never an invented command. */
export function toolhubProgram(tool: string, input: Record<string, unknown>) {
  if (commandArgumentError(tool, input, "toolhub")) return null;
  if (tool === "process.spawn") {
    const { binary, argv, cwd } = commandInputs[tool].parse(input);
    return { binary, argv, cwd };
  }
  if (tool === "git.status" || tool === "git.commit" || tool === "git.push") {
    return { binary: "git", argv: [tool.slice(4), ...toolhubGitWords(tool, input)], cwd: commandInputs[tool].parse(input).cwd };
  }
  return null;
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
