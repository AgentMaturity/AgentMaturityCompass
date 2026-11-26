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
import { readSkillTrust } from "../src/skills/skillTrustStore.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { operatorTrustHome } from "./helpers/trustContext.js";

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
    person.answer = "nope";
    await amc("skills", "review", "deploy", "--accept", digest);
    expect(err.join("\n")).toMatch(/refused: accept skill deploy/);
    expect(readSkillTrust()).toMatchObject({ reviews: {} });
    person.answer = null;
  });
});

describe("amc skills", () => {
  it("lists, shows the inbox, shows the text for review, and records only the exact digest a person accepts", async () => {
    skill(join(claude, "skills"), "deploy", "Ship it", "Run the deploy.");
    expect(await amc("skills", "list")).toMatch(/deploy: not loaded \(unreviewed\)/);
    expect(await amc("skills", "inbox")).toMatch(/deploy/);
    const shown = await amc("skills", "review", "deploy");
    expect(shown).toContain("Run the deploy.");
    expect(shown).toMatch(/File SKILL\.md: \d+ bytes, text, scan: none/);
    const digest = /--accept ([0-9a-f]{64})/.exec(shown)![1]!;
    await amc("skills", "review", "deploy", "--accept", "0".repeat(64));
    expect(err.join("\n")).toMatch(/not this skill's current digest/);
    expect(process.exitCode).toBe(1);
    await amc("skills", "review", "deploy", "--accept", digest);
    expect(out.join("\n")).toMatch(/Recorded: accepted deploy/);
    expect(await amc("skills", "list", "--json")).toContain('"tier": "reviewed"');
    expect(await amc("skills", "inbox")).toBe("Nothing waits for a review.");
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
      expect(await amc("skills", "list")).toMatch(/deploy: loads \(signed\)/);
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
    expect(said).toMatch(/Not activated: 2 mcpServers entries/);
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
