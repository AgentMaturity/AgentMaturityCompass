import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import YAML from "yaml";
import { asAmcCalls } from "../src/cli/otherNames.js";
import { parseDomain } from "../src/domains/domainRegistry.js";
import { plannedVersion } from "../scripts/release-notes.mjs";

/**
 * examples/ and the README tell a new user exactly what to type. Nothing
 * checked that those commands still exist, so a rename anywhere in a 1,175-path
 * CLI would silently turn the onboarding path into an error message — the worst
 * possible place for one.
 *
 * This reads the CLI's own command inventory (`amc commands --json`) rather
 * than a hand-kept list, so it tracks renames automatically.
 */
function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".git") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

/** Words that follow "amc" in prose rather than naming a subcommand. */
const PROSE = new Set([
  "install", "is", "the", "and", "to", "for", "with", "can", "will", "you",
  "has", "a", "an", "in", "on", "as", "at", "by", "or", "it", "its", "was",
  "run", "runs", "uses", "does", "did", "from", "into", "that", "this",
  "cli", "commands", "command", "docs", "here", "now", "then", "also"
]);

interface CommandRow { path: string; aliases?: string[]; options: string[] }
interface CommandNode { children: Map<string, CommandNode>; options: Set<string> }

/** The options that every command accepts: those of `amc` itself and the help of commander. */
const GLOBAL_OPTIONS = ["--agent", "--json", "--no-color", "--no-menu", "--yes", "--help", "--version"];

function commandTree(rows: CommandRow[]): CommandNode {
  const node = (): CommandNode => ({ children: new Map(), options: new Set(GLOBAL_OPTIONS) });
  const at = (parent: CommandNode, name: string): CommandNode => {
    const child = parent.children.get(name) ?? node();
    parent.children.set(name, child);
    return child;
  };
  const tree = node();
  for (const row of [...rows].sort((a, b) => a.path.split(" ").length - b.path.split(" ").length)) {
    const names = row.path.split(" ");
    const parent = names.slice(0, -1).reduce(at, tree);
    const command = at(parent, names.at(-1)!);
    for (const option of row.options) {
      for (const flag of option.split(/,\s*/)) command.options.add(flag.split(" ")[0]!);
    }
    // An alias is one word beside the name, or a whole second path such as "comply report".
    for (const alias of row.aliases ?? []) {
      const words = alias.split(" ");
      (words.length === 1 ? parent : words.slice(0, -1).reduce(at, tree)).children.set(words.at(-1)!, command);
    }
  }
  return tree;
}

/** The first command or option in the words after `amc` that AMC does not have. A word after a command without children is an argument. */
function unknownPart(tree: CommandNode, text: string): string | null {
  let command = tree;
  let named = true;
  const path: string[] = [];
  // The command ends at its line, at a shell operator and at a word with a comma, a colon or a full stop behind it.
  // "--agent <id>" can stand in front of every command.
  const line = text.trim().split(/\n|\s(?:&&|\|\|?|;)(?:\s|$)/)[0]!.replace(/^--agent[ =]\S+\s+/, "");
  for (const word of asAmcCalls(line.replace(/(?<=\S)[.,:;)]+(?:\s.*)?$/, "").split(/\s+/))) {
    if (word === "--" || word === "--help") return null;
    if (word.startsWith("--")) {
      const option = /^--[\w-]*/.exec(word)![0];
      if (!command.options.has(option)) return `option ${option} of "${["amc", ...path].join(" ")}"`;
      named = false;
    } else if (word.startsWith("-") || !named || command.children.size === 0 || !/^[a-z][a-z0-9-]*$/.test(word)) {
      named = false;
    } else {
      const child = command.children.get(word);
      if (!child) return `command "${["amc", ...path, word].join(" ")}"`;
      command = child;
      path.push(word);
    }
  }
  return null;
}

/** The options without which each command stops, by its path: read from the running program just before it would answer. */
const REQUIRED_OPTIONS = `data:text/javascript,${encodeURIComponent(`
  import { createRequire } from "node:module";
  const { Command } = createRequire(process.cwd() + "/package.json")("commander");
  Command.prototype.parse = Command.prototype.parseAsync = function () {
    const rows = {};
    const walk = (command, path) => {
      rows[path.join(" ")] = command.options.filter((option) => option.mandatory && option.defaultValue === undefined).map((option) => option.long);
      for (const child of command.commands) walk(child, [...path, child.name()]);
    };
    walk(this, []);
    process.stdout.write(JSON.stringify(rows), () => process.exit(0));
  };
`)}`;

/** The required options that these words leave out. "…" says that something is left out on purpose. */
function leftOut(required: Record<string, string[]>, text: string): string[] {
  const words = asAmcCalls(text.replace(/^--agent[ =]\S+\s+/, "").split(/\s+/));
  const options = words.filter((word) => word.startsWith("--")).map((word) => /^--[\w-]*/.exec(word)![0]);
  if (options.includes("--help") || /\.\.\.|…/.test(text)) return [];
  const names = options.length === 0 ? [...words] : words.slice(0, words.findIndex((word) => word.startsWith("-")));
  while (names.length > 0 && !(names.join(" ") in required)) names.pop();
  /** The test of an agent stops until it knows which questions to ask. */
  if (names.join(" ") === "assurance run" && !["--all", "--pack", "--demo", "--station-questions"].some((option) => options.includes(option))) return ["--all or --pack"];
  /** These stop only while they run: until they know which person is signed in, or which run to read. */
  const running = /^audit (?:binder export-(?:request|execute)|request (?:create|approve))$/.test(names.join(" ")) ? ["--session-token-file"]
    : names.join(" ") === "indices" ? ["--run"] : [];
  return [...(required[names.join(" ")] ?? []), ...running].filter((option) => !options.includes(option));
}

/** In a page and its scripts, a tag or a shown prompt stands where a guide has a back-tick. */
const asGuide = (page: string): string => page.replace(/<[^<>\n]*>|'\$ /g, "`").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

/** The commands that a person copies: each one in a code block, and those with an option in a table or on a page. Without an option they only name a command there. */
function copiedCommands(file: string): string[] {
  const text = readFileSync(file, "utf8").replace(/\\\n\s*/g, " ");
  const page = /\.(?:html|js)$/.test(file);
  return (page ? text.split(/<\/?pre\b[^<>]*>/).map(asGuide) : text.split("```")).flatMap((raw, index) => {
    const block = index % 2 === 1;
    /** A name to fill in, such as <low|high>, is one word. */
    const part = raw.replace(/<[^<>\n`]*>/g, (name) => name.replace(/[|\s]+/g, "-"));
    return shownCommands(block || page ? part : part.split("\n").filter((line) => /^\s*\|/.test(line)).join("\n"))
      .map(({ words }) => words.trim()).filter((words) => block || words.includes(" --"));
  });
}

/** Every `amc …` in a code span or at the start of a code line or a comment line of a guide, with its line number. */
function shownCommands(text: string): Array<{ line: number; words: string }> {
  return [...text.matchAll(/(?:`|^[ \t>$#-]*(?:run: )?)amc((?: +[^\s`|&;#)]+)+)/gm)]
    .map((match) => ({ line: text.slice(0, match.index).split("\n").length, words: match[1]! }));
}

describe("documented commands resolve", () => {
  const dist = join(process.cwd(), "dist", "cli.js");
  if (!existsSync(dist)) {
    it.skip("requires a build (npm run build)", () => {});
    return;
  }

  const inventory = JSON.parse(
    execFileSync(process.execPath, [dist, "commands", "--json"], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024
    })
  ) as { total: number; commands: Array<{ path: string; aliases: string[] }> };

  const known = new Set<string>();
  for (const command of inventory.commands) {
    known.add(command.path);
    for (const alias of command.aliases ?? []) {
      const parts = command.path.split(" ");
      parts[parts.length - 1] = alias;
      known.add(parts.join(" "));
    }
  }

  const complete = (JSON.parse(execFileSync(process.execPath, [dist, "commands", "--json", "--include-internal"], {
    encoding: "utf8", maxBuffer: 64 * 1024 * 1024
  })) as { commands: CommandRow[] }).commands;
  const tree = commandTree(complete);

  it("exposes a non-trivial command surface to check against", () => {
    expect(inventory.total).toBeGreaterThan(500);
    expect(known.size).toBeGreaterThan(500);
  });

  const USER_FACING_DOCS = [
    "README.md",
    "docs/COMMANDS_BY_JOB.md",
    "docs/GETTING_STARTED.md",
    "docs/QUICKSTART.md",
    "docs/INSTALL.md",
    "docs/COMPLIANCE_FRAMEWORKS.md",
    "docs/GDPR_ARTICLE_COMPLIANCE.md",
    "docs/NO_CODE_GOVERNANCE.md",
    "docs/score-history.md",
    "docs/A4_FORGE.md",
    "docs/SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md",
    "docs/NATIVE_STUDIO_TASKS.md"
  ];

  /** Shell words that follow "amc" as an argument, not a subcommand. */
  const SHELL = new Set([
    "curl", "kubectl", "helm", "docker", "rm", "image", "amc", "sudo", "npm",
    "npx", "bash", "sh", "cd", "export", "echo", "cat", "git", "deploy"
  ]);

  const referencedIn = (body: string): Map<string, string> => {
    const found = new Map<string, string>();
    for (const match of body.matchAll(/\bamc\s+([a-z][a-z0-9-]*)(?:\s+([a-z][a-z0-9-]*))?/g)) {
      const [whole, first, second] = match;
      if (PROSE.has(first) || SHELL.has(first)) continue;
      const two = second && !PROSE.has(second) ? `${first} ${second}` : null;
      const path = two && known.has(two) ? two : first;
      if (!found.has(path)) found.set(path, whole);
    }
    return found;
  };

  it("every amc command shown in user-facing docs exists", () => {
    // docs/GETTING_STARTED.md told a new user to run `amc telemetry on` for a
    // feature AMC does not have; docs/score-history.md documented a whole CLI
    // for a module imported only by its own test.
    const missing: string[] = [];
    for (const doc of USER_FACING_DOCS) {
      const path = join(process.cwd(), doc);
      if (!existsSync(path)) continue;
      const body = readFileSync(path, "utf8");
      for (const [command, context] of referencedIn(body)) {
        // A doc may name a command precisely to say it does not exist.
        if (/never existed|there is no|no CLI command|There are none/i.test(body) &&
            !known.has(command)) {
          continue;
        }
        if (!known.has(command)) missing.push(`${doc}: "${context.trim()}"`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("the archived master reference still resolves against registered commands, including hidden historical readers", () => {
    const registered = new Set([...known, ...complete.map(row => row.path)]);
    const historical = readFileSync(join(process.cwd(), "docs/archive/AMC_MASTER_REFERENCE.md"), "utf8");
    expect(historical).toMatch(/^> \*\*Archived/);
    expect([...referencedIn(historical).keys()].filter(command => !registered.has(command))).toEqual([]);
  });

  it("every amc command shown in examples/ exists", () => {
    const files = walk(join(process.cwd(), "examples"));
    const referenced = new Map<string, string>();

    for (const file of files) {
      let body: string;
      try {
        body = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      for (const match of body.matchAll(/\bamc\s+([a-z][a-z0-9-]*)(?:\s+([a-z][a-z0-9-]*))?/g)) {
        const [, first, second] = match;
        if (PROSE.has(first)) continue;
        const two = second && !PROSE.has(second) ? `${first} ${second}` : null;
        // Prefer the two-word form when the CLI knows it; fall back to one word.
        const path = two && known.has(two) ? two : first;
        if (!referenced.has(path)) referenced.set(path, file.replace(`${process.cwd()}/`, ""));
      }
    }

    expect(referenced.size).toBeGreaterThan(10);
    const missing = [...referenced.entries()]
      .filter(([path]) => !known.has(path))
      .map(([path, file]) => `${path}  (${file})`);
    expect(missing).toEqual([]);
  });

  it("no example hides the failure of an amc command", () => {
    const hidden = walk(join(process.cwd(), "examples")).filter((path) => /\.(?:sh|ya?ml|md)$/.test(path))
      .flatMap((path) => readFileSync(path, "utf8").split("\n").map((line, index) => ({ line, at: `${relative(process.cwd(), path)}:${index + 1}` })))
      .filter(({ line }) => /\bamc\b.*\|\|\s*(?:true|:)(?:\s|$)/.test(line)).map(({ at }) => at);
    expect(hidden).toEqual([]);
  });

  it("every amc command that AMC itself prints exists", { timeout: 60_000 }, () => {
    /** Texts that start with "amc" and are sentences. */
    const notACommand = /^(?:connect needs|indices requires|acp refused)/;
    const wrong: string[] = [];
    let seen = 0;
    for (const path of walk(join(process.cwd(), "src"))) {
      const file = relative(process.cwd(), path);
      if (!/\.ts$/.test(file)) continue;
      const source = readFileSync(path, "utf8");
      if (!/["'`(]\s*amc /.test(source)) continue;
      const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true);
      const visit = (node: ts.Node): void => {
        const text = ts.isStringLiteralLike(node) ? node.text
          : ts.isTemplateExpression(node) ? node.head.text + node.templateSpans.map((span) => `<value>${span.literal.text}`).join("") : null;
        if (text !== null) {
          const quoted = [...text.matchAll(/[`']amc ([^`'\n]+)[`']/g)].map((match) => match[1]!);
          // For help about the bare command, check the option it describes.
          const call = node.parent;
          const flag = ts.isCallExpression(call) && call.expression.getText() === "program.option" && call.arguments[1] === node
            ? call.arguments[0] : undefined;
          const usage = flag && ts.isStringLiteralLike(flag) && /^amc alone(?: without a terminal)?: /.test(text)
            ? `amc ${flag.text}` : text.trim();
          for (const words of /^amc /.test(usage) ? [...quoted, usage.slice(4)] : quoted) {
            seen += 1;
            const unknown = notACommand.test(words) ? null : unknownPart(tree, words);
            if (unknown) wrong.push(`${file}:${parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1}: no ${unknown}`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(parsed);
    }
    expect(seen).toBeGreaterThan(500);
    expect(wrong).toEqual([]);
  });

  it("every amc command and option in the guides exists", () => {
    /** Places that name a command to say that AMC does not have it. */
    const saysSo: Record<string, RegExp> = {
      "docs/CUSTOM_ADAPTER.md": /^adapters create/, "docs/READING_ORDER.md": /^(?:baddge|otel|sla|fairness-audit|model-risk|sector-pack|deploy|infra|directory|xxx)\b/,
      "docs/INDUSTRY_OPERATING_PROFILES.md": /^policy approval sign/, "docs/AMC_TRUST_PROTOCOL.md": /^identity refresh/,
      "docs/score-history.md": /^score-history/, "docs/NO_CODE_GOVERNANCE.md": /^adapter add/, "docs/MCP_SERVER.md": /^approvals …/,
      "docs/adr/015-f2-blueprints.md": /^blueprint/
    };
    /** Plans, history and drafts: not instructions for a person who uses this version. */
    const notAGuide = /^docs\/(?:archive|program|mandate[^/]*|releases|internal|research|source-reviews)\//;
    const guides = ["docs", "integrations", "examples", "amc-action", "sdk", "vscode-extension", "website"]
      .flatMap((dir) => walk(join(process.cwd(), dir))).map((path) => relative(process.cwd(), path))
      .filter((file) => (/\.(?:md|ya?ml)$/.test(file) || /^website\/.*\.(?:html|js)$/.test(file)) && !notAGuide.test(file));
    expect(guides.length).toBeGreaterThan(200);
    const read = (file: string): string => /\.(?:html|js)$/.test(file) ? asGuide(readFileSync(file, "utf8")) : readFileSync(file, "utf8");
    const wrong = ["README.md", ...guides].flatMap((file) => shownCommands(read(file))
      .filter(({ words }) => !saysSo[file]?.test(words.trim()))
      .map(({ line, words }) => ({ line, unknown: unknownPart(tree, words) }))
      .filter(({ unknown }) => unknown !== null).map(({ line, unknown }) => `${file}:${line}: no ${unknown}`));
    expect(wrong).toEqual([]);

    const required = JSON.parse(execFileSync(process.execPath, ["--import", REQUIRED_OPTIONS, dist, "commands"], { encoding: "utf8" })) as Record<string, string[]>;
    expect(required["firewall export"]).toEqual(["--out"]);
    /** The notes of each version name one new option and not a whole command. The runbook begins with commands of an earlier AMC. */
    const copied = ["README.md", "CONTRIBUTING.md", ...guides].filter((file) => !["website/changelog.html", "docs/MIGRATION_RUNBOOK.md"].includes(file));
    expect(copied.flatMap((file) => copiedCommands(file).map((words) => ({ words, options: leftOut(required, words) }))
      .filter(({ options }) => options.length > 0).map(({ words, options }) => `${file}: amc ${words} needs ${options.join(" ")}`))).toEqual([]);
    // The bare command opens a chat, so a guide that promises a score names the option for it.
    expect(copied.filter((file) => /^amc +#[^\n]*scor|score again[^`]*```\w*\namc\n/im.test(readFileSync(file, "utf8")))).toEqual([]);
    const unknown = (domain: string): boolean => { try { parseDomain(domain); return false; } catch { return true; } };
    expect(copied.flatMap((file) => copiedCommands(file).flatMap((words) => /--domain[ =]([a-z][\w-]*)/.exec(words)?.[1] ?? [])
      .filter(unknown).map((domain) => `${file}: AMC has no domain ${domain}`))).toEqual([]);
    /** `amc guide` counts typed answers, and those reach L1 at most: a build that asks it for more never passes. Without a target it asks for L3. */
    expect(copied.flatMap((file) => shownCommands(read(file)).filter(({ words }) => /^\s*guide\b.*--ci\b/.test(words) && !/--target[ =]1\b/.test(words))
      .map(({ line, words }) => `${file}:${line}: amc${words} never passes`))).toEqual([]);
  });

  it("the command page names the options, variables and end codes that AMC has", () => {
    const page = readFileSync("website/docs/cli.html", "utf8");
    const named = (id: string): string[] => [...page.split(`id="${id}"`)[1]!.split("<h2")[0]!.matchAll(/<tr><td><code>([^<&\s]+)/g)].map((match) => match[1]!);
    expect(named("global-flags").sort()).toEqual([...GLOBAL_OPTIONS].sort());
    const read = new Set(walk(join(process.cwd(), "src")).filter((file) => file.endsWith(".ts")).flatMap((file) => readFileSync(file, "utf8").match(/\bAMC_[A-Z_]+\b/g) ?? []));
    expect(named("env-vars").length).toBeGreaterThan(5);
    expect(named("env-vars").filter((variable) => !read.has(variable))).toEqual([]);
    const help = execFileSync(process.execPath, [dist, "ask", "--help"], { encoding: "utf8" }).replace(/\s+/g, " ");
    const codes = [...help.split("End codes: ")[1]!.split(".")[0]!.matchAll(/(\d+) /g)].map((match) => match[1]!);
    expect(codes).toContain("6");
    expect(named("exit-codes")).toEqual(["0", "1", "2", ...codes]);
  });

  it("the pytest plugin's guides use the options that it has and install it from this repository", () => {
    const options = new Set([...readFileSync("integrations/pytest-amc/src/pytest_amc/plugin.py", "utf8").matchAll(/"(--amc-[a-z-]+)"/g)].map((match) => match[1]));
    expect(options.size).toBeGreaterThan(3);
    for (const file of ["integrations/pytest-amc/README.md", "integrations/pytest-amc/QUICKSTART.md", "integrations/pytest-amc/examples/test_example.py", "docs/integrations/ci-cd.md"]) {
      const text = readFileSync(file, "utf8");
      expect([...text.matchAll(/--amc-[a-z-]+/g)].map(([option]) => option).filter((option) => !options.has(option)), file).toEqual([]);
      // AMC publishes nothing on PyPI, so the bare name installs nothing, or a stranger's package.
      expect(text, file).not.toMatch(/pip install[^\n"]*\bpytest-amc\s*$/m);
    }
  });

  it("an action or workflow installs a release that a person can get, or builds its own checkout", () => {
    // While changesets wait for the next release, package.json names a version that nobody can download.
    const { published, version: planned } = plannedVersion(process.cwd());
    const available = planned === null ? [published, JSON.parse(readFileSync("package.json", "utf8")).version] : [published];
    const pins = ["action.yml", "amc-action/action.yml", ".github/workflows/amc-score.yml"].flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/VERSION="(\d+\.\d+\.\d+)"|currently "(\d+\.\d+\.\d+)"/g)].map((match) => ({ file, version: match[1] ?? match[2] })));
    expect(pins.length).toBeGreaterThan(0);
    expect(pins.filter(({ version }) => !available.includes(version))).toEqual([]);
    expect(available).toContain(/`amc-version` \| `(\d[\d.]*)`/.exec(readFileSync("amc-action/README.md", "utf8"))?.[1]);
    // The root action's default check is `regression`. A release that does not know the word lets every run pass.
    const root = YAML.parse(readFileSync("action.yml", "utf8")) as { runs: { steps: Array<{ name: string; run?: string }> } };
    expect(root.runs.steps.find(({ name }) => name === "Install AMC")?.run).toContain('install-cli.sh" local ');
  });
});
