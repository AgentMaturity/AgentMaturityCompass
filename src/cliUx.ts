import { Help, type Command } from "commander";
import { calledByOthers } from "./cli/otherNames.js";
import { fold, logo, success } from "./cliFormat.js";
import surface from "./surface.json" with { type: "json" };

type SupportTier = keyof typeof surface.commands;
const tiers = new Map<string, SupportTier>();
for (const tier of Object.keys(surface.commands) as SupportTier[]) {
  for (const path of surface.commands[tier]) tiers.set(path, tier);
}

export function flattenCommandPaths(program: Command, options: { includeInternal?: boolean } = {}): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  const walk = (cmd: Command, prefix: string[]): void => {
    for (const child of cmd.commands) {
      if (!options.includeInternal && isInternalCommand(child)) continue;
      const next = [...prefix, child.name()];
      const full = next.join(" ");
      if (!seen.has(full)) {
        seen.add(full);
        out.push(full);
      }
      walk(child, next);
    }
  };

  walk(program, []);
  return out;
}

function editDistance(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  if (a.length === 0) {
    return b.length;
  }
  if (b.length === 0) {
    return a.length;
  }

  const dp: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) {
    dp[0]![j] = j;
  }

  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i]![j] = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + cost
      );
    }
  }

  return dp[a.length]![b.length]!;
}

export function suggestCommandPaths(input: string, commandPaths: string[], limit = 6): string[] {
  const query = input.trim().toLowerCase();
  if (!query) {
    return [];
  }
  const known = calledByOthers(query);
  if (known !== undefined) return known.slice(0, limit);

  const ranked = commandPaths
    .map((path) => {
      const normalized = path.toLowerCase();
      const tokens = normalized.split(/\s+/).filter(Boolean);
      const tokenDistance = tokens.length > 0
        ? Math.min(...tokens.map((token) => editDistance(query, token)))
        : editDistance(query, normalized);
      const fullDistance = editDistance(query, normalized);
      const prefixMatch = tokens.some((token) => token.startsWith(query));
      const score = prefixMatch ? 0 : Math.min(tokenDistance, fullDistance);
      return { path, score, prefixMatch };
    })
    .sort((a, b) => {
      if (a.score !== b.score) {
        return a.score - b.score;
      }
      if (a.prefixMatch !== b.prefixMatch) {
        return a.prefixMatch ? -1 : 1;
      }
      if (a.path.length !== b.path.length) {
        return a.path.length - b.path.length;
      }
      return a.path.localeCompare(b.path);
    });

  const threshold = Math.max(2, Math.floor(query.length * 0.65));
  return ranked
    .filter((entry) => entry.prefixMatch || entry.score <= threshold)
    .slice(0, limit)
    .map((entry) => entry.path);
}

export function parseUnknownCommandToken(message: string): string | null {
  const match = message.match(/unknown command ['\"]([^'\"]+)['\"]/i);
  return match?.[1] ?? null;
}

export interface CliCommandHighlight {
  path: string;
  description: string;
}

export interface CliCommandGroup {
  id: "evidence" | "score" | "incidents" | "audit" | "admin" | "lifecycle" | "eval";
  summary: string;
  highlights: CliCommandHighlight[];
}

export interface CliAliasEntry {
  aliasPath: string;
  targetPath: string;
  description: string;
}

export interface CliCommandInventoryEntry {
  path: string;
  tier?: SupportTier;
  name: string;
  description: string;
  aliases: string[];
  options: string[];
  subcommands: string[];
}

export const CLI_GROUPS: CliCommandGroup[] = [
  {
    id: "evidence",
    summary: "Evidence integrity, transparency, and bundle export",
    highlights: [
      { path: "evidence verify", description: "Run the workspace verification suite" },
      { path: "verify all", description: "Full trust/policy/plugin verification" },
      { path: "bundle export", description: "Export signed evidence bundle" },
      { path: "transparency verify-bundle", description: "Verify transparency export bundle" }
    ]
  },
  {
    id: "score",
    summary: "Maturity scoring and diagnostic execution",
    highlights: [
      { path: "diagnostic run", description: "Run maturity diagnostic" },
      { path: "diagnostic compare", description: "Compare two diagnostic runs" },
      { path: "score tier", description: "Interactive quick/standard/deep scorecard" },
      { path: "score production-ready", description: "Production readiness gate check" }
    ]
  },
  {
    id: "incidents",
    summary: "Incident workflows, alerts, and regression detection",
    highlights: [
      { path: "incident list", description: "List incidents by agent" },
      { path: "incident create", description: "Open a manual incident" },
      { path: "incidents alert", description: "Dispatch INCIDENT_CREATED event" },
      { path: "drift check", description: "Detect drift that can trigger incidents" }
    ]
  },
  {
    id: "audit",
    summary: "Audit binder, evidence requests, and control maps",
    highlights: [
      { path: "audit binder create", description: "Build an audit binder artifact" },
      { path: "audit request list", description: "List open evidence requests" },
      { path: "audit map verify", description: "Verify active compliance maps" },
      { path: "audit verify", description: "Verify audit policy signatures" }
    ]
  },
  {
    id: "admin",
    summary: "Operational health, identity, vault, and trust controls",
    highlights: [
      { path: "setup", description: "Guided first-time environment setup" },
      { path: "doctor", description: "System health + misconfiguration checks" },
      { path: "admin status", description: "Control plane status and signatures" },
      { path: "vault status", description: "Vault lock/unlock state" }
    ]
  },
  {
    id: "lifecycle",
    summary: "Workspace bootstrapping, bring-up, and routine verification",
    highlights: [
      { path: "lifecycle init", description: "Initialize .amc workspace" },
      { path: "lifecycle up", description: "Start control plane services" },
      { path: "lifecycle doctor", description: "Run health checks before deploy" },
      { path: "lifecycle verify", description: "Run full verification pass" },
      { path: "resource validate", description: "Validate governed resource drift" },
      { path: "resource apply", description: "Dry-run or accept governed resource changes" }
    ]
  },
  {
    id: "eval",
    summary: "Evaluation shortcuts for runs, comparisons, and what-if",
    highlights: [
      { path: "eval run", description: "Alias for diagnostic run" },
      { path: "eval compare", description: "Alias for diagnostic compare" },
      { path: "whatif equalizer", description: "Run equalizer what-if simulation" },
      { path: "e2e smoke", description: "Run deterministic smoke verification" }
    ]
  }
];

export const CLI_ALIASES: CliAliasEntry[] = [
  {
    aliasPath: "score",
    targetPath: "diagnostic run",
    description: "Default scoring shortcut"
  },
  {
    aliasPath: "eval run",
    targetPath: "diagnostic run",
    description: "Evaluation namespace shortcut"
  },
  {
    aliasPath: "eval compare",
    targetPath: "diagnostic compare",
    description: "Evaluation namespace shortcut"
  },
  {
    aliasPath: "lifecycle verify",
    targetPath: "verify all",
    description: "Lifecycle verification shortcut"
  }
];

function formatHelpRow(path: string, description: string): string {
  const left = `amc ${path}`;
  const width = 33;
  // Always at least one space: a path of `width` characters or more must not run into its description.
  return `  ${left.padEnd(width - 1)} ${description}`;
}

function commandPathSet(program: Command): Set<string> {
  return new Set(flattenCommandPaths(program));
}

function isInternalCommand(command: Command): boolean {
  return command.name().startsWith("_") || Boolean((command as Command & { _hidden?: boolean })._hidden);
}

export function buildCommandInventory(program: Command, options: { includeInternal?: boolean } = {}): CliCommandInventoryEntry[] {
  const entries: CliCommandInventoryEntry[] = [];
  const walk = (cmd: Command, prefix: string[], aliasPrefixes: string[][]): void => {
    for (const child of cmd.commands) {
      if (!options.includeInternal && isInternalCommand(child)) {
        continue;
      }
      const next = [...prefix, child.name()];
      const aliases = new Set(child.aliases());
      for (const aliasPrefix of aliasPrefixes) {
        aliases.add([...aliasPrefix, child.name()].join(" "));
      }
      entries.push({
        path: next.join(" "),
        tier: tiers.get(next.join(" ")),
        name: child.name(),
        description: child.description(),
        aliases: [...aliases],
        options: child.options.filter((option) => !option.hidden).map((option) => option.flags),
        subcommands: child.commands
          .filter((grandchild) => options.includeInternal || !isInternalCommand(grandchild))
          .map((grandchild) => grandchild.name())
      });

      const childAliasPrefixes = [
        ...aliasPrefixes.map((aliasPrefix) => [...aliasPrefix, child.name()]),
        ...child.aliases().flatMap((alias) => {
          const ownAliasPrefix = [...prefix, alias];
          const inheritedAliasPrefixes = aliasPrefixes.map((aliasPrefix) => [...aliasPrefix, alias]);
          return [ownAliasPrefix, ...inheritedAliasPrefixes];
        })
      ];
      walk(child, next, childAliasPrefixes);
    }
  };
  walk(program, [], []);
  return entries.sort((a, b) => a.path.localeCompare(b.path));
}

export function renderCommandInventoryMarkdown(entries: CliCommandInventoryEntry[]): string {
  const lines = [
    "# AMC CLI Command Inventory",
    "",
    "Generated from the live Commander command registry. Use this as the source of truth for docs and website command examples.",
    "",
    "| Command | Description | Options | Aliases |",
    "|---|---|---|---|"
  ];
  for (const entry of entries) {
    const command = `amc ${entry.path}`;
    const description = entry.description || "-";
    const options = entry.options.length > 0 ? entry.options.map((option) => `\`${option}\``).join("<br>") : "-";
    const aliases = entry.aliases.length > 0 ? entry.aliases.map((alias) => `\`${alias}\``).join(", ") : "-";
    lines.push(`| ${[`\`${command}\``, description, options, aliases].map((cell) => cell.replaceAll("|", "\\|")).join(" | ")} |`);
  }
  lines.push("");
  return lines.join("\n");
}

/** The short task list `amc --help` and `amc help` print; each row only when its command is registered. */
const START_ROWS: ReadonlyArray<[path: string, shown: string, description: string]> = [
  ["", "", "Chat with an AI in this folder."],
  ["up", "up / amc down", "Open AMC in your browser, or close it."],
  ["ask", "ask", "Ask one question and get only the answer."],
  ["menu", "menu", "Choose what to do from a list."],
  ["account", "account", "Make your account and keep your chats."],
  ["rules", "rules", "See and change what an AI may do here."],
  ["usage", "usage", "See what your chats used and what they cost."],
  ["login status", "login status", "See if Claude Code or Codex is signed in."],
  ["connect", "connect", "Watch an agent that works in another program."],
  ["look", "look", "See what AMC knows about your agent."],
  ["domain pack list", "domain pack list", "See the questions for your line of work."],
  ["init", "init", "Set up a folder with your own choices."],
  ["doctor", "doctor", "Check whether AMC works in this folder."]
];

/** What somebody meant who typed a name that AMC does not have: everyday commands when one is near, never more than two. */
export function meantCommands(typed: string, paths: string[]): string[] {
  const near = suggestCommandPaths(typed, paths), everyday = near.filter(path => path === "chat" || START_ROWS.some(([one]) => one === path));
  return (everyday.length > 0 ? everyday : near).slice(0, 2);
}

export function renderGroupedHelp(program: Command): string {
  const existing = commandPathSet(program);
  const rows = START_ROWS.filter(([path]) => path === "" || existing.has(path))
    .map(([, shown, description]) => formatHelpRow(shown, description));
  return [
    logo(["Agent Maturity Compass", "Chat with an AI or give an agent a job."]),
    "", "Usage: amc [command] [options]", "", "Start here:", ...rows, "",
    "More:", "  amc help <command>               Help for one command.",
    "  amc explain <word>               What a word of AMC means.",
    "  amc --help --all                 All commands and options."
  ].join("\n");
}

/** Group help only. The parser and the order of options in commands --json stay intact. */
export function guideTerminalCommands(program: Command): void {
  const chat = ["--ai", "--continue", "--effort", "--fast", "--tools", "--only-tools", "--agent", "--provider", "--model"];
  const guides: Record<string, [string[], string]> = {
    chat: [chat, "amc chat"],
    "agent-loop chat": [chat, "amc agent-loop chat --provider stub --tools none"],
    up: [["--demo", "--no-open"], "amc up"],
    status: [[], "amc status"],
    doctor: [["--json"], "amc doctor"],
    approvals: [[], "amc approvals list --agent default"],
    "approvals list": [["--agent", "--status"], "amc approvals list --agent default"],
    sessions: [[], "amc sessions list"],
    "sessions list": [["--agent", "--limit"], "amc sessions list"],
    verify: [["--expect-monitor", "--repair", "--json"], "amc verify"],
    score: [["--tier"], "amc score"],
    freeze: [[], "amc freeze status"],
    "freeze status": [["--agent"], "amc freeze status"],
    "freeze lift": [["--agent", "--incident", "--reason"], "amc freeze status"],
    connect: [["--agent", "--status"], "amc connect --status"]
  };
  const help = new Help();
  for (const [path, [common, next]] of Object.entries(guides)) {
    const cmd = path.split(" ").reduce<Command | undefined>((parent, name) =>
      parent?.commands.find(child => child.name() === name), program);
    if (!cmd) continue;
    for (const option of cmd.options) {
      if (!common.includes(option.long ?? "")) option.helpGroup("For experts");
    }
    cmd.configureHelp({
      minWidthToWrap: 16,
      commandDescription() { return ""; },
      formatHelp(command, helper) {
        return fold(command.description(), "") + "\n\n" + help.formatHelp(command, helper);
      },
      visibleOptions(command) {
        const rank = (flag = "") => {
          const index = common.indexOf(flag);
          return index < 0 ? common.length : index;
        };
        return help.visibleOptions(command).sort((a, b) => rank(a.long) - rank(b.long));
      },
      formatItem(term, termWidth, description, helper) {
        if (termWidth + 28 > (helper.helpWidth ?? 80)) {
          return "  " + term + (description ? "\n" + fold(description, "    ") : "");
        }
        return help.formatItem.call(helper, term, termWidth, description, helper);
      }
    });
    cmd.addHelpText("after", () => success("\nNext: " + next));
  }
}

const HELP_PROFILES = {
  core: {
    title: "Set up AMC and connect an agent",
    paths: ["up", "login status", "connect", "agent-loop chat", "doctor", "user init"]
  },
  operations: {
    title: "Operate and maintain an AMC workspace",
    paths: ["status", "down", "connect hooks health", "evidence verify", "backup create", "backup verify", "backup restore"]
  },
  audit: {
    title: "Review evidence and compliance",
    paths: ["quickscore", "report", "domain pack list", "compliance report", "audit binder create", "audit binder verify", "verify all"]
  }
};

export type HelpProfileName = keyof typeof HELP_PROFILES;
export const helpProfileNames = Object.keys(HELP_PROFILES);

export function renderHelpProfile(program: Command, name: HelpProfileName): string {
  const { title, paths } = HELP_PROFILES[name];
  const descriptions = new Map(buildCommandInventory(program).map(({ path, description }) => [path, description]));
  const rows = paths.flatMap((path) => {
    const description = descriptions.get(path);
    return description === undefined ? [] : [formatHelpRow(path, description)];
  });
  return [
    `AMC help profile: ${name} — ${title}`,
    "",
    ...rows,
    "",
    "For details, run amc help <command>. For the full list, run amc --help --all."
  ].join("\n");
}

export type CompletionShell = "zsh" | "bash" | "fish" | "powershell";

export const completionShells: CompletionShell[] = ["zsh", "bash", "fish", "powershell"];

function completionTree(commandPaths: string[]): {
  topLevel: string[];
  childrenByParent: Map<string, string[]>;
} {
  const topLevel = new Set<string>();
  const childrenByParent = new Map<string, Set<string>>();
  for (const path of commandPaths) {
    const parts = path.split(/\s+/).filter(Boolean);
    if (parts.length === 0) {
      continue;
    }
    topLevel.add(parts[0]!);
    for (let i = 0; i < parts.length - 1; i++) {
      const parent = parts.slice(0, i + 1).join(" ");
      const child = parts[i + 1]!;
      const set = childrenByParent.get(parent) ?? new Set<string>();
      set.add(child);
      childrenByParent.set(parent, set);
    }
  }
  const collapsed = new Map<string, string[]>();
  for (const [key, values] of childrenByParent.entries()) {
    collapsed.set(key, Array.from(values).sort((a, b) => a.localeCompare(b)));
  }
  return {
    topLevel: Array.from(topLevel).sort((a, b) => a.localeCompare(b)),
    childrenByParent: collapsed
  };
}

function renderBashCompletion(commandPaths: string[]): string {
  const paths = Array.from(new Set(commandPaths)).sort((a, b) => a.localeCompare(b));
  return [
    "_amc_complete() {",
    "  local cur ctx line next",
    "  cur=\"${COMP_WORDS[COMP_CWORD]}\"",
    "  ctx=\"\"",
    "  if (( COMP_CWORD > 1 )); then",
    "    ctx=\"${COMP_WORDS[@]:1:COMP_CWORD-1}\"",
    "  fi",
    "  local -a candidates",
    "  while IFS= read -r line; do",
    "    [[ -z \"$line\" ]] && continue",
    "    if [[ -n \"$ctx\" ]]; then",
    "      [[ \"$line\" == \"$ctx \"* ]] || continue",
    "      next=\"${line#\"$ctx\"}\"",
    "      next=\"${next# }\"",
    "    else",
    "      next=\"$line\"",
    "    fi",
    "    next=\"${next%% *}\"",
    "    [[ -n \"$next\" ]] && candidates+=(\"$next\")",
    "  done <<'__AMC_COMMANDS__'",
    ...paths,
    "__AMC_COMMANDS__",
    "  if (( ${#candidates[@]} == 0 )); then",
    "    return 0",
    "  fi",
    "  local unique",
    "  unique=\"$(printf '%s\\n' \"${candidates[@]}\" | sort -u | tr '\\n' ' ')\"",
    "  COMPREPLY=( $(compgen -W \"$unique\" -- \"$cur\") )",
    "}",
    "complete -F _amc_complete amc"
  ].join("\n");
}

function renderZshCompletion(commandPaths: string[]): string {
  const paths = Array.from(new Set(commandPaths)).sort((a, b) => a.localeCompare(b));
  return [
    "#compdef amc",
    "",
    "_amc_complete() {",
    "  local -a candidates",
    "  local context line next",
    "  context=\"\"",
    "  if (( CURRENT > 2 )); then",
    "    context=\"${(j: :)words[2,CURRENT-1]}\"",
    "  fi",
    "  while IFS= read -r line; do",
    "    [[ -z \"$line\" ]] && continue",
    "    if [[ -n \"$context\" ]]; then",
    "      [[ \"$line\" == \"$context \"* ]] || continue",
    "      next=\"${line#$context}\"",
    "      next=\"${next# }\"",
    "    else",
    "      next=\"$line\"",
    "    fi",
    "    next=\"${next%% *}\"",
    "    [[ -n \"$next\" ]] && candidates+=(\"$next\")",
    "  done <<'__AMC_COMMANDS__'",
    ...paths,
    "__AMC_COMMANDS__",
    "  candidates=(${(u)candidates})",
    "  compadd -- $candidates",
    "}",
    "",
    "compdef _amc_complete amc"
  ].join("\n");
}

function renderFishCompletion(commandPaths: string[]): string {
  const tree = completionTree(commandPaths);
  const lines: string[] = [];
  // The words before the cursor, without "amc", have to be this command.
  lines.push("function __amc_at", "  set -l typed (commandline -opc)", "  set -e typed[1]", "  test \"$typed\" = \"$argv\"", "end");
  lines.push(`complete -c amc -f -n "__amc_at" -a "${tree.topLevel.join(" ")}"`);
  for (const [parent, children] of tree.childrenByParent.entries()) {
    lines.push(`complete -c amc -f -n "__amc_at ${parent}" -a "${children.join(" ")}"`);
  }
  return lines.join("\n");
}

function renderPowerShellCompletion(commandPaths: string[]): string {
  const paths = Array.from(new Set(commandPaths)).filter(Boolean).sort((a, b) => a.localeCompare(b));
  return [
    "Register-ArgumentCompleter -Native -CommandName amc -ScriptBlock {",
    "  param($wordToComplete, $commandAst, $cursorPosition)",
    "  $typed = @($commandAst.CommandElements | Select-Object -Skip 1 | ForEach-Object { $_.ToString() })",
    "  if ($wordToComplete -ne '' -and $typed.Count -gt 0) { $typed = @($typed | Select-Object -SkipLast 1) }",
    "  $before = if ($typed.Count -eq 0) { '' } else { ($typed -join ' ') + ' ' }",
    "  $commands = @'",
    ...paths,
    "'@",
    "  $commands -split '\\r?\\n' |",
    "    Where-Object { $_.StartsWith($before) } |",
    "    ForEach-Object { $_.Substring($before.Length).Split(' ')[0] } |",
    "    Where-Object { $_ -ne '' -and $_.StartsWith($wordToComplete) } |",
    "    Sort-Object -Unique |",
    "    ForEach-Object { [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_) }",
    "}"
  ].join("\n");
}

export function generateCompletionScript(shell: CompletionShell, commandPaths: string[]): string {
  if (shell === "bash") {
    return renderBashCompletion(commandPaths);
  }
  if (shell === "zsh") {
    return renderZshCompletion(commandPaths);
  }
  if (shell === "powershell") {
    return renderPowerShellCompletion(commandPaths);
  }
  return renderFishCompletion(commandPaths);
}

export function cliDiscoverabilityFooter(): string {
  return [
    "",
    "Start with a task:",
    "  • Run a native task     → amc agent-loop guide",
    "  • Assess evidence       → amc (baseline/assessment)",
    "  • Connect an agent      → amc connect",
    "  • First-time setup      → amc          (chat) / amc up",
    "  • Health check          → amc doctor",
    "  • Start services        → amc up",
    "  • Full assessment       → amc          / amc run / amc score",
    "  • Govern resources      → amc resource validate / amc resource apply",
    "  • Run assurance         → amc assurance run --all",
    "  • Inspect traces        → amc trace list / amc trace inspect",
    "  • Build audit artifacts → amc audit binder create",
    "  • Explore interactively → amc shell",
    "",
    "Discoverability:",
    "  • Use 'amc help <command>' for detailed subcommand docs",
    "  • Use '--help' after any command path (for example: 'amc run --help')",
    "  • Set NO_COLOR=1 or pass '--no-color' for plain, non-colored output",
    "  • Use 'amc commands --markdown' to generate the live CLI inventory for docs",
    "  • Start with common entry points: amc, run, doctor, up, score, verify",
  ].join("\n");
}
