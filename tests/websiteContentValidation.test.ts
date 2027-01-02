import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { menuOptions } from "../src/setup/frontDoor.js";

const read = (path: string): string => readFileSync(join(process.cwd(), path), "utf8");

describe("website content validation", () => {
  // Each names the command that writes the page again.
  test.each(["pages", "frame-pages", "links"])("the pages that scripts/site/%s.mjs writes are what it writes now", name => {
    execFileSync(process.execPath, [`scripts/site/${name}.mjs`, "--check"], { stdio: "pipe" });
  }, 60_000);

  test("the longer bar on the source page fills its column and does not leave it", () => {
    expect([...read("website/open.html").matchAll(/style="--n:(\d+)"/g)].map(bar => Number(bar[1])).sort((a, b) => b - a)[0]).toBe(100);
  });

  test("blog page contains real article cards and long-form article bodies", () => {
    const blog = read("website/blog.html");

    expect((blog.match(/class="blog-card"/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(blog).toContain("How to Evaluate AI Agents in 2026");
    expect(blog).toContain("EU AI Act Compliance Checklist for AI Agents");
    expect(blog).toContain("The 84-Point Documentation Inflation Gap");
    expect(blog).toContain("The Benchmark Problem");
    expect(blog).toContain("The Compliance Checklist");
    expect(blog).not.toMatch(/coming soon|placeholder blog|lorem ipsum/i);
  });

  test("changelog page publishes current static notes without a remote runtime", () => {
    const changelog = read("website/changelog.html");

    expect(changelog).toContain('<h2 id="release-1-1-1">1.1.1</h2>');
    expect(changelog).toContain("Make <code>amc doctor</code> report healthy install readiness");
    expect(changelog).toContain("supported Node.js 24 action versions");
    expect(changelog).toContain("Complete changelog");
    // The notes are static: the only scripts are the site's own nav scripts, none of them fetches the notes.
    for (const tag of changelog.matchAll(/<script\b[^>]*>/g)) expect(tag[0]).toMatch(/^<script (?:defer )?src="look\/(?:site|theme)\.js">$/);
    expect(changelog).not.toContain("raw.githubusercontent.com");
    expect(changelog).not.toContain("content of those pages not audited for staleness");
  });

  test("audit documents the validated website content surfaces", () => {
    const audit = read("docs/archive/AUDIT_50_AGENTS_BATCH5.md");

    expect(audit).toContain("Website blog/changelog validation — ✅ Resolved 2026-06-16");
    expect(audit).toContain("MDN noscript reference");
    expect(audit).not.toContain("Changelog page (`website/changelog.html`) and blog (`website/blog.html`) exist but may be empty/placeholder");
    expect(audit).not.toContain("content of those pages not audited for staleness");
  });

  test("homepage and docs index expose the whitepaper research artifact", () => {
    const homepage = read("website/index.html");
    const docsIndex = read("docs/INDEX.md");
    const audit = read("docs/archive/AUDIT_50_AGENTS_BATCH5.md");

    expect(homepage).toContain("Agent Maturity Compass whitepaper");
    expect(homepage).toContain("https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/whitepaper/AMC_WHITEPAPER_v1.md");
    expect(docsIndex).toContain("## Understand The Proof");
    expect(docsIndex).toContain("[Whitepaper](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/whitepaper/AMC_WHITEPAPER_v1.md)");
    expect(audit).toContain("Whitepaper homepage/docs discoverability — ✅ Resolved 2026-06-16.");
    expect(audit).not.toContain("⚠️ Not linked from website homepage");
  });

  test("current public surfaces do not turn maturity or signatures into legal compliance claims", () => {
    const currentPublicSurfaces = [
      "README.md",
      "docs/EXECUTIVE_OVERVIEW.md",
      "docs/BOARD_RISK_L3_MEMO.md",
      "docs/EU_AI_ACT_COMPLIANCE.md",
      "docs/adr/002-five-dimension-maturity-model.md",
      "website/lite.html",
      "website/compliance.html",
      "website/compare.html",
      "website/blog.html",
      "website/blog/index.html",
      "website/blog/eu-ai-act-agents.html",
      "website/blog/amc-philosophy.html",
      "website/blog/langchain-scoring-tutorial.html",
      "website/blog/the-84-point-gap.html",
      "website/docs/compliance.html",
      "website/docs/getting-started.html",
      "website/docs/methodology.html"
    ].map(read).join("\n");

    expect(currentPublicSurfaces).not.toMatch(/EU AI Act minimum|mandates L3|L3\+? (?:is|as) (?:a|the) legal threshold/i);
    expect(currentPublicSurfaces).not.toMatch(/deadline (?:is|:) August 2026|mandatory (?:deadline: )?August 2026|five months remain/i);
    expect(currentPublicSurfaces).not.toMatch(/signed evidence.{0,40}proves compliance/i);
    expect(currentPublicSurfaces).not.toContain("Every API call, tool use, and decision is hash-chained");
    expect(currentPublicSurfaces).toContain("INSUFFICIENT_EVIDENCE");
    expect(currentPublicSurfaces).toContain("does not certify legal compliance");
    expect(read("website/compliance.html")).toContain("Evidence Mapping, Not Certification");
  });
});

// LIVE-UX-15: the website must say what the macOS app opens. Since the app work it asks on first launch, sets up the
// person's own workspace (Keychain-kept vault passphrase, owner sign-in) and keeps the view-only demo one menu item away.
describe("website hero truth", () => {
  test("the macOS app section says the app sets up your own workspace and keeps the demo one menu item away", () => {
    const desktop = read("website/get.html").match(/<(article|section) id="desktop"[\s\S]*?<\/\1>/)?.[0] ?? "";
    expect(desktop).not.toBe("");
    expect(desktop).toContain("On first launch the macOS app opens a chat in your own workspace.");
    expect(desktop).toContain("Studio &gt; Try the Demo switches to the view-only demo, and Studio &gt; Open My Workspace switches back.");
    expect(desktop).toContain("ad-hoc signed, not notarized");
    expect(desktop).toContain("No download of the current version is published");
    // The app's words live in its source (scripts/desktop/StudioApp.m), which the packager compiles.
    const script = read("scripts/package-desktop-installers.mjs") + read("scripts/desktop/StudioApp.m") + read("scripts/desktop/StudioMainMenu.h");
    for (const label of ["Keep my work", "Make an account", "Try the Demo", "Open My Workspace", "/w/demo/console/"]) expect(script).toContain(label);
  });

  test("the hero's Get AMC route is the README's source build and every menu line the page names is a real front-door label", () => {
    const page = read("website/index.html");
    const hero = page.match(/<section class="o-hero"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? "";
    expect(hero).not.toMatch(/No terminal|Free forever|Download 1\.1\.1/);
    expect(hero).toContain('href="get.html"');
    const install = read("website/get.html");
    expect(read("README.md")).toContain("curl -fsSL https://agentmaturity.co/install-source.sh | sh");
    expect(install).toContain("curl -fsSL https://agentmaturity.co/install-source.sh | sh");
    // The three limits: a by-hand build if the address is not found, install.sh is 1.1.1, Windows is untested.
    // Changed on purpose: "only after the website is published" made no sense on the published page.
    expect(install).toContain("If the command says the address is not found, build by hand");
    expect(install).not.toContain("only after the website is published");
    expect(install).toContain("so you can type <code>amc</code> in any folder");
    expect(install).toContain("installs the published 1.1.1");
    expect(install).toContain("has not been tested on a real Windows machine");
    // A new folder can be set up for work, so its menu has that line too.
    const state = { signIn: [], providerKeys: [], studioRunning: false, hasRun: false, lastChoice: null, coding: "can-set-up" } as const;
    const labels = menuOptions(state).map(option => option.name);
    expect(labels).toEqual(["Chat here in the terminal (choose an AI)", "Chat with an AI in my browser", "Set up file edits and commands (asks you first)",
      "Try made-up answers (no account or key needed)", "Give an agent a job", "Score this folder (no score yet)"]);
    const extra = "Open AMC in my browser";
    expect(menuOptions({ ...state, all: true })).toContainEqual({ name: extra, value: "console" });
    expect(read("src/settings/register/look.ts")).toContain('title: "How much you see"');
    for (const file of ["index.html", "get.html", "install.html", "install/index.html", "docs/getting-started.html", "llms.txt", "demo.html"]) {
      const text = read("website/" + file);
      // Every line of the menu in its order. A guide may leave out the words in brackets.
      let menu = text.slice(text.indexOf("amc menu"));
      for (const label of labels) {
        const at = menu.indexOf(file.startsWith("docs/") ? label.replace(/ \(.*/, "") : label);
        expect(at, `${file}: ${label}`).toBeGreaterThan(-1);
        menu = menu.slice(at + 1);
      }
      // "Pro" is a free setting, so no page may leave it without its name.
      expect(/\bPro\b/.test(text), file).toBe(text.includes(extra));
      if (text.includes(extra)) expect(text.replace(/<[^>]+>/g, ""), file).toMatch(/while AMC is running, or when you set How much you see to Pro in the settings/i);
    }
    for (const os of ["mac", "win", "linux"]) expect(install).toContain(`id="${os}"`);
    for (const [file, line] of [["sh", "curl -fsSL https://agentmaturity.co/install-source.sh | sh"],
      ["ps1", "irm https://agentmaturity.co/install-source.ps1 | iex"]] as const) {
      expect(read(`website/install-source.${file}`)).toContain(line);
      expect(install).toContain(`>${line}</code>`);
    }
  });

  test("the terminal demo plays the words of today's program, and says them once", () => {
    const page = read("website/demo.html"), played = page.match(/<noscript><pre[^>]*>([^]*?)<\/pre><\/noscript>/)![1]!;
    expect(played.match(/^\$ .*$/gm)).toEqual(["$ amc menu", "$ amc login status", "$ amc menu   # choose: Score this folder (no score yet)"]);
    for (const [file, words] of [
      ["setup/starterWords.ts", ["No AI runs. AMC repeats your words, so that you can look around. /model connects an AI."]],
      ["agent/stubProvider.ts", ["These words are prepared. No AI read yours.", "Type /model to choose an AI", ", and its own answer stands here.", "You wrote: "]],
      ["setup/nativeChatSummary.ts", ["reply recorded", "no AI used, no cost"]],
      ["setup/starterStatus.ts", ["Check the record: "]],
      ["setup/agentSignIn.ts", ["Sign-in for the agents AMC can watch", "It never sees or stores a password, token or plan."]],
      ["cli.ts", ["AMC set up this folder (.amc/).", "Not enough evidence to score this agent yet.", "No level yet", "but none of them is evidence a question accepts yet."]]
    ] as const) for (const text of words) {
      expect(read("src/" + file), file).toContain(text);
      expect(played, file).toContain(text);
    }
    // The script plays these lines, so it holds none of its own.
    expect(page.split(played)[1]).not.toMatch(/Made-up answers|No level yet|What do you want to do/);
  });

  test("the home page calls the built-in model the stand-in model, so it is not confused with a practice project", () => {
    const page = read("website/index.html");
    expect(page).not.toMatch(/practice model/i);
    expect(page).toContain("stand-in model");
  });
});
