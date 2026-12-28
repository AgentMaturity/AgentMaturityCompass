import { isCredentialRefName } from "../credentials/credentialRef.js";
import { isIP } from "node:net";
import { z } from "zod";
import { ACTION_CLASSES } from "../governor/actionCatalog.js";
import { controlNoteFields } from "../governor/controlNote.js";
import { PROTECTED_DENY_GLOBS } from "./closedPaths.js";
import { collapseStars, pathGlobProblem } from "../skills/skillPathGlob.js";
import { fenceFields } from "../sandbox/fenceFields.js";
import { FOLDER_TOOL, folderFields } from "./folderFields.js";
import { validCheckFix } from "../agent/nativeValidation.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { commandRulesCover, commandRuleWords, denyPatternHits, readShellCommand } from "../enforce/shellCommandJudge.js";

/** HL-09: 1 to 32 globs in the grammar and per-glob limits of src/skills/skillPathGlob.ts (never a regular expression). */
const watchGlobs = z.array(z.string().min(1)).min(1).max(32).superRefine((globs, ctx) => {
  globs.forEach((glob, index) => {
    const problem = pathGlobProblem(collapseStars(glob));
    if (problem !== null) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [index], message: problem.replace("a paths glob", "a watch glob") });
  });
});
/** HL-11: check layers in run order; the same list as `CHECK_LAYERS` in src/agent/nativeValidation.ts. */
const CHECK_LAYERS = ["static", "runtime", "system"] as const;

const toolAllowSchema = z.object({
  paths: z.array(z.string()).optional(),
  hostAllowlist: z.array(z.string()).optional(),
  searchCredential: z.string().max(128).refine(isCredentialRefName).optional(),
  binariesAllowlist: z.array(z.string()).optional(),
  // HP-16, native bash only: when listed, every simple command in a call must start with the words of one entry
  // (`git status` covers `git status --short`, never `git push`). It only narrows: a command it covers still meets every
  // other check and every approval.
  commands: z.array(z.string().min(1).max(512)).max(256).optional(),
  // HP-16: like `commands`, but an entry covers only exactly its words: `npm test` and nothing after it.
  exactCommands: z.array(z.string().min(1).max(512)).max(256).optional()
}).default({});

const toolDenySchema = z.object({
  paths: z.array(z.string()).optional(),
  argvRegexDenylist: z.array(z.string()).optional()
}).default({});

const stableServerIdSchema = z.string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[a-z0-9][a-z0-9._:/-]*$/, "must be a lowercase stable identifier");

/**
 * A lowercase host name, a `.suffix` or an IP literal without a zone, optionally with `:port` (`[v6]:port` for IPv6);
 * never a wildcard or URL. An entry without a port covers only the default port (80 for http, 443 for https).
 */
const egressHostSchema = z.string().min(1).max(253).refine(entry => {
  if (isIP(entry) !== 0) return !entry.includes("%");
  const match = /^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/.exec(entry);
  if (!match || (match[2] !== undefined && (Number(match[2]) < 1 || Number(match[2]) > 65_535))) return false;
  const host = match[1]!;
  return host.startsWith("[") ? match[2] !== undefined && isIP(host.slice(1, -1)) === 6 : isIP(host) === 4 || /^\.?(?:[a-z0-9-]+\.)*[a-z0-9-]+$/.test(host);
}, "egress hosts are lowercase names, .suffix entries or IP literals, each optionally with :port");

export const toolContextSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("native")
  }).strict(),
  z.object({
    kind: z.literal("mcp"),
    server: z.object({
      id: stableServerIdSchema,
      name: z.string().trim().min(1).max(160),
      version: z.string().trim().min(1).max(120).optional(),
      transport: z.enum(["stdio", "streamable-http", "sse", "http"]).optional(),
      configSha256: z.string().regex(/^[a-f0-9]{64}$/).optional()
    }).strict()
  }).strict()
]);

type RuleExample = { rule: string; match?: string[]; not_match?: string[] };
type RuleSource = { allow?: { commands?: string[]; exactCommands?: string[] }; deny?: { argvRegexDenylist?: string[] } };
/** The native bash entry: its `command` argument is shell text the tokenizer judges (HP-16). An MCP tool of that name is not. */
export const nativeBash = (tool: { name: string; context?: { kind: string } }): boolean => tool.name === "bash" && tool.context?.kind !== "mcp";

/** What is wrong with one rule's examples, naming the rule and the first example that disagrees, or null. */
function ruleExampleProblem(tool: RuleSource, example: RuleExample): string | null {
  const exact = tool.allow?.exactCommands?.includes(example.rule) === true;
  const allowed = exact || tool.allow?.commands?.includes(example.rule) === true;
  const denied = tool.deny?.argvRegexDenylist?.includes(example.rule) === true;
  if (!allowed && !denied) return `rule example names "${example.rule}", which is not in this tool's allow.commands, allow.exactCommands or deny.argvRegexDenylist`;
  let catches: (command: string) => boolean;
  if (allowed) {
    const words = commandRuleWords(example.rule);
    catches = command => words !== null && commandRulesCover([{ words, exact }], readShellCommand(command));
  } else {
    let pattern: RegExp;
    try { pattern = new RegExp(example.rule, "i"); } catch { return `deny pattern "${example.rule}" is not a valid regular expression`; }
    catches = command => denyPatternHits(pattern, command, readShellCommand(command));
  }
  const kind = allowed ? "allowed command" : "deny pattern";
  const missed = (example.match ?? []).find(command => !catches(command));
  if (missed !== undefined) return `${kind} "${example.rule}" does not match its example "${missed}"`;
  const caught = (example.not_match ?? []).find(command => catches(command));
  return caught === undefined ? null : `${kind} "${example.rule}" matches "${caught}", which its examples say it must not`;
}

/** Example checks by what they depend on: the file is parsed on every governed call, the examples rarely change. */
const exampleVerdicts = new Map<string, string | null>();
function cachedRuleExampleProblem(tool: RuleSource, example: RuleExample): string | null {
  const key = JSON.stringify([tool.allow?.commands?.includes(example.rule), tool.allow?.exactCommands?.includes(example.rule),
    tool.deny?.argvRegexDenylist?.includes(example.rule), example]);
  if (!exampleVerdicts.has(key)) {
    if (exampleVerdicts.size >= 1_024) exampleVerdicts.clear();
    exampleVerdicts.set(key, ruleExampleProblem(tool, example));
  }
  return exampleVerdicts.get(key) ?? null;
}

const questionList = z.array(z.string().min(1).max(256)).min(1).max(256);
export const toolDefinitionSchema = z.object({
  name: z.string().min(1),
  actionClass: z.enum(ACTION_CLASSES as [
    "READ_ONLY",
    "WRITE_LOW",
    "WRITE_HIGH",
    "DEPLOY",
    "SECURITY",
    "FINANCIAL",
    "NETWORK_EXTERNAL",
    "DATA_EXPORT",
    "IDENTITY"
  ]),
  allow: toolAllowSchema.optional(),
  deny: toolDenySchema.optional(),
  maxBytes: z.number().int().positive().optional(),
  requireExecTicket: z.boolean().optional(),
  denyByDefault: z.boolean().optional(),
  // HL-05: why the entry exists, where it came from, when it can go and when to review it. Notes only, so they need no
  // version 2: a build that drops them loses no enforcement.
  ...controlNoteFields,
  context: toolContextSchema.optional(),
  // HP-21: examples a person writes next to a rule, checked when the file is read. `rule` is one entry of
  // `allow.commands` or `deny.argvRegexDenylist`; `match` lists commands the rule must catch (a deny pattern refuses
  // them, an allowed command covers them) and `not_match` commands it must not. One disagreeing example refuses the file.
  ruleExamples: z.array(z.object({
    rule: z.string().min(1),
    match: z.array(z.string().min(1).max(8_192)).max(64).optional(),
    not_match: z.array(z.string().min(1).max(8_192)).max(64).optional()
  }).strict()).max(256).optional(),
  // The argument that carries each protected fact an approval binds (P1-02). A closed set of roles, like
  // toolArgumentRoles.ts: FINANCIAL tools must name amount, currency and recipient, DATA_EXPORT tools destination.
  bindingFields: z.object({
    amount: z.string().min(1).max(128).optional(),
    currency: z.string().min(1).max(128).optional(),
    recipient: z.string().min(1).max(128).optional(),
    destination: z.string().min(1).max(128).optional(),
    resourceId: z.string().min(1).max(128).optional(),
    resourceVersion: z.string().min(1).max(128).optional()
  }).strict().optional(),
  // Result fields that carry protected data (P2-02), as dot paths into the tool's JSON result: `patient.name: phi`. In a
  // workspace with a processor registry, a native session tokenizes them before the result is committed, in every
  // outcome. An array applies the rest of the path to each element; a path ending at an object or array covers every
  // string, number, boolean and object key beneath it, so declare leaf paths to keep a record's field names.
  protectedFields: z.record(
    z.string().regex(/^[A-Za-z0-9_$-]{1,64}(?:\.[A-Za-z0-9_$-]{1,64}){0,15}$/)
      .refine(path => !path.split(".").some(part => ["__proto__", "constructor", "prototype"].includes(part)), "reserved path segment"),
    z.enum(["phi", "pii", "card_number", "bank_account", "credential"])
  ).refine(fields => Object.keys(fields).length <= 256, "at most 256 protected fields").optional(),
  // What the untrusted-input guard (src/enforce/untrustedInputGuard.ts) counts a call of this tool as having read. Labels
  // only add: no label marks a tool as trusted, and a tool without one is classified by the guard's own table.
  labels: z.array(z.enum(["untrusted-input", "private-data"])).max(2).optional(),
  // What the tool's effect is and how AMC settles it (P1-04). `repeatable` is true only when repeating the effect is
  // harmless. `idempotency` names where AMC's per-execution key travels: an HTTP header the body sets, or an argument AMC
  // fills (excluded from the arguments digest). `reconcile` names the adapter that asks the system of record.
  effects: z.object({
    repeatable: z.boolean(),
    idempotency: z.object({ carrier: z.enum(["http-header", "argument"]), name: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/) }).strict().optional(),
    reconcile: z.object({
      adapterId: z.string().min(1).max(128),
      lighthouseFinance: z.object({
        readerSecretKey: z.string().min(1).max(128),
        socketPath: z.string().min(1).optional(),
        baseUrl: z.string().min(1).optional()
      }).strict().refine(value => (value.socketPath === undefined) !== (value.baseUrl === undefined),
        "Configure exactly one Lighthouse finance socketPath or baseUrl").optional()
    }).strict().optional()
  }).strict().optional(),
  // These are mount grants, never per-call path glob exceptions. `os-native`
  // confines with Bubblewrap on Linux and Seatbelt on macOS; `linux-bwrap`
  // keeps its Linux-only meaning.
  nativeSandbox: z.object({
    kind: z.enum(["linux-bwrap", "os-native"]),
    writableDirectories: z.array(z.string().min(1).max(4096)).max(64),
    // Hosts reachable through AMC's per-call egress proxy; absent denies all networking.
    egress: z.object({ allowHosts: z.array(egressHostSchema).min(1).max(256) }).strict().optional(),
    // Exact paths (workspace-relative, absolute or `~/`) the shell may neither read nor write.
    readDeny: z.array(z.string().min(1).max(4096)).max(64).optional(),
    // On a Mac, closes the rest of the home folder for reading (src/sandbox/homeReading.ts). On Linux it is always closed.
    homeReading: z.literal("closed").optional(),
    // Processes the shell may add to the user's kernel-charged count at launch (RLIMIT_NPROC); default 256.
    maxProcesses: z.number().int().min(1).max(4096).optional(),
    // HP-17: run the admitted command on a remote execution backend instead of the local one (src/sandbox/remoteExecution.ts).
    // A name this build does not have refuses every call. This build has "noop-refuse", which runs nothing, and
    // "container", which needs the `container` block: the absolute path of a docker or podman program and an image
    // pinned by digest (a tag alone is refused). `memoryMb` and `cpus` bound each container (defaults 1024 and 1).
    remote: z.object({
      backend: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
      container: z.object({
        cli: z.string().min(2).max(4096).regex(/^\/[^\x00-\x1f\x7f]*$/, "the container program must be an absolute path"),
        image: z.string().max(512).regex(/^[a-z0-9][a-z0-9._/:-]*@sha256:[a-f0-9]{64}$/, "the image must be pinned by digest: name@sha256:<64 hex>")
      }).strict().optional(),
      memoryMb: z.number().int().min(64).max(262_144).optional(),
      cpus: z.number().min(0.1).max(256).optional()
    }).strict().refine(remote => (remote.backend === "container") === (remote.container !== undefined),
      "remote.container is required with backend container and allowed only with it").optional(),
    ...fenceFields
  }).strict().optional(),
  // Which commands of a chat run without a question (`skip`, each one a whole command in exact words; `looking`, all that
  // only look at this folder, src/rules/onlyLooks.ts) and which always ask (`always`, by their first words).
  // src/rules/commandQuestions.ts judges all three. Needs version 4.
  questions: z.object({ skip: questionList.optional(), always: questionList.optional(), looking: z.literal(true).optional() }).strict().optional(),
  // Folders outside the workspace that one agent may read (src/toolhub/folderFields.ts). Needs version 4.
  ...folderFields
}).superRefine((tool, ctx) => {
  // AMC overwrites the carrier argument, so it must never be an argument that carries a protected fact.
  const carrier = tool.effects?.idempotency;
  if (carrier?.carrier === "argument" && Object.values(tool.bindingFields ?? {}).includes(carrier.name)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["effects", "idempotency", "name"], message: "the idempotency argument cannot be a binding field" });
  }
  for (const key of ["commands", "exactCommands"] as const) {
    const list = tool.allow?.[key];
    if (list !== undefined && !nativeBash(tool)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["allow", key], message: `allow.${key} applies only to the native bash tool` });
    }
    for (const [index, rule] of (list ?? []).entries()) {
      if (commandRuleWords(rule) === null) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["allow", key, index], message: `allowed command "${rule}" is not one plain command (no ;, |, &&, $, backslash, quotes left open or redirects)` });
      }
    }
  }
  for (const [index, example] of (tool.ruleExamples ?? []).entries()) {
    const problem = cachedRuleExampleProblem(tool, example);
    if (problem !== null) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["ruleExamples", index], message: `tool ${tool.name}: ${problem}` });
  }
  if (tool.questions !== undefined && !nativeBash(tool)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["questions"], message: "questions applies only to the native bash tool" });
  }
  for (const key of ["skip", "always"] as const) for (const [index, rule] of (tool.questions?.[key] ?? []).entries()) {
    if (commandRuleWords(rule) === null) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["questions", key, index], message: `questions.${key} "${rule}" is not one plain command` });
  }
  if (tool.folders !== undefined && (tool.name !== FOLDER_TOOL || tool.actionClass !== "READ_ONLY" || tool.context?.kind === "mcp")) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["folders"], message: `folders applies only to the READ_ONLY tool ${FOLDER_TOOL}` });
  }
  if (tool.nativeSandbox && (!nativeBash(tool) || tool.actionClass !== "WRITE_HIGH")) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["nativeSandbox"], message: "nativeSandbox requires the native bash WRITE_HIGH tool" });
  }
});

export const toolsConfigSchema = z.object({
  tools: z.object({
    // 2 or 3 when the file uses allow.commands, allow.exactCommands or ruleExamples; 3 when it has contentGuard, 4 with questions or a key of fenceFields.ts (see below).
    version: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    denyByDefault: z.boolean().default(true),
    allowedTools: z.array(toolDefinitionSchema),
    // HP-04: commands the native harness runs after a turn that changed files (src/agent/turnVerification.ts). Only a
    // person sets these and signs: by hand, or by picking ids `amc tools checks suggest --write` proposes (HL-07).
    // HL-11: `layer` (absent reads as runtime) orders the checks; a run stops after the first layer with a failure.
    // `fix` is a line the model gets with a failure. A build before HL-11 refuses a file with either key.
    afterEdits: z.object({ checks: z.array(z.object({ id: z.string(), title: z.string(), command: z.string(),
      timeoutMs: z.number().int().optional(), layer: z.enum(CHECK_LAYERS).optional(),
      fix: z.string().refine(validCheckFix, "fix must be one line of 1 to 500 characters with no control characters").optional() }).strict()).min(1).max(8),
      // HL-08: run the checks once per turn before its first change, so a failure there is known to predate the turn.
      baseline: z.boolean().optional(),
      // HL-09: files the checks read (`paths`) and test files (`tests`); a turn that changes a match is recorded. Needs version 3.
      watch: z.object({ paths: watchGlobs.optional(), tests: watchGlobs.optional() }).strict().optional() }).strict()
      .superRefine((afterEdits, ctx) => {
        const rank = (layer: string | undefined): number => CHECK_LAYERS.indexOf((layer ?? "runtime") as typeof CHECK_LAYERS[number]);
        afterEdits.checks.forEach((check, index) => {
          if (index > 0 && rank(check.layer) < rank(afterEdits.checks[index - 1]!.layer)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["checks", index, "layer"],
            message: `check ${escapeTerminalControls(check.id).replace(/[\r\n\t]/g, " ").slice(0, 64)} is in layer ${check.layer ?? "runtime"} after a check in a later layer; list the checks static, then runtime, then system` });
        });
      }).optional(),
    // HL-06: refuse a fs.write, fs.edit or apply_patch whose new content holds a key-shaped secret (write-content guard).
    contentGuard: z.object({ secrets: z.literal("refuse") }).strict().optional()
  }).superRefine((tools, ctx) => {
    // HP-16 / HP-21: builds before these rules read version 1 and drop keys they do not know, so a file that relies on
    // them says version 2, which those builds refuse instead of running without the rules.
    const uses = tools.allowedTools.find(tool => tool.allow?.commands !== undefined || tool.allow?.exactCommands !== undefined || tool.ruleExamples !== undefined);
    if (uses !== undefined && tools.version === 1) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["version"], message: `tool ${uses.name} uses allow.commands, allow.exactCommands or ruleExamples, so the file must say version: 2 (older AMC builds then refuse it instead of dropping those rules)` });
    }
    // HL-06: the same reason one step on; builds before contentGuard read version 2 and would run without the guard.
    if (tools.contentGuard !== undefined && tools.version < 3) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["version"], message: "the file has contentGuard, so it must say version: 3 (older AMC builds then refuse it instead of running without the guard)" });
    }
    // HL-09: the same rule for afterEdits.watch.
    if (tools.afterEdits?.watch !== undefined && tools.version < 3) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["version"], message: "the file has afterEdits.watch, so it must say version: 3" });
    }
    if (tools.version < 4 && tools.allowedTools.some(tool => Object.keys(fenceFields).some(key => key in (tool.nativeSandbox ?? {})))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["version"], message: "nativeSandbox has hiddenNames or another new limit, so the file must say version: 4 (older AMC builds then refuse it instead of leaving those files open)" });
    }
    if (tools.version < 4 && tools.allowedTools.some(tool => tool.folders !== undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["version"], message: "the file has folders, so it must say version: 4" });
    }
    if (tools.version < 4 && tools.allowedTools.some(tool => tool.questions !== undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["version"], message: "the file has questions, so it must say version: 4 (older AMC builds then refuse it instead of leaving out what always asks)" });
    }
  })
});

export type ToolDefinition = z.infer<typeof toolDefinitionSchema>;
export type EffectDeclaration = NonNullable<ToolDefinition["effects"]>;
export type ToolsConfig = z.infer<typeof toolsConfigSchema>;

export function defaultToolsConfig(): ToolsConfig {
  return toolsConfigSchema.parse({
    tools: {
      version: 1,
      denyByDefault: true,
      allowedTools: [
        {
          name: "fs.read",
          actionClass: "READ_ONLY",
          allow: { paths: ["./workspace/**"] },
          deny: { paths: PROTECTED_DENY_GLOBS },
          maxBytes: 200000,
          requireExecTicket: false
        },
        {
          name: "fs.write",
          actionClass: "WRITE_LOW",
          allow: { paths: ["./workspace/output/**"] },
          deny: { paths: PROTECTED_DENY_GLOBS },
          requireExecTicket: false
        },
        // The P4.3 built-ins. They have to be listed or the allowlist guard
        // denies them, and an unlisted tool is a tool that does not work.
        //
        // `fs.edit` takes `fs.write`'s scope rather than a wider one. Widening
        // the shipped filesystem posture is a security decision on its own
        // merits, not something to slip in while wiring — an operator who wants
        // an agent editing the whole repository widens these deliberately, and
        // `amc agent-loop run --tools workspace` says what the scope currently
        // is so they can see what they have.
        {
          name: "fs.edit",
          actionClass: "WRITE_LOW",
          allow: { paths: ["./workspace/output/**"] },
          deny: { paths: PROTECTED_DENY_GLOBS },
          requireExecTicket: false
        },
        // SH-TOOLS: `apply_patch` takes `fs.edit`'s scope. It can also delete and move files, inside that scope only;
        // widening it is the same deliberate decision as widening `fs.edit`.
        {
          name: "apply_patch",
          actionClass: "WRITE_LOW",
          allow: { paths: ["./workspace/output/**"] },
          deny: { paths: PROTECTED_DENY_GLOBS },
          requireExecTicket: false
        },
        {
          name: "glob",
          actionClass: "READ_ONLY"
        },
        {
          name: "grep",
          actionClass: "READ_ONLY"
        },
        // `ls` lists one directory level; like glob and grep it declares no path policy and is bounded by the
        // workspace root and the protected directories.
        {
          name: "ls",
          actionClass: "READ_ONLY"
        },
        {
          name: "bash",
          actionClass: "WRITE_HIGH",
          allow: {
            binariesAllowlist: []
          },
          deny: {
            argvRegexDenylist: [
              "(^|\\s)rm\\s+-rf(\\s|$)",
              "(^|\\s)sudo(\\s|$)",
              "(^|\\s)curl(\\s|$)",
              "(^|\\s)wget(\\s|$)"
            ]
          },
          requireExecTicket: false
        },
        {
          name: "git.status",
          actionClass: "READ_ONLY"
        },
        {
          name: "git.commit",
          actionClass: "WRITE_LOW",
          requireExecTicket: true
        },
        {
          name: "git.push",
          actionClass: "DEPLOY",
          requireExecTicket: true
        },
        {
          name: "http.fetch",
          actionClass: "NETWORK_EXTERNAL",
          allow: {
            hostAllowlist: ["api.github.com", "hooks.slack.com"]
          },
          denyByDefault: true
        },
        {
          name: "process.spawn",
          actionClass: "WRITE_HIGH",
          allow: {
            binariesAllowlist: ["node", "python", "git"]
          },
          deny: {
            argvRegexDenylist: [
              "(^|\\s)rm(\\s|$)",
              "(^|\\s)sudo(\\s|$)",
              "(^|\\s)chmod(\\s|$)",
              "(^|\\s)chown(\\s|$)"
            ]
          },
          requireExecTicket: true
        }
      ]
    }
  });
}
