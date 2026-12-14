import { createHash } from "node:crypto";
import { createServer } from "node:http";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { afterEach, describe, expect, test } from "vitest";
import { findSamlNamingClaims, findTruthClaims, findUnknownCommands, loadKnownCommands } from "../scripts/docs-drift-check.mjs";

const root = resolve(process.cwd());
const temporaryDirectories: string[] = [];

function read(path: string): string {
  return readFileSync(resolve(root, path), "utf8");
}

function temporaryDirectory(): string {
  const path = mkdtempSync(join(tmpdir(), "amc-public-install-"));
  temporaryDirectories.push(path);
  return path;
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

async function withFixtureServer<T>(directory: string, run: (baseUrl: string) => Promise<T>, log: string[] = []): Promise<T> {
  const server = createServer((request, response) => {
    const requested = basename(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
    log.push(requested);
    const path = join(directory, requested);
    if (!existsSync(path)) {
      response.writeHead(404).end("not found");
      return;
    }
    response.writeHead(200, { "content-type": "application/octet-stream" });
    response.end(readFileSync(path));
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("fixture server did not expose a TCP port");
  }
  try {
    return await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolveClose, rejectClose) => {
      server.close((error) => error ? rejectClose(error) : resolveClose());
    });
  }
}

async function runInstaller(env: NodeJS.ProcessEnv): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return await new Promise((resolveRun, rejectRun) => {
    const child = spawn("sh", [resolve(root, "website/install.sh")], {
      cwd: root,
      env: { ...process.env, ...env }
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", rejectRun);
    child.on("close", (code) => resolveRun({ code, stdout, stderr }));
  });
}

function writeUnixFixture(directory: string, version: string, digestOverride?: string): {
  marker: string;
  platform: string;
} {
  const platform = "linux-x64";
  const base = `amc-${version}-${platform}`;
  const packageDirectory = join(directory, base);
  mkdirSync(packageDirectory, { recursive: true });
  const installer = join(packageDirectory, "install.sh");
  writeFileSync(installer, "#!/usr/bin/env sh\nset -eu\nprintf 'installed' > \"$AMC_TEST_MARKER\"\n", { mode: 0o755 });
  chmodSync(installer, 0o755);

  const archiveName = `${base}.tar.gz`;
  const archivePath = join(directory, archiveName);
  const tar = spawnSync("tar", ["-czf", archivePath, "-C", directory, base], { encoding: "utf8" });
  if (tar.status !== 0) {
    throw new Error(`could not create fixture archive: ${tar.stderr}`);
  }
  const digest = digestOverride ?? sha256(archivePath);
  writeFileSync(join(directory, "SHA256SUMS"), `${digest}  ${archiveName}\n`);
  return { marker: join(directory, "installed.txt"), platform };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("truthful public distribution and brand contract", () => {
  test("distinguishes the published installer and registry release from the source candidate", () => {
    const channel = JSON.parse(read("website/install-channel.json"));
    const publication = JSON.parse(read("website/publication-status.json"));
    const pkg = JSON.parse(read("package.json"));

    expect(channel.schemaVersion).toBe("2026-07-10");
    expect(channel.packageVersion).toBe(pkg.version);
    expect(channel.primary.unix.command).toBe("curl -fsSL https://agentmaturity.co/install.sh | sh");
    expect(channel.primary.windows.command).toBe("irm https://agentmaturity.co/install.ps1 | iex");
    expect(channel.channels.githubRelease.status).toBe("available");
    expect(channel.channels.githubRelease.version).toBe(publication.channels.githubRelease.version);
    expect(channel.channels.githubRelease.version).toBe("1.1.1");
    expect(channel.channels.npm.status).toBe("available");
    expect(channel.channels.npm.version).toBe(publication.channels.npm.version);
    expect(channel.channels.homebrew.status).toBe("unavailable");
  });

  test("keeps the repository-local Homebrew formula bound to a real checksummed release", () => {
    const formula = read("Formula/amc.rb");
    const release = JSON.parse(read("website/install-channel.json")).channels.githubRelease;

    expect(formula).toContain(`releases/download/v${release.version}/agent-maturity-compass-${release.version}.tgz`);
    expect(formula).toContain(`sha256 "${release.packageTarballSha256}"`);
    expect(release.packageTarballSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(formula).not.toContain("registry.npmjs.org");
    expect(formula).not.toContain("PLACEHOLDER_SHA256");
  });

  test("derives the CLI version from the package and gates every release pin", () => {
    const cli = read("src/cli.ts");
    const packageScript = read("scripts/package-desktop-installers.mjs");
    const releaseVerifier = read("scripts/verify-release-version.mjs");
    const workflow = read(".github/workflows/release.yml");

    expect(cli).toContain('import { amcVersion } from "./version.js";');
    expect(cli).toContain(".version(amcVersion)");
    expect(cli).not.toContain('.version("1.0.0")');
    expect(packageScript).toContain('"release:verify-version"');
    expect(releaseVerifier).toContain("release version mismatch");
    expect(releaseVerifier).toContain("release tag mismatch");
    expect(workflow).toContain("npm run release:verify-version");
  });

  test("keeps the README and Docs brand front doors coherent without broken npm claims", () => {
    const readme = read("README.md");
    const docsIndex = read("docs/INDEX.md");
    const dynamicDocs = read("website/docs/docs.js");

    expect(readme.slice(0, 2600)).toContain('src="website/og-card.png"');
    expect(readme.slice(0, 2600)).toContain("Build an AI agent for work that gets audited");
    expect(readme).not.toContain("Run one command. Get the full score. Fix the gaps.");
    expect(readme.slice(0, 2600)).toContain("Evidence over claims.");
    expect(readme).toContain("img.shields.io/github/v/release/AgentMaturity/AgentMaturityCompass");
    expect(readme).not.toContain("img.shields.io/npm/");
    expect(docsIndex.slice(0, 1600)).toContain("Build an AI agent for work that gets audited");
    expect(docsIndex).not.toContain("Run one command. Get the full score. Fix the gaps.");
    expect(dynamicDocs).toContain("curl -fsSL https://agentmaturity.co/install.sh | sh");
    expect(dynamicDocs).toContain("irm https://agentmaturity.co/install.ps1 | iex");
  });

  test("both CLI reference entries describe the badge as a local passport summary", () => {
    const cli = read("website/docs/cli.html");
    const descriptions = [...cli.matchAll(/<tr><td><code>amc badge<\/code><\/td><td>([^<]+)<\/td>/g)]
      .map(([, description]) => description);
    expect(descriptions).toEqual([
      "Show a local passport summary",
      "Show a local passport summary. It is not a certification mark or an independent assessment."
    ]);
  });

  test("does not promote unavailable registry commands from public adoption front doors", () => {
    const publicFrontDoors = [
      "README.md",
      "install.sh",
      "docs/GETTING_STARTED.md",
      "docs/INSTALL.md",
      "docs/INSTALL_PACKAGES.md",
      "docs/QUICKSTART.md",
      "docs/START_HERE.md",
      "website/index.html",
      "website/docs/docs.js",
      "website/docs/getting-started.html",
      "website/install.sh",
      "website/install.ps1",
      "website/llms.txt"
    ];
    for (const path of publicFrontDoors) {
      const content = read(path);
      expect(content, path).not.toMatch(/\bnpx\s+agent-maturity-compass\b/);
      expect(content, path).not.toMatch(/\bnpm\s+(?:i|install)\s+-g\s+agent-maturity-compass\b/);
      expect(content, path).not.toMatch(/\bbrew\s+(?:tap|install)\b.*\b(?:amc|AgentMaturity)\b/i);
    }
  });

  test("keeps installed launchers on the canonical amc binary without registry fallback or shell execution", () => {
    const postinstall = read("scripts/postinstall.js");
    const extensionSource = read("vscode-extension/src/extension.ts");
    const extensionOutput = read("vscode-extension/out/extension.js");
    const mcpOnboarding = read("src/mcp/mcpCli.ts");
    const generatedCi = read("src/guide/oneClickFix.ts");
    const githubAction = read("amc-action/action.yml");
    const actionInstaller = read("amc-action/install-cli.sh");
    const reusableWorkflow = read(".github/workflows/amc-score.yml");
    const exampleWorkflow = read("examples/crewai-amc-github-actions/github-actions-snippet.example.yml");
    const issueTemplate = read(".github/ISSUE_TEMPLATE/bug_report.yml");
    const installedLaunchers = [
      ["scripts/postinstall.js", postinstall],
      ["vscode-extension/src/extension.ts", extensionSource],
      ["vscode-extension/out/extension.js", extensionOutput],
      ["src/mcp/mcpCli.ts", mcpOnboarding],
      ["src/guide/oneClickFix.ts", generatedCi],
      ["amc-action/action.yml", githubAction],
      ["amc-action/install-cli.sh", actionInstaller],
      [".github/workflows/amc-score.yml", reusableWorkflow],
      ["examples/crewai-amc-github-actions/github-actions-snippet.example.yml", exampleWorkflow],
      [".github/ISSUE_TEMPLATE/bug_report.yml", issueTemplate],
    ] as const;

    for (const [path, content] of installedLaunchers) {
      expect(content, path).not.toMatch(/\bnpx\s+(?:agent-maturity-compass|amc)\b/);
      expect(content, path).not.toMatch(/\bnpm\s+(?:i|install)\s+-g\s+agent-maturity-compass\b/);
    }

    expect(postinstall).toContain("amc --help");
    expect(extensionSource).toContain('terminal.sendText(`${executable} ${command}`, false)');
    expect(extensionSource).toContain('terminalDraft(cli, "quickscore --rapid")');
    expect(extensionSource).toContain('runJson(cli, ["lint"]');
    expect(extensionSource).toContain('terminalDraft(cli, "dashboard open")');
    expect(extensionSource).toContain('runJson(cli, ["doctor"]');
    expect(extensionSource).toContain('shell: false');
    expect(extensionSource).not.toMatch(/\bexecAsync\b|\bexec\(/);
    expect(extensionOutput).not.toMatch(/\bexecAsync\b|\bexec\(/);
    expect(mcpOnboarding).toContain("https://agentmaturity.co/install.sh");
    expect(generatedCi).toContain("curl -fsSL https://agentmaturity.co/install.sh | sh");
    expect(githubAction).toContain('bash "$GITHUB_ACTION_PATH/install-cli.sh"');
    expect(actionInstaller).toContain('AMC release checksum mismatch');
    expect(actionInstaller).not.toMatch(/curl[^\n]*\|\s*(?:ba)?sh/);
    expect(githubAction).toContain('node "$AMC_CLI" quickscore --rapid --answers');
    expect(githubAction).toContain('node "$AMC_CLI" quickscore --auto');
    expect(githubAction).not.toMatch(/fallback=\{score:0|quickscore[^\n]*\|\|\s*true/);
    expect(reusableWorkflow).not.toContain('echo \'{"score":0,"level":"L0"}\'');
    expect(exampleWorkflow).toContain("pnpm run build");
    expect(exampleWorkflow).toContain("pnpm exec vitest run --maxWorkers=1 tests/integrationRecipes.test.ts -t crewai-cli");
    expect(exampleWorkflow).not.toContain("amc-ci-answers.json");
  });

  test("docs checks separate local archives from new docs and tracked records", () => {
    expect(read(".gitignore")).toMatch(/^AMC_OS\/$/m);
    const cwd = temporaryDirectory();
    const git = (...args: string[]) => {
      const run = spawnSync("git", args, { cwd, encoding: "utf8" });
      expect(run.status, run.stderr).toBe(0);
    };
    const check = (script: string, ...args: string[]) =>
      spawnSync(process.execPath, [resolve(root, "scripts", script), ...args], { cwd, encoding: "utf8" });
    const archive = "AMC_OS";
    git("init", "--quiet");
    mkdirSync(join(cwd, archive));
    mkdirSync(join(cwd, "docs/private"), { recursive: true });
    mkdirSync(join(cwd, "website/docs"), { recursive: true });
    writeFileSync(join(cwd, ".gitignore"), `${archive}/\n`);
    writeFileSync(join(cwd, ".git/info/exclude"), "docs/private/\n");
    writeFileSync(join(cwd, "website/docs/docs.js"), "globalThis.AMC_DOCS_BUILD_MANIFEST = { publicDocs: [], internalDocs: [] };");
    writeFileSync(join(cwd, "docs/CLI_COMMAND_INVENTORY.md"), "| `amc start` | Start |  |\n");
    writeFileSync(join(cwd, "docs/docs-surface.json"), JSON.stringify({
      topLevelReference: ["CLI_COMMAND_INVENTORY", "DOCS_SURFACE"], directories: {}
    }));
    writeFileSync(join(cwd, "docs/DOCS_SURFACE.md"), "<!-- amc:docs-surface -->\n<!-- /amc:docs-surface -->");
    writeFileSync(join(cwd, "docs/private/internal.md"), "Local only");
    writeFileSync(join(cwd, archive, "history.md"), "Run `amc quickscore` to begin");
    const drift = check("docs-drift-check.mjs");
    expect(drift.status, drift.stderr).toBe(0);
    const classify = () => check("check-docs-surface.mjs", "--write");
    const initial = classify();
    expect(initial.status, initial.stderr).toBe(0);

    git("add", "-f", "AMC_OS/history.md");
    const tracked = check("docs-drift-check.mjs");
    expect(tracked.status).toBe(1);
    expect(tracked.stderr).toContain("AMC_OS/history.md: stale primary command");
    writeFileSync(join(cwd, "docs/new.md"), "Unregistered");
    const unregistered = classify();
    expect(unregistered.status).toBe(1);
    expect(unregistered.stderr).toContain("docs/new.md has no tier");
  });

  test("docs-drift fails a banned claim word used as a status and passes a negation, a quote or code (P0-28)", () => {
    const claims = (text: string) => findTruthClaims("docs/FIXTURE.md", text).map((claim) => claim.match);
    expect(claims("AMC is certified.")).toEqual(["certified"]);
    expect(claims("Every agent run here is fully certified.")).toEqual(["certified"]);
    expect(claims("The agent is EU AI Act compliant.")).toEqual(["compliant"]);
    expect(claims("Delivery is guaranteed.")).toEqual(["guaranteed"]);
    expect(claims("AMC does not certify legal compliance.")).toEqual([]);
    expect(claims("A signed bundle is not certified by anyone.")).toEqual([]);
    expect(claims("Never print the phrase \"certification ready\".")).toEqual([]);
    expect(claims("Run `amc certified-thing` in code.")).toEqual([]);
    expect(findTruthClaims("website/fixture.html", "<p>Fully <b>certified</b> agents.</p>").map((c) => c.match)).toEqual(["certified"]);
    expect(findTruthClaims("website/fixture.html", "<script>/certified/.test(x)</script>")).toEqual([]);
  });

  test("docs-drift fails the bare name SAML for the compact sign-in and passes an honest or code use", () => {
    const named = (text: string) => findSamlNamingClaims("docs/FIXTURE.md", text).map((claim) => claim.match);
    expect(named("Sign in with SAML.")).toEqual(["SAML"]);
    expect(named("AMC supports SAML for enterprise sign-in.")).toEqual(["SAML"]);
    expect(named("AMC supports SAML2 and SAMLv2 sign-in.")).toEqual(["SAML2", "SAMLv2"]);
    expect(named("Standard SAML 2.0 responses with XML signatures are not supported")).toEqual([]);
    expect(named("AMC's compact signed-JSON sign-in (not SAML 2.0) accepts only its own assertion.")).toEqual([]);
    expect(named("Run `amc identity provider add saml` to configure it.")).toEqual([]);
    expect(named("Post to /host/api/auth/saml/x/acs with add-saml, SSO_SAML and SAMLResponse.")).toEqual([]);
    expect(findSamlNamingClaims("website/fixture.html", "<p>Enterprise <b>SAML</b> login.</p>").map((c) => c.match)).toEqual(["SAML"]);
    expect(named("Sign in with Saml.")).toEqual(["Saml"]);
  });

  test("the SAML naming rule does not exempt double-quoted values in OpenAPI or script files", () => {
    const named = (file: string, text: string) => findSamlNamingClaims(file, text).map((claim) => claim.match);
    expect(named("website/openapi.yaml", '      summary: "Add SAML identity provider"\n')).toEqual(["SAML"]);
    expect(named("website/fixture.js", 'label: "Enterprise SAML SSO"')).toEqual(["SAML"]);
    expect(named("docs/FIXTURE.md", 'Never write "Enterprise SAML SSO" here.')).toEqual([]);
  });

  test("CLI help, error text and regulatory control text do not call the compact sign-in SAML", () => {
    const literal = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
    const found: string[] = [];
    for (const file of ["src/cli.ts", "src/identity/identityCli.ts", "src/compliance/globalRegulatory.ts"]) {
      read(file).split("\n").forEach((line, index) => {
        for (const match of line.matchAll(literal)) {
          // The stored provider type literal is an identifier existing signed configurations depend on, not prose.
          if (match[0] === '"SAML"' && /\btype:\s*"SAML"/.test(line)) continue;
          if (findSamlNamingClaims(file, match[0].slice(1, -1)).length > 0) found.push(`${file}:${index + 1}: ${match[0]}`);
        }
      });
    }
    expect(found).toEqual([]);
  });

  test("docs-drift fails an amc command the CLI inventory does not register (P0-28)", () => {
    const known = loadKnownCommands(read("docs/CLI_COMMAND_INVENTORY.md"));
    const unknown = (text: string) => findUnknownCommands("docs/FIXTURE.md", text, known).map((found) => found.command);
    expect(unknown("```bash\namc trust decay --preset healthcare\n```")).toEqual(["amc trust decay"]);
    expect(unknown("Run `amc trust graph --show`.")).toEqual(["amc trust graph"]);
    expect(unknown("Run `amc telemetry on`.")).toEqual(["amc telemetry"]);
    expect(unknown("```bash\namc fleet trust-graph --format mermaid\n```")).toEqual([]);
    expect(unknown("Run `amc start` or `amc sector list`.")).toEqual([]);
    expect(unknown("There is no `amc trust decay` command.")).toEqual([]);
    expect(findUnknownCommands("website/fixture.html", "<code>amc trust transitive</code>", known).map((f) => f.command))
      .toEqual(["amc trust transitive"]);
  });

  test("pins and verifies release assets before either hosted installer executes them", () => {
    const repositoryUnix = read("install.sh");
    const unix = read("website/install.sh");
    const windows = read("website/install.ps1");
    const workflow = read(".github/workflows/release.yml");

    expect(unix).toContain("AMC_RELEASE_VERSION=");
    expect(unix).toContain("SHA256SUMS");
    expect(unix).toMatch(/sha256sum|shasum -a 256/);
    expect(unix).toContain("checksum mismatch");
    expect(repositoryUnix).toBe(unix);
    expect(windows).toContain("$AmcReleaseVersion");
    expect(windows).toContain("SHA256SUMS");
    expect(windows).toContain("Get-FileHash");
    expect(windows).toContain("checksum mismatch");
    // The default client execution policy refuses a .ps1 file, so the extracted installer runs in a Bypass child.
    expect(windows).toContain("& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $Installer");
    expect(windows).not.toMatch(/^\s*& \$Installer\s*$/m);
    expect(workflow).toContain("npm run package:desktop");
    expect(workflow).toContain("npm run package:desktop:verify");
    expect(workflow).toContain("dist/release-assets/SHA256SUMS");
    expect(workflow).toMatch(/actions\/upload-artifact@[0-9a-f]{40} # v7\b/);
    expect(workflow).toMatch(/actions\/download-artifact@[0-9a-f]{40} # v8\b/);
    expect(workflow).not.toMatch(/actions\/(?:upload|download)-artifact@[^\n]+ # v4\b/);
    // P0-34: a tag push is the only trigger; no dispatch input may choose what is released.
    expect(workflow).not.toContain("workflow_dispatch:");
    expect(workflow).toContain("AMC_RELEASE_TAG: ${{ github.ref_name }}");
    expect(workflow.match(/env -u GITHUB_REF_NAME/g)).toHaveLength(2);
    expect(workflow).toContain("tr '[:upper:]' '[:lower:]'");
    expect(workflow).toContain('gh release create "$AMC_RELEASE_TAG" --verify-tag');
    expect(workflow).not.toContain("ghcr.io/${{ github.repository_owner }}/amc-studio");
    expect(workflow).toContain("secrets.NPM_TOKEN");
    // P0-34: a missing credential fails the publish; tests/releaseWorkflowContract.test.ts owns that contract.
    expect(workflow).not.toContain("Skipping npm publish");
  });

  test("keeps every pending changeset on the canonical package name", () => {
    const changesets = readdirSync(resolve(root, ".changeset"))
      .filter((name) => name.endsWith(".md") && name !== "README.md");
    for (const name of changesets) {
      const header = read(`.changeset/${name}`).split("---", 3)[1] ?? "";
      expect(header, name).toMatch(/^\s*"agent-maturity-compass": (?:patch|minor|major)\s*$/);
    }
  });

  test("installs a checksummed Unix release fixture", async () => {
    const directory = temporaryDirectory();
    const version = "9.9.9";
    const fixture = writeUnixFixture(directory, version);

    const result = await withFixtureServer(directory, async (baseUrl) => await runInstaller({
      AMC_INSTALL_TEST_MODE: "1",
      AMC_RELEASE_BASE_URL: baseUrl,
      AMC_RELEASE_VERSION: version,
      AMC_INSTALL_PLATFORM: fixture.platform,
      AMC_TEST_MARKER: fixture.marker
    }));

    expect(result.code, result.stderr).toBe(0);
    expect(readFileSync(fixture.marker, "utf8")).toBe("installed");
  });

  test("installs the architecture-neutral linux-x64 archive on Linux aarch64, detected from uname (LIVE-DEPLOY-07)", async () => {
    // The pinned archive installed on node:22-bookworm and node:22-bookworm-slim aarch64 on 2026-11-08.
    const directory = temporaryDirectory();
    const version = "9.9.7";
    const fixture = writeUnixFixture(directory, version);
    const bin = join(directory, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "uname"), "#!/bin/sh\ncase \"$1\" in -s) echo Linux ;; -m) echo aarch64 ;; esac\n", { mode: 0o755 });
    const requested: string[] = [];

    const result = await withFixtureServer(directory, async (baseUrl) => await runInstaller({
      AMC_INSTALL_TEST_MODE: "1",
      AMC_RELEASE_BASE_URL: baseUrl,
      AMC_RELEASE_VERSION: version,
      AMC_INSTALL_PLATFORM: "",
      AMC_TEST_MARKER: fixture.marker,
      PATH: `${bin}:${process.env.PATH}`
    }), requested);

    expect(result.code, result.stderr).toBe(0);
    expect(requested).toContain(`amc-${version}-linux-x64.tar.gz`);
    expect(readFileSync(fixture.marker, "utf8")).toBe("installed");
    writeFileSync(join(bin, "uname"), "#!/bin/sh\ncase \"$1\" in -s) echo Linux ;; -m) echo riscv64 ;; esac\n", { mode: 0o755 });
    const other = await withFixtureServer(directory, async (baseUrl) => await runInstaller({ AMC_INSTALL_TEST_MODE: "1", AMC_RELEASE_BASE_URL: baseUrl,
      AMC_RELEASE_VERSION: version, AMC_INSTALL_PLATFORM: "", AMC_TEST_MARKER: fixture.marker, PATH: `${bin}:${process.env.PATH}` }));
    expect(other.code).not.toBe(0);
    expect(other.stderr).toContain("Linux architecture riscv64 is not packaged yet");
  });

  test("fails closed before execution when the release checksum is invalid", async () => {
    const directory = temporaryDirectory();
    const version = "9.9.8";
    const fixture = writeUnixFixture(directory, version, "0".repeat(64));

    const result = await withFixtureServer(directory, async (baseUrl) => await runInstaller({
      AMC_INSTALL_TEST_MODE: "1",
      AMC_RELEASE_BASE_URL: baseUrl,
      AMC_RELEASE_VERSION: version,
      AMC_INSTALL_PLATFORM: fixture.platform,
      AMC_TEST_MARKER: fixture.marker
    }));

    expect(result.code).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain("checksum mismatch");
    expect(existsSync(fixture.marker)).toBe(false);
  });

  test.each(["manifest", "archive"])("explains an unavailable release %s without executing an installer", async (missing) => {
    const directory = temporaryDirectory();
    const version = "9.9.7";
    const fixture = writeUnixFixture(directory, version);
    rmSync(join(directory, missing === "manifest" ? "SHA256SUMS" : `amc-${version}-${fixture.platform}.tar.gz`));

    const result = await withFixtureServer(directory, async baseUrl => await runInstaller({
      AMC_INSTALL_TEST_MODE: "1",
      AMC_RELEASE_BASE_URL: baseUrl,
      AMC_RELEASE_VERSION: version,
      AMC_INSTALL_PLATFORM: fixture.platform,
      AMC_TEST_MARKER: fixture.marker,
    }));

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("unavailable");
    expect(result.stderr).toContain("no installation attempted");
    expect(existsSync(fixture.marker)).toBe(false);
  });
});
