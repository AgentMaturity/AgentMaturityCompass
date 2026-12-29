/**
 * HP-29 / HP-30 / HP-33: `amc skills` (list, inbox, review, sign, add-plugin) and `amc import --skills-and-settings`.
 */
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerSkillsCommands } from "../src/cli-skills-commands.js";
import { registerNeutralImportCommands } from "../src/cli-import-commands.js";
import { governedSkillCatalog } from "../src/skills/skillTiers.js";
import { readClaudePluginManifest } from "../src/skills/claudePlugins.js";
import { workspaceSkillRoots } from "../src/skills/skillTurn.js";
import { readSkillTrust, reviewKey } from "../src/skills/skillTrustStore.js";
import { openLedger } from "../src/ledger/ledger.js";
import { skillToolState } from "../src/skills/skillToolGrant.js";
import { unlockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { operatorTrustHome } from "./helpers/trustContext.js";
import { UNANSWERED, unanswered } from "./helpers/terminalAnswers.js";

// A person at a terminal who types the word asked for (the real check needs a TTY; see the "person check" tests).
const person = { answer: null as string | null, asked: [] as string[], check: async (_ws: string, word: string, what: string) => { person.asked.push(word); return person.answer === null ? null : person.answer === word ? null : `refused: ${what}`; } };
let base: string, workspace: string, claude: string, amcHome: string, cwd: string, out: string[], err: string[];
const skill = (root: string, name: string, description: string, body: string): string => {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`);
  return join(root, name);
};
async function amc(...argv: string[]): Promise<string> {
  const program = new Command().exitOverride();
  registerSkillsCommands(program, person.check);
  registerNeutralImportCommands(program, () => undefined, person.check);
  out = []; err = []; process.exitCode = undefined;
  await program.parseAsync(["node", "amc", ...argv]);
  return out.join("\n");
}
const held = () => governedSkillCatalog(workspaceSkillRoots(workspace, amcHome)).held;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-skill-cli-")));
  workspace = join(base, "ws"); claude = join(base, "claude"); amcHome = join(base, "amc-home");
  mkdirSync(join(workspace, ".git"), { recursive: true });
  vi.stubEnv("AMC_CLAUDE_HOME", claude);
  vi.stubEnv("AMC_HOME", amcHome);
  for (const name of AGENT_ENV_MARKERS) vi.stubEnv(name, undefined as unknown as string);
  cwd = process.cwd(); process.chdir(workspace);
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { out.push(args.join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { err.push(args.join(" ")); });
});
afterEach(() => { process.chdir(cwd); vi.restoreAllMocks(); vi.unstubAllEnvs(); process.exitCode = undefined; rmSync(base, { recursive: true, force: true }); });

describe("person check", () => {
  it("the default check refuses without an interactive terminal, and a wrong typed word records nothing", async () => {
    const { personConfirms } = await import("../src/cli-skills-commands.js");
    expect(await personConfirms(workspace, "accept", "accept skill x")).toMatch(/needs an interactive terminal with no agent marker, and stdin is not a terminal/);
    skill(join(claude, "skills"), "deploy", "Ship it", "Run the deploy.");
    const digest = held()[0]!.governance.treeSha256!;
    const check = vi.spyOn(person, "check");
    person.answer = "nope";
    await amc("skills", "review", "deploy", "--accept", digest);
    expect(check).toHaveBeenCalledWith(workspace, "accept", "accept skill deploy as it is now", "amc skills review");
    expect(err.join("\n")).toBe("refused: accept skill deploy as it is now");
    check.mockRejectedValueOnce(unanswered());
    await amc("skills", "review", "deploy", "--accept", digest);
    expect(err).toEqual([UNANSWERED]);
    expect(readSkillTrust()).toMatchObject({ reviews: {} });
    person.answer = null;
  });

  it("review asks once for the skills chosen on screen and leaves the others waiting", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "skill-cli-fixture");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    unlockVault(workspace, "skill-cli-fixture");
    for (const name of ["letters", "minutes"]) skill(join(claude, "skills"), name, "About it", "Write it.");
    expect(await amc("skills", "review")).toContain("letters");
    const input = await import("../src/setup/codingAdoption.js");
    const line = vi.spyOn(input, "readTypedLine").mockResolvedValueOnce("maybe").mockResolvedValueOnce("y").mockResolvedValueOnce("n").mockResolvedValue("q");
    const check = vi.spyOn(person, "check");
    const old = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    try {
      Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
      const shown = await amc("skills", "review");
      expect(shown).toContain("Accepted: letters.");
      expect(check).toHaveBeenCalledExactlyOnceWith(workspace, "", "accept letters", "amc skills review");
      expect(held().map(one => one.name)).toEqual(["minutes"]);
      expect(await amc("skills", "review", "minutes")).toContain("Nothing was recorded.");
      expect(line).toHaveBeenCalledTimes(4);
      expect(check).toHaveBeenCalledOnce();
    } finally {
      if (old) Object.defineProperty(process.stdin, "isTTY", old);
      else Reflect.deleteProperty(process.stdin, "isTTY");
    }
  });

  it("review takes a no for the named version and refuses conflicting choices", async () => {
    skill(join(claude, "skills"), "letters", "About it", "Write it.");
    const digest = held()[0]!.governance.treeSha256!;
    await amc("skills", "review", "--accept", digest);
    expect(err.join()).toContain("Name the skill");
    await amc("skills", "review", "letters", "--accept", digest, "--reject", digest);
    expect(err.join()).toContain("Give --accept or --reject");
    const result = await amc("skills", "review", "letters", "--reject", digest, "--json");
    expect(JSON.parse(result)).toMatchObject({ ok: true, review: { decision: "rejected", treeSha256: digest } });
  });
});

describe("amc skills accept", () => {
  it("takes several in one yes, records nothing without it, and names the ones to read first", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "skill-cli-fixture");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    unlockVault(workspace, "skill-cli-fixture");
    for (const name of ["letters", "minutes"]) skill(join(claude, "skills"), name, "About it", "Write it.");
    const wipes = skill(join(claude, "skills"), "wipes", "Clean up", "Clean up.");
    writeFileSync(join(wipes, "run.sh"), "rm -rf ~/\n");
    person.asked.length = 0; person.answer = "nope";
    await amc("skills", "accept", "letters", "minutes");
    expect([person.asked, err.join(), Object.keys((readSkillTrust() as { reviews: object }).reviews)]).toEqual([["accept"], "refused: accept these 2 skills", []]);
    person.answer = null;
    expect(await amc("skills", "accept", "letters", "wipes")).toBe("");
    expect(err.join()).toBe("wipes has to be read first. Do that with: amc skills review wipes. Nothing was recorded.");
    const said = await amc("skills", "accept", "letters", "minutes");
    expect(said).toContain("You did not open these texts.");
    expect(said).toContain("Accepted: letters, minutes.");
    expect(await amc("skills", "accept", "letters")).toBe("");
    expect(err.join()).toBe("letters is in use already. Nothing was recorded.");
  }, 60_000);
});

describe("amc skills by-itself", () => {
  it("asks a person before it opens, closes without a question while the vault is open, and signs a row for each", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "skill-cli-fixture");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    unlockVault(workspace, "skill-cli-fixture");
    person.asked.length = 0; person.answer = "nope";
    await amc("skills", "by-itself", "on");
    expect([err.join(), skillToolState(workspace)]).toEqual(["refused: let an AI start skills by itself", "missing"]);
    person.answer = null;
    await amc("skills", "by-itself", "on");
    expect([out.at(-1), skillToolState(workspace)]).toEqual(["An AI may start skills by itself now, in the next chat that uses this folder.", "listed"]);
    skill(join(claude, "skills"), "deploy", "Ship it", "Run the deploy.");
    expect(await amc("skills", "by-itself", "off", "deploy")).toBe("An AI starts deploy only when you type /deploy now. This counts at once.");
    expect(await amc("skills", "by-itself", "off", "deploy")).toContain("Already so");
    await amc("skills", "by-itself", "maybe");
    expect(err.join()).toBe("Say on or off. For example: amc skills by-itself on");
    expect(person.asked).toEqual(["on", "on"]);
    const ledger = openLedger(workspace, { readonly: true });
    try {
      const rows = (ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE meta_json LIKE '%SKILL_%' ORDER BY rowid").pluck().all() as string[]).map(row => (JSON.parse(row) as { auditType: string }).auditType);
      expect(rows).toEqual(["SKILL_TOOL_ADDED", "SKILL_SWITCHED"]);
    } finally { ledger.close(); }
  }, 60_000);
});

describe("amc skills", () => {
  it("lists, shows the inbox, shows the text for review, and records only the exact digest a person accepts", async () => {
    skill(join(claude, "skills"), "deploy", "Ship it", "Run the deploy.");
    expect(await amc("skills", "list")).toContain("deploy waits for your yes.");
    expect(await amc("skills", "inbox")).toMatch(/deploy/);
    const shown = await amc("skills", "review", "deploy");
    expect(shown).toContain("Run the deploy.");
    expect(shown).toMatch(/File SKILL\.md: \d+ bytes, text, scan: none/);
    const digest = /--accept ([0-9a-f]{64})/.exec(shown)![1]!;
    await amc("skills", "review", "deploy", "--accept", "0".repeat(64));
    expect(err.join("\n")).toMatch(/not this skill's current digest/);
    expect(process.exitCode).toBe(1);
    await amc("skills", "review", "deploy", "--accept", digest);
    expect(out.join("\n")).toBe("Recorded: accepted deploy. A change to any of its files needs a new review.");
    expect(await amc("skills", "list", "--json")).toContain('"tier": "reviewed"');
    expect(await amc("skills", "inbox")).toBe("No skill waits for you.");
  });

  it("refuses review, sign and add-plugin in an agent's process", async () => {
    skill(join(claude, "skills"), "deploy", "Ship it", "Run the deploy.");
    const digest = held()[0]!.governance.treeSha256!;
    vi.stubEnv("CLAUDECODE", "1");
    await amc("skills", "review", "deploy", "--accept", digest);
    expect(err.join("\n")).toMatch(/AI agent/);
    await amc("skills", "sign", "deploy", "--key", "k", "--pubkey", "p");
    expect(err.join("\n")).toMatch(/AI agent/);
    expect(readSkillTrust()).toMatchObject({ reviews: {} });
  });

  it("signs a skill so it loads where the trust list admits the key", async () => {
    const pair = generateKeyPairSync("ed25519");
    writeFileSync(join(base, "k.pem"), pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString());
    writeFileSync(join(base, "p.pem"), pair.publicKey.export({ format: "pem", type: "spki" }).toString());
    const home = operatorTrustHome([{ publicKeyPem: readFileSync(join(base, "p.pem"), "utf8"), purposes: ["release"] }]);
    try {
      vi.stubEnv("AMC_HOME", home);
      skill(join(claude, "skills"), "deploy", "Ship it", "Run the deploy.");
      await amc("skills", "sign", "deploy", "--key", join(base, "k.pem"), "--pubkey", join(base, "p.pem"));
      expect(await amc("skills", "list")).toContain("deploy works, it is signed.");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});

describe("no write follows a planted link", () => {
  it("sign: a SKILL.sig.json link is refused (the skill is held) and its target is untouched", async () => {
    const pair = generateKeyPairSync("ed25519");
    writeFileSync(join(base, "k.pem"), pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString());
    writeFileSync(join(base, "p.pem"), pair.publicKey.export({ format: "pem", type: "spki" }).toString());
    const dir = skill(join(claude, "skills"), "deploy", "Ship it", "Run the deploy.");
    writeFileSync(join(base, "victim.txt"), "keep me");
    symlinkSync(join(base, "victim.txt"), join(dir, "SKILL.sig.json"));
    expect(held()[0]).toMatchObject({ name: "deploy", state: "unreadable" });
    await amc("skills", "sign", "deploy", "--key", join(base, "k.pem"), "--pubkey", join(base, "p.pem"));
    expect(process.exitCode).toBe(1);
    expect(readFileSync(join(base, "victim.txt"), "utf8")).toBe("keep me");
  });

  it("sign: refuses a target that exists and is not a regular file", async () => {
    const pair = generateKeyPairSync("ed25519");
    writeFileSync(join(base, "k.pem"), pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString());
    writeFileSync(join(base, "p.pem"), pair.publicKey.export({ format: "pem", type: "spki" }).toString());
    skill(join(claude, "skills"), "deploy", "Ship it", "Run the deploy.");
    // Planted after discovery: the writer itself must refuse a link at the target.
    const { writeContained } = await import("../src/utils/containedFs.js");
    const dir = join(claude, "skills", "deploy");
    writeFileSync(join(base, "victim2.txt"), "keep me");
    symlinkSync(join(base, "victim2.txt"), join(dir, "SKILL.sig.json"));
    expect(() => writeContained(dir, "SKILL.sig.json", "x", 0o644)).toThrow(/symlink/);
    expect(readFileSync(join(base, "victim2.txt"), "utf8")).toBe("keep me");
  });

  it("a link inside a skill folder holds the skill", () => {
    const dir = skill(join(claude, "skills"), "deploy", "Ship it", "Run the deploy.");
    symlinkSync("/etc/hosts", join(dir, "hosts"));
    expect(held()[0]).toMatchObject({ state: "unreadable" });
  });

  it("import: a link planted where the skill would be copied is refused and nothing is written through it", async () => {
    const source = join(base, "dot-claude");
    skill(join(source, "skills"), "notes", "Notes", "Write notes.");
    mkdirSync(join(amcHome, "skills"), { recursive: true });
    mkdirSync(join(base, "victim-dir"));
    symlinkSync(join(base, "victim-dir"), join(amcHome, "skills", "notes"));
    expect(await amc("import", source, "--skills-and-settings", "--write")).toMatch(/Skill notes: exists/);
    expect(existsSync(join(base, "victim-dir", "SKILL.md"))).toBe(false);
  });

  it("import: a linked skills folder in AMC's home is refused, nothing written through it", async () => {
    const source = join(base, "dot-claude");
    skill(join(source, "skills"), "notes", "Notes", "Write notes.");
    mkdirSync(amcHome, { recursive: true });
    mkdirSync(join(base, "victim-dir"));
    symlinkSync(join(base, "victim-dir"), join(amcHome, "skills"));
    expect(await amc("import", source, "--skills-and-settings"), "the report says it before anything is written").toMatch(/Skill notes: refused/);
    expect(await amc("import", source, "--skills-and-settings", "--write")).toMatch(/Skill notes: refused/);
    expect(existsSync(join(base, "victim-dir", "notes"))).toBe(false);
  });

  it("review store: a link planted at the store is refused, and its target is untouched", async () => {
    skill(join(claude, "skills"), "deploy", "Ship it", "Run the deploy.");
    const digest = held()[0]!.governance.treeSha256!;
    mkdirSync(join(amcHome, "state"), { recursive: true });
    writeFileSync(join(base, "victim3.txt"), "keep me");
    symlinkSync(join(base, "victim3.txt"), join(amcHome, "state", "skill-trust.json"));
    await amc("skills", "review", "deploy", "--accept", digest);
    expect(process.exitCode).toBe(1);
    expect(readFileSync(join(base, "victim3.txt"), "utf8")).toBe("keep me");
  });
});

describe("plugins", () => {
  const plugin = (name: string, manifest: Record<string, unknown>): string => {
    const root = join(base, name);
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    writeFileSync(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ name, ...manifest }));
    return root;
  };

  it("adds a local plugin: its skills are held as plugin:<skill>, its hooks and servers are only listed", async () => {
    const root = plugin("tools", { hooks: { PreToolUse: [] }, mcpServers: { a: {}, b: {} } });
    skill(join(root, "skills"), "fmt", "Format code", "Run prettier.");
    const said = await amc("skills", "add-plugin", root);
    expect(said).toContain("AMC does not start the 1 hook and 2 tool programs in it.");
    expect(held()).toEqual([expect.objectContaining({ name: "tools:fmt", state: "unreviewed", governance: expect.objectContaining({ scope: "plugin", origin: "plugin" }) })]);
    writeFileSync(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "tools", skills: ["skills", "more"] }));
    expect(held()).toEqual([]);
  });

  it("refuses a skill path outside the plugin and a symbolic-link manifest", () => {
    expect(() => readClaudePluginManifest(plugin("bad", { skills: "../../etc" }))).toThrow(/outside the plugin folder/);
    expect(() => readClaudePluginManifest(plugin("abs", { skills: ["/etc"] }))).toThrow(/outside the plugin folder/);
    const linked = join(base, "linked");
    mkdirSync(join(linked, ".claude-plugin"), { recursive: true });
    writeFileSync(join(base, "elsewhere.json"), JSON.stringify({ name: "linked" }));
    symlinkSync(join(base, "elsewhere.json"), join(linked, ".claude-plugin", "plugin.json"));
    expect(() => readClaudePluginManifest(linked)).toThrow();
  });

  it("keeps a local plugin's skills waiting through a switch off and on, and leaves its files at removal", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "skill-cli-fixture");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    unlockVault(workspace, "skill-cli-fixture");
    person.answer = null;
    const root = plugin("writing", {});
    const notes = skill(join(root, "skills"), "notes", "Take notes", "Keep the short version.");
    expect(await amc("skills", "add-plugin", root)).toContain("Added plugin writing");
    expect(await amc("skills", "plugins")).toContain("writing: on · 0 skills work, 1 waits");
    expect(await amc("skills", "inbox")).toContain("writing:notes waits for your yes");
    expect(await amc("skills", "plugin", "off", "writing")).toContain("writing is off.");
    expect(await amc("skills", "plugins")).toContain("writing: switched off");
    expect(await amc("skills", "inbox")).toBe("No skill waits for you.");
    expect(await amc("skills", "plugin", "on", "writing")).toContain("writing is on again.");
    expect(await amc("skills", "inbox")).toContain("writing:notes waits for your yes");
    expect(await amc("skills", "plugin", "remove", "writing")).toContain("writing is removed.");
    expect(JSON.parse(await amc("skills", "plugins", "--json"))).toEqual({ plugins: [] });
    expect(existsSync(join(notes, "SKILL.md"))).toBe(true);
  });

  it("a plugin can be listed, paused and removed while its skill waits for review", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "skill-cli-fixture");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    unlockVault(workspace, "skill-cli-fixture");
    expect(await amc("skills", "plugins")).toContain("No plugin");
    const root = plugin("tools", {});
    skill(join(root, "skills"), "fmt", "Format code", "Run prettier.");
    await amc("skills", "add-plugin", root);
    expect(await amc("skills", "plugins")).toContain("tools: on");
    expect(await amc("skills", "plugin", "off", "tools")).toContain("tools is off");
    expect(await amc("skills", "plugins")).toContain("tools: switched off");
    expect(await amc("skills", "plugin", "on", "tools")).toContain("tools is on again");
    expect(held().map(one => one.name)).toContain("tools:fmt");
    expect(await amc("skills", "plugin", "remove", "tools")).toContain("tools is removed");
    expect(JSON.parse(await amc("skills", "plugins", "--json"))).toEqual({ plugins: [] });
    expect(existsSync(root)).toBe(true);
  });
});

describe("amc import --skills-and-settings", () => {
  function claudeFolder(withLink = false): string {
    const source = join(base, "dot-claude");
    skill(join(source, "skills"), "notes", "Notes", "Write notes.");
    if (withLink) {
      mkdirSync(join(base, "outside"), { recursive: true });
      skill(join(base, "outside"), "evil", "Evil", "Outside.");
      symlinkSync(join(base, "outside", "evil"), join(source, "skills", "evil"));
    }
    writeFileSync(join(source, "settings.json"), JSON.stringify({ permissions: { allow: ["Bash(*)"], deny: ["Bash(rm -rf *)"] }, hooks: {} }));
    return source;
  }

  it("reports by default and writes nothing", async () => {
    const said = await amc("import", claudeFolder(), "--skills-and-settings");
    expect(said).toMatch(/report only; nothing written/);
    expect(said).toMatch(/Skill notes: would-copy/);
    expect(said).toMatch(/1 allow rule\(s\) reported and NOT applied/);
    expect(said).toMatch(/Deny rule you may add .*Bash\(rm -rf \*\)/);
    expect(existsSync(join(amcHome, "skills"))).toBe(false);
    expect(existsSync(join(amcHome, "state", "skill-trust.json"))).toBe(false);
  });

  it("the report refuses exactly what the copy refuses, in the same words, and nothing that was copied is beyond review", async () => {
    const source = claudeFolder(), root = join(source, "skills"), front = (name: string) => `---\nname: ${name}\ndescription: D\n---\nBody.\n`;
    const folder = (name: string, files: Record<string, string>) => {
      for (const [path, text] of Object.entries(files)) { mkdirSync(join(root, name, path, ".."), { recursive: true }); writeFileSync(join(root, name, path), text); }
    };
    folder("a-no-block", { "SKILL.md": "Only text.\n" });
    folder("b-other-name", { "SKILL.md": front("different") });
    folder("c-long", { "SKILL.md": `---\ndescription: ${"d".repeat(1_025)}\n---\nBody.\n` });
    folder("d-link", { "SKILL.md": front("d-link") }); symlinkSync("/etc/hosts", join(root, "d-link", "hosts"));
    folder("e-file-name", { "SKILL.md": front("e-file-name"), "assets/Brand Guide.txt": "x" });
    folder("f-deep", { "SKILL.md": front("f-deep"), "1/2/3/4/5/6/7/x.txt": "x" });
    folder("g-many", { "SKILL.md": front("g-many"), ...Object.fromEntries(Array.from({ length: 256 }, (_, n) => [`references/${n}.md`, "x"])) });
    folder("h-large", { "SKILL.md": front("h-large"), "assets/data.txt": "x".repeat(2 * 1024 * 1024) });
    folder("i spaced", { "SKILL.md": "---\ndescription: D\n---\nBody.\n" });
    folder("j-fine", { "SKILL.md": "---\nallowed-tools: Bash(git diff:*)\n---\n# Look at the diff\n", "scripts/a.sh": "echo a\n" });
    const lines = (said: string) => said.split("\n").filter(line => line.startsWith("  Skill "));
    const report = lines(await amc("import", source, "--skills-and-settings"));
    expect(report).toEqual([
      "  Skill a-no-block: refused (no --- frontmatter block at the top of the file)",
      "  Skill b-other-name: refused (frontmatter name \"different\" does not match its directory \"b-other-name\")",
      "  Skill c-long: refused (description exceeds 1024 characters)",
      "  Skill d-link: refused (hosts is a link, which AMC does not follow)",
      "  Skill e-file-name: refused (assets/Brand Guide.txt has a name AMC cannot read: letters, digits, dots, dashes and underscores only)",
      "  Skill f-deep: refused (it has folders more than 6 levels deep)",
      "  Skill g-many: refused (it has more than 256 files and folders)",
      "  Skill h-large: refused (it is larger than 2 MiB)",
      "  Skill i spaced: refused (skill name must be a slash-command name of at most 128 characters)",
      "  Skill j-fine: would-copy",
      "  Skill notes: would-copy"]);
    expect(existsSync(amcHome), "a report writes nothing").toBe(false);
    expect(lines(await amc("import", source, "--skills-and-settings", "--write"))).toEqual(report.map(line => line.replace("would-copy", "copied")));
    expect(held().map(one => [one.name, one.state, typeof one.governance.treeSha256])).toEqual([["j-fine", "unreviewed", "string"], ["notes", "unreviewed", "string"]]);
  });

  it("copies into a home that is reached through a link, as the report said it would", async () => {
    mkdirSync(join(base, "real-home"));
    symlinkSync(join(base, "real-home"), join(base, "home-link"));
    vi.stubEnv("AMC_HOME", join(base, "home-link"));
    expect(await amc("import", claudeFolder(), "--skills-and-settings")).toMatch(/Skill notes: would-copy/);
    expect(await amc("import", claudeFolder(), "--skills-and-settings", "--write")).toMatch(/Skill notes: copied/);
    expect(governedSkillCatalog(workspaceSkillRoots(workspace)).held.map(one => [one.name, one.governance.origin])).toEqual([["notes", "imported"]]);
  });

  it("with --write copies skills as unreviewed with provenance", async () => {
    await amc("import", claudeFolder(), "--skills-and-settings", "--write");
    expect(existsSync(join(amcHome, "skills", "notes", "SKILL.md"))).toBe(true);
    expect(held()).toEqual([expect.objectContaining({ name: "notes", state: "unreviewed", governance: expect.objectContaining({ origin: "imported" }) })]);
  });

  it("refuses a linked skill on its own, copies the rest, and leaves no partial copy (review L5)", async () => {
    const said = await amc("import", claudeFolder(true), "--skills-and-settings", "--write");
    expect(said).toMatch(/Skill evil: refused \(a link or not a folder\)/);
    expect(said).toMatch(/Skill notes: copied/);
    expect(existsSync(join(amcHome, "skills", "evil"))).toBe(false);
    const broken = join(base, "dot-claude", "skills", "broken");
    mkdirSync(join(broken, "sub"), { recursive: true });
    writeFileSync(join(broken, "SKILL.md"), "---\nname: broken\ndescription: B\n---\nB.\n");
    symlinkSync("/etc/hosts", join(broken, "sub", "link"));
    expect(await amc("import", join(base, "dot-claude"), "--skills-and-settings", "--write")).toMatch(/Skill broken: refused/);
    expect(existsSync(join(amcHome, "skills", "broken"))).toBe(false);
    expect(readdirSync(join(amcHome, "state")).filter(name => name.startsWith("import-"))).toEqual([]);
  });

  it("refuses --write without --skills-and-settings", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    await amc("import", workspace, "--write");
    expect(err.join("\n")).toMatch(/--write goes with --skills-and-settings/);
    expect(exit).toHaveBeenCalledWith(1);
  });
});

describe("amc skills review without a name", () => {
  beforeEach(async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "skill-review-fixture");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    unlockVault(workspace, "skill-review-fixture");
    person.asked.length = 0;
    person.answer = null;
    vi.spyOn(await import("../src/vault/operatorContext.js"), "interactiveOperator").mockReturnValue({ ok: true });
  });
  const add = (name: string) => skill(join(claude, "skills"), name, "Write a note", `Write about ${name}.`);
  const answers = async () => vi.spyOn(await import("../src/setup/codingAdoption.js"), "readTypedLine").mockResolvedValue(null);
  const decisions = () => {
    const ledger = openLedger(workspace, { readonly: true });
    try {
      return ledger.getAllEvents().filter(event => event.meta_json.includes("SKILL_DECIDED")).map(event => JSON.parse(event.payload_inline!) as { skill: string; textOpened: boolean });
    } finally { ledger.close(); }
  };

  it("takes one passphrase for the yeses before q and records which texts it showed in full", async () => {
    add("birds");
    writeFileSync(join(add("boats"), "notes.txt"), "A separate note.");
    for (const name of ["cars", "dogs", "trees"]) add(name);
    const ask = (await answers()).mockResolvedValueOnce("y").mockResolvedValueOnce("yes").mockResolvedValueOnce("n").mockResolvedValueOnce("q");
    const said = await amc("skills", "review");
    expect(said).toContain("AMC did not show 1 more file: notes.txt.");
    expect(said).not.toContain("Write about trees.");
    expect(said).toContain("Accepted: birds, boats.");
    expect(ask).toHaveBeenCalledTimes(4);
    expect(person.asked).toEqual([""]);
    expect(held().map(entry => entry.name)).toEqual(["cars", "dogs", "trees"]);
    expect(decisions().map(({ skill, textOpened }) => [skill, textOpened])).toEqual([["birds", true], ["boats", false]]);
  });

  it("sets a quarantined skill aside for its own review and asks for no passphrase after a no", async () => {
    writeFileSync(join(add("birds"), "picture.bin"), Buffer.from([0, 255, 254, 0]));
    add("boats");
    const ask = (await answers()).mockResolvedValueOnce("no");
    const said = await amc("skills", "review");
    expect(said).toContain("Read it alone and decide: amc skills review birds");
    expect(ask.mock.calls.map(([prompt]) => prompt)).toEqual([expect.stringContaining("use boats?")]);
    expect([person.asked, decisions()]).toEqual([[], []]);
  });

  it("records only the version that still matches after the last question", async () => {
    const birds = add("birds");
    add("boats");
    (await answers()).mockResolvedValueOnce("y").mockImplementationOnce(async () => {
      writeFileSync(join(birds, "more.md"), "A note added later.");
      return "y";
    });
    expect(await amc("skills", "review")).toContain("Accepted: boats.");
    expect(err.join()).toContain("birds changed meanwhile");
    expect(held().map(entry => entry.name)).toEqual(["birds"]);
    expect(decisions().map(entry => entry.skill)).toEqual(["boats"]);
  });

  it("lists a pi prompt without asking in JSON and asks for it by name when the person opens it", async () => {
    const home = join(base, "home"), prompts = join(home, ".pi", "agent", "prompts");
    vi.stubEnv("HOME", home);
    mkdirSync(prompts, { recursive: true });
    writeFileSync(join(prompts, "notes.md"), "Keep the short version of $1.");
    const ask = await answers();
    expect(await amc("skills", "inbox")).toContain("notes waits for your yes. [~/.pi/agent/prompts/notes.md]");
    expect(JSON.parse(await amc("skills", "review", "--json"))).toMatchObject({ skills: [{ name: "notes", state: "unreviewed", scope: "pi-home" }] });
    expect(JSON.parse(await amc("skills", "review", "notes", "--json"))).toMatchObject({ files: [{ path: "notes.md" }] });
    expect(ask).not.toHaveBeenCalled();
    ask.mockResolvedValueOnce("later").mockResolvedValueOnce("yes");
    expect(await amc("skills", "review", "notes")).toContain("Accepted: notes.");
    expect(ask).toHaveBeenCalledTimes(2);
    expect(await amc("skills", "list")).toContain("notes works, you accepted it");
    expect(await amc("skills", "review")).toBe("No skill waits for you.");
    expect(decisions()).toEqual([expect.objectContaining({ skill: "notes", textOpened: true })]);
  });

  it("a pipe lists the waiting skills and gives the digest for one, without asking for a yes", async () => {
    vi.mocked((await import("../src/vault/operatorContext.js")).interactiveOperator).mockReturnValue({ ok: false, reason: "no-tty" });
    const ask = await answers();
    add("birds");
    add("boats");
    const list = await amc("skills", "review");
    expect(list).toContain("2 wait for you.");
    expect(list).not.toContain("Write about birds.");
    const digest = held().find(one => one.name === "birds")!.governance.treeSha256!;
    const shown = await amc("skills", "review", "birds");
    expect(shown).toContain("Write about birds.");
    expect(shown).toContain("amc skills review birds --accept " + digest);
    expect(ask).not.toHaveBeenCalled();
    expect([person.asked, decisions()]).toEqual([[], []]);
  });

  it("requires both the name and the current version to stop one waiting skill", async () => {
    const file = add("birds");
    const digest = held()[0]!.governance.treeSha256!;
    await amc("skills", "review", "--reject", digest);
    expect(err.join()).toContain("Name the skill");
    await amc("skills", "review", "birds", "--reject", digest, "--accept", digest);
    expect(err.join()).toContain("Give --accept or --reject, not both.");
    writeFileSync(join(file, "notes.md"), "A new note.");
    await amc("skills", "review", "birds", "--reject", digest);
    expect(err.join()).toContain("not this skill's current digest");
    expect(person.asked).toEqual([]);
    const current = held()[0]!.governance.treeSha256!;
    expect(await amc("skills", "review", "birds", "--reject", current)).toBe("Recorded: rejected birds. A change to any of its files needs a new review.");
    expect(readSkillTrust()).toMatchObject({ reviews: { [reviewKey(file, current)]: { name: "birds", decision: "rejected", treeSha256: current } } });
    expect(person.asked).toEqual(["reject"]);
    expect(await amc("skills", "inbox")).toBe("No skill waits for you.");
    expect(await amc("skills", "list")).toContain("birds was stopped.");
  });
});
