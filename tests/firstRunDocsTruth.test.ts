/**
 * First-run docs truth (LIVE-UX-09). The README's first-score block and the website's getting-started page left out the
 * console sign-in step, and the sign-in paragraphs must not send anyone to `amc vault unlock`, which unlocks only its own
 * process, to make `amc user init` work.
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const readme = read("README.md");
const commands = read("docs/COMMANDS_BY_JOB.md");
const gettingStarted = read("docs/GETTING_STARTED.md");
const website = read("website/docs/getting-started.html");

test("the first action leads from Chat to evidence and a plan before the terminal instructions", () => {
  const start = read("docs/START_HERE.md").split("## First recorded action")[1]!.split("<!-- first-run:begin -->")[0]!;
  const preview = start.split("### Use a terminal")[0]!;
  expect(readme).toContain("(docs/START_HERE.md#first-recorded-action)");
  const desktop = read("scripts/desktop/StudioApp.m") + read("scripts/desktop/StudioMainMenu.h");
  const assets = (file: string) => read("src/console/assets/" + file);
  const steps = preview.split("### Use your own AI")[0]!;
  expect(steps.match(/^\d+\. /gm)?.length).toBeLessThanOrEqual(7);
  expect(steps).not.toMatch(/\*\*(Build an agent|Choose a task)\*\*/);
  for (const [file, labels] of [
    ["home/view.js", ["Open Chat", "See an agent at work"]],
    ["chat/bar.js", ["Send"]],
    ["look/parts/ways.js", ["Which AI should answer?"]],
    ["look/parts/waysView.js", ["Look first, with made-up answers"]],
    ["chat/talk.js", ["Recorded", "Keep this as a skill", "More"]],
    ["evidence/list.js", ["What AMC recorded"]],
    ["chat/taskAddress.js", ["Yes, once"]],
    ["chat/answers.js", ["Let an agent do this"]]
  ] as const) for (const label of labels) {
    expect(assets(file)).toContain(label);
    expect(steps).toContain("**" + label + "**");
  }
  const guided = read("docs/DESKTOP_PACKAGES.md") + read("docs/A4_FORGE.md");
  for (const [source, doc, labels] of [
    [desktop, preview, ["Keep my work", "Make an account"]],
    [assets("login/view.js"), preview, ["Protect your workspace", "Open my workspace"]],
    [assets("home/view.js"), preview, ["Try a guided example"]],
    [assets("make/briefView.js"), preview, ["Write the plan"]],
    [assets("check-evidence.html"), guided, ["Check the file", "Signature and run match your code."]],
    [assets("a4TrialView.js"), guided, ["Use this example", "Save and choose a model", "Sample reply", "Review this run", "Run sample",
      "Run on this Mac", "Save evidence", "Download offline checker", "Signature checked"]]
  ] as const) for (const label of labels) {
    expect(source).toContain(label);
    expect(doc).toContain("**" + label + "**");
  }
  for (const text of ["authenticator", "recovery codes", "fictional", "local owner", "on this computer", "ChatGPT", "Claude", "SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md"])
    expect(preview).toContain(text);
  expect(preview).not.toContain("pnpm ");
  expect(desktop.slice(desktop.indexOf('@"Make an account?"')).split("#endif")[0]).toContain("authenticator");
});

test("keeps Windows setup and gateway-only provider guidance visible", () => {
  expect(read("docs/INSTALL.md").split("## System Requirements")[0]).toMatch(/Windows.*native shell.*unavailable[^]*WSL/);
  const providers = read("docs/NATIVE_PROVIDERS.md");
  for (const provider of ["Bedrock", "Vertex"]) expect(providers).toMatch(new RegExp(provider + ".*gateway template only", "i"));
});

function nearby(text: string, needle: string, radius = 200): string[] {
  const windows: string[] = [];
  for (let index = text.indexOf(needle); index !== -1; index = text.indexOf(needle, index + 1)) {
    windows.push(text.slice(Math.max(0, index - radius), index + needle.length + radius));
  }
  return windows;
}

describe("the first console login is in the first-run path", () => {
  test("the first-score block explains the login fallback after amc up without running it by default", () => {
    const section = commands.slice(commands.indexOf("## Your first score"));
    const block = section.slice(section.indexOf("```bash"), section.indexOf("```", section.indexOf("```bash") + 7));
    expect(block).toContain("amc account");
    expect(block).not.toMatch(/^amc user init/m);
    expect(block).toContain("amc user init --username <you>   # new workspace only: the first console login (asks for a password)");
    expect(block.indexOf("amc user init")).toBeGreaterThan(block.indexOf("amc up"));
  });

  test("the website's open-the-console step names amc user init and amc user add", () => {
    const start = website.indexOf('<h2 id="console">');
    const step = website.slice(start, website.indexOf("<h2", start + 4));
    expect(step).toContain("amc account");
    expect(step).not.toMatch(/^amc user init/m);
    expect(step).toContain("amc user init --username &lt;you&gt;   # new workspace only: the first console login (asks for a password)");
    expect(step.indexOf("amc user init")).toBeGreaterThan(step.indexOf("amc up"));
    expect(step).toContain("Then sign in to AMC at the address <code>amc up</code> printed.");
    expect(step).toContain("If the workspace already has logins, an owner adds yours with <code>amc user add</code>.");
    expect(step).not.toContain("amc vault unlock");
  });
});

describe("the sign-in paragraphs stay true", () => {
  test.each([["docs/COMMANDS_BY_JOB.md", commands], ["docs/GETTING_STARTED.md", gettingStarted]])("%s: remembered passphrase first, AMC_VAULT_PASSPHRASE as the fallback, never amc vault unlock", (_file, text) => {
    // The signing question src/vault/operatorContext.ts asks (default No), then a typed passphrase, then the shell fallback.
    expect(read("src/vault/operatorContext.ts")).toContain("signs with the keys of this folder. Open them with the passphrase saved in ${place}?`");
    expect(text).toContain("`amc user init signs with the keys of this folder. Open them with the passphrase saved in <location>?`");
    expect(text).toContain("Without a terminal, set `AMC_VAULT_PASSPHRASE` in that shell and run it again.");
    for (const window of nearby(text, "user init")) expect(window).not.toContain("amc vault unlock");
    expect(text).toContain("amc user add");
  });

  // LIVE-VAULT-06 made `amc user init` refuse an existing users.yaml without --force; the docs said it replaced the file.
  test("the existing-logins sentence says amc user init refuses, as the command does, and names amc user add and --force", () => {
    expect(read("src/cli-user-commands.ts")).toContain("users.yaml already exists; pass --force to replace every account, or use amc user add");
    expect(commands).toContain("`amc user init` refuses when a named account already exists: if the workspace already has logins (for example after `amc init --coding`), add yours with `amc user add --username <you> --role OWNER` instead (`amc user init --force` replaces every login).");
    expect(gettingStarted).toContain("`amc user init` refuses when a named account already exists, so on a workspace that already has\nlogins (for example after `amc init --coding`) use `amc user add` instead (`--force` replaces every login).");
    for (const text of [readme, commands, gettingStarted]) expect(text).not.toMatch(/`amc user init` replaces/);
  });

  test("the list of commands says users.yaml is not covered by the workspace .gitignore", () => {
    const ignore = read("src/workspaceGitignore.ts");
    expect(ignore).not.toMatch(/"users\.yaml"/);
    expect(commands).toContain("A new workspace also gets `.amc/.gitignore`, which keeps those secrets and per-machine runtime state out of git. `.amc/users.yaml` (console password hashes) is not ignored by that file; keep it out of git unless the repository is private.");
  });
});

// LIVE-UX-16: two round-2 features had no user-facing line; document only what the tree has.
describe("round-2 features are documented as the code behaves", () => {
  test("GETTING_STARTED names AMC_DASHBOARD_PORT and the busy-port fallback the supervisor has", () => {
    expect(read("src/config/envSchema.ts")).toContain("AMC_DASHBOARD_PORT: portish.default(4173)");
    // LIVE-RUNTIME-10: the dashboard is started with no configured source, so a busy port falls back to a free one.
    const supervisor = read("src/studio/studioSupervisor.ts");
    expect(supervisor).toContain('listenOnPolicyPort({ label: "Dashboard", port: params.dashboardPort ?? 4173, source: null');
    expect(read("src/studio/studioLifecycle.ts")).toContain("if (input.source !== null) throw portInUseError(input.port, input.source);");
    expect(gettingStarted).toContain("The dashboard port is `AMC_DASHBOARD_PORT`, default 4173. If it is busy, AMC can use a free port. Type `amc status` for the address.");
  });

  test("STUDIO.md says which commands use the remembered passphrase, that the environment overrides it, and that agents never get it", () => {
    // The CLI preAction unlocks from the remembered store, then asks y/N on governance paths (LIVE-VAULT-01). The folder is --workspace where a hook command names one.
    expect(read("src/cli.ts")).toMatch(/if \(!\/\^\(up\|mcp serve\|connect hooks forward\)\( \|\$\)\/\.test\(path\)\) \{ unlockWithRememberedPassphrase\(commandRoot\); await confirmRememberedUnlock\(commandRoot, path\); \}/);
    const store = read("src/vault/passphraseStore.ts");
    expect(store).toContain('if ((env.AMC_VAULT_PASSPHRASE ?? "").length > 0');
    // Only an interactive operator gets the remembered passphrase: terminal, not agent mode, no agent marker.
    expect(store).toContain("return interactiveOperator({ workspace, env }).ok ? getRememberedVaultPassphrase(workspace, env) : null;");
    expect(read("docs/STUDIO.md")).toContain("After `amc up` remembers the vault passphrase, owner-mode commands in that workspace (`amc`, `amc verify`, `amc user init`, `amc user add`) use it only when an interactive operator runs them: stdin is a terminal, the workspace is not in agent mode and no agent marker is set; governance commands ask y/N first. `AMC_VAULT_PASSPHRASE` in the environment overrides it; agents started by AMC never receive it. See [VAULT.md](VAULT.md) for the full rule and its limits.");
  });
});

// Lane docs (2026-11-17): the first pages a newcomer reads match the build as it is now.
describe("the first pages tell the current first-run story", () => {
  const firstFive = read("docs/FIRST_FIVE_MINUTES.md");
  const startHere = read("docs/START_HERE.md");
  const front = [["README.md", readme], ["docs/GETTING_STARTED.md", gettingStarted], ["docs/FIRST_FIVE_MINUTES.md", firstFive], ["docs/START_HERE.md", startHere]] as const;

  test.each(front)("%s names the one-command source install and no release that does not exist", (_file, text) => {
    expect(text).toContain("curl -fsSL https://agentmaturity.co/install-source.sh | sh");
    expect(text).not.toMatch(/next release is 2\.0\.0/);
    expect(text).not.toContain("Node.js 22 or 24 for production");
  });

  test("README and GETTING_STARTED distinguish the public source, the guided preview and the release", () => {
    const version = JSON.parse(read("package.json")).version;
    expect(readme).toContain(`reports version ${version} and is not published yet`);
    expect(gettingStarted).toContain(`**${version} source**`);
    for (const text of [readme, gettingStarted]) {
      expect(text).not.toContain("serves the script only after the website is published");
      expect(text).toContain("public GitHub branch");
      expect(text).toContain("install.sh");
      expect(text).toContain("Use this example");
      expect(text).toContain("has not been tested on a real Windows machine yet");
      expect(text).toContain("1.1.1");
    }
  });

  test("the preview instructions reach the same walkthrough from the website and solo guide", () => {
    const home = read("website/index.html");
    const solo = read("docs/SOLO_DEV_QUICKSTART.md");
    expect(home).toContain('href="./docs/#START_HERE::first-recorded-action"');
    expect(website).toContain('href="./#START_HERE::first-recorded-action"');
    expect(solo).toContain("(START_HERE.md#first-recorded-action)");
    expect(solo).not.toMatch(/agentmaturity\.co\/install\.sh|amc fix/);
    for (const doc of [startHere, readme, gettingStarted, website]) {
      expect(doc).toContain("local owner");
      expect(doc).not.toMatch(/your build lacks the guided trial|the guided trial is missing from that build/);
    }
    expect(startHere).toContain("public GitHub branch");
    expect(startHere).not.toMatch(/only after the website/);
    expect(read("src/setup/frontDoor.ts")).toContain("/console/a4?new=1");
    expect(read("src/console/assets/a4TrialView.js")).toContain("Use this example");
  });

  test("the start menu shown is the real one and offers a job", () => {
    expect(read("src/setup/frontDoor.ts")).toContain("Give an agent a job");
    for (const text of [readme, gettingStarted, firstFive]) expect(text).toContain("Give an agent a job");
  });

  test("the glossary explains the twelve words a newcomer meets", () => {
    const glossary = firstFive.slice(firstFive.indexOf("## Words you will meet"));
    for (const word of ["Receipt", "Ledger", "Vault", "Passphrase", "Gate", "Approver", "Pack", "Station", "Level (L0 to L5)", "Evidence tier", "Bundle", "Passport"]) {
      expect(glossary).toContain(`| ${word} |`);
    }
    expect(glossary).toContain("self-issued");
    expect(readme).toContain("docs/FIRST_FIVE_MINUTES.md#words-you-will-meet");
  });

  test("first-run unlock steps never name the remembered passphrase file", () => {
    for (const text of [firstFive, gettingStarted]) {
      for (const window of nearby(text, "user init")) expect(window).not.toContain("local-vault-passphrase");
    }
    expect(firstFive).not.toContain("local-vault-passphrase");
  });

  test("Vault and Passport rows make no proof claim", () => {
    for (const text of [commands, gettingStarted]) {
      expect(text).not.toContain("Cryptographically prove what happened");
      expect(text).not.toContain("portable, signed trust identity");
      expect(text).toContain("self-issued, signed summary");
    }
  });
});

test("the terminal and website explain how to enter chat and how to keep it", () => {
  for (const source of [readme, gettingStarted, read("docs/CONSOLE.md"), website]) {
    expect(source).toContain("~/AMC");
    expect(source).toContain("amc account");
    expect(source).toContain("amc down");
    expect(source).not.toMatch(/(?:terminal prints|enter the) (?:a )?private setup code/i);
  }
  expect(read("website/install-source.sh")).toContain("Start AMC now and chat in this terminal? (Y/n)");
  expect(read("docs/SECURITY.md")).toContain("Cookies are shared across ports");
});
