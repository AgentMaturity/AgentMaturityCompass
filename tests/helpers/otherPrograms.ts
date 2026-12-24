import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Shapes of keys, put together when a test runs, so that none stands in a file of this repository. */
export const madeUpKeys = Object.freeze({ env: ["made", "up", "env", "value", "7731"].join("-"), header: `Bearer ${"h3ader".repeat(5)}`, shaped: `sk-${"a1B2".repeat(8)}`, signIn: ["sign", "in", "9942"].join("-") });

const skillText = (name: string, body: string, fields = ""): string => `---\nname: ${name}\ndescription: About ${name}.\n${fields}---\n${body}\n`;

/** Writes files below a folder; a text that is an array gets the right to start. */
export function putFiles(root: string, files: Readonly<Record<string, string | Buffer>>, mode = 0o644): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
    chmodSync(join(root, path), mode);
  }
}

/**
 * A made-up home of a person who used Claude Code and Codex, in the forms that their makers document. Every place that AMC
 * must not open is there too, with a value that a test can look for.
 */
export function madeUpHome(home: string): void {
  putFiles(home, {
    ".claude/CLAUDE.md": "# How I work\n\n- Answer in short sentences.\n- Write to me in German.\n- My phone is +49 171 555 01234.\n",
    ".claude/rules/style.md": "Use two spaces.\n",
    ".claude/rules/common/testing.md": "Write the test first.\n",
    ".claude/skills/letters/SKILL.md": skillText("letters", "Write a short letter. Then run scripts/send.sh."),
    ".claude/skills/letters/references/tone.md": "Friendly and plain.\n",
    ".claude/skills/letters/.env": `MAIL_KEY=${madeUpKeys.env}\n`,
    ".claude/skills/large/SKILL.md": skillText("large", "Read the big file."),
    ".claude/skills/large/data.txt": Buffer.alloc(3 * 1024 * 1024, "x"),
    ".claude/skills/README.txt": "Not a skill.\n",
    ".claude/skills/learned/one.md": "No SKILL.md here.\n",
    ".claude/commands/standup.md": "Write what I did yesterday.\n",
    ".claude/commands/git/undo.md": "Explain how to undo the last commit: $ARGUMENTS\n",
    ".claude/projects/-work-site/memory/MEMORY.md": "- [Tone](tone.md) — friendly\n",
    ".claude/projects/-work-site/memory/tone.md": "---\nname: tone\ndescription: Letters are friendly\n---\nLetters are friendly and short.\n",
    ".claude/projects/-work-site/4b1e.jsonl": `{"type":"user","text":"${madeUpKeys.signIn}"}\n`,
    ".claude/.credentials.json": `{"token":"${madeUpKeys.signIn}"}\n`,
    ".claude/settings.json": `${JSON.stringify({ hooks: { Stop: [{ command: "say done" }] }, permissions: { allow: ["Bash(*)"] }, env: { OTHER: madeUpKeys.env } })}\n`,
    ".claude.json": `${JSON.stringify({ oauthAccount: { token: madeUpKeys.signIn }, mcpServers: {
      tickets: { command: "npx", args: ["-y", "example-tickets"], env: { TICKETS_KEY: madeUpKeys.env } },
      "My Notes": { type: "http", url: "https://notes.example.com/mcp", headers: { Authorization: madeUpKeys.header } }
    }, projects: { "/work/site": { mcpServers: { local: { command: "node", args: ["server.mjs"] } } } } })}\n`,
    ".codex/AGENTS.md": "Answer in English.\n",
    ".codex/prompts/release.md": "Write the notes for the release.\n",
    ".codex/memories/work.md": "Works on a website.\n",
    ".codex/config.toml": `[mcp_servers.tickets]\ncommand = "npx"\nenv = { TICKETS_KEY = "${madeUpKeys.env}" }\n`,
    ".codex/auth.json": `{"token":"${madeUpKeys.signIn}"}\n`,
    ".codex/sessions/2026/12/rollout-1.jsonl": `{"text":"${madeUpKeys.signIn}"}\n`,
    ".agents/skills/shared/SKILL.md": skillText("shared", "Say it once.")
  });
  putFiles(home, { ".claude/skills/letters/scripts/send.sh": "#!/bin/sh\necho sent\n" }, 0o755);
  symlinkSync("../../.agents/skills/shared", join(home, ".claude", "skills", "shared"));
}

/** Everything below a folder: each path with its rights and what is in it, or where it leads. Two equal answers mean that nothing was touched. */
export function stateOf(folder: string): Readonly<Record<string, string>> {
  return Object.fromEntries((readdirSync(folder, { recursive: true }) as string[]).sort().map(path => {
    const stat = lstatSync(join(folder, path));
    const what = stat.isSymbolicLink() ? readlinkSync(join(folder, path)) : stat.isFile() ? createHash("sha256").update(readFileSync(join(folder, path))).digest("hex") : "folder";
    return [path, `${stat.mode.toString(8)} ${stat.mtimeMs} ${what}`];
  }));
}

/**
 * A small program named `codex` in a folder of its own, for the front of PATH. It answers `codex mcp list --json` with
 * `answer`, or never when that is null, and writes how it was started into `asked`.
 */
export function standInCodex(folder: string, answer: string | null): { readonly bin: string; readonly asked: string } {
  const bin = join(folder, "codex-bin"), asked = join(folder, "codex-asked.txt");
  putFiles(bin, { codex: `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(asked)}, JSON.stringify([process.argv.slice(2), process.cwd(), process.env.CODEX_HOME, Object.keys(process.env).filter(name => /PASSPHRASE/.test(name))]) + "\\n");\n${answer === null ? "setInterval(() => {}, 1000);" : `process.stdout.write(${JSON.stringify(answer)});`}\n` }, 0o755);
  return { bin, asked };
}
/** What Codex 0.180 prints for one program that is on and one address that is off. */
export const codexAnswer = (): string => JSON.stringify([
  { name: "tickets", enabled: true, disabled_reason: null, startup_timeout_sec: 20, tool_timeout_sec: null, auth_status: "unsupported",
    transport: { type: "stdio", command: "npx", args: ["-y", "example-tickets", "${HERE}"], env: { TICKETS_KEY: madeUpKeys.env }, env_vars: ["REGION"], cwd: null } },
  { name: "board", enabled: false, disabled_reason: null, startup_timeout_sec: null, tool_timeout_sec: null, auth_status: "unsupported",
    transport: { type: "streamable_http", url: "https://board.example.com/mcp", bearer_token_env_var: "BOARD_TOKEN", http_headers: { "X-Team": madeUpKeys.shaped }, env_http_headers: null, http_headers_helper_env_vars: [], http_headers_helper: null } }
]);
