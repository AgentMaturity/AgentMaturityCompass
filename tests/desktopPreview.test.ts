import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { authenticatorCode } from "../src/auth/totp.js";
import { expect, test, vi } from "vitest";

const testHome = () => mkdtempSync(join(tmpdir(), "AMC preview "));
/** What the packager links, so that a test fails when the app needs one more. */
const MAC_FRAMEWORKS = [...readFileSync("scripts/package-desktop-installers.mjs", "utf8").matchAll(/"-framework", "(\w+)",$/gm)].flatMap(([, name]) => ["-framework", name!]);
const envFor = (home: string) => ({ HOME: home, PATH: home + ":/usr/bin:/bin:/usr/sbin:/sbin" });

test("both desktop builds open the same checker that travels with an exported record", async () => {
  const { choose, general } = await import("../src/console/assets/a4TrialView.js");
  const { serveConsolePath } = await import("../src/console/consoleServer.js");
  for (const userAgent of ["AMCStudio/1", "AMCStudio/1 AMCWindows/1"]) {
    vi.stubGlobal("navigator", { userAgent });
    try {
      expect(choose([general], general)).toContain('href="./assets/desktop-check.html"');
    } finally {
      vi.unstubAllGlobals();
    }
  }
  expect(choose([general], general)).not.toContain("desktop-check.html");

  function get(file: string) {
    let text = "";
    const response = { statusCode: 0, setHeader() {}, end: (bytes: Buffer) => { text = String(bytes); } };
    expect(serveConsolePath("/console/assets/" + file, response as unknown as import("node:http").ServerResponse)).toBe(true);
    expect(response.statusCode, file).toBe(200);
    return text;
  }
  const page = get("desktop-check.html");
  // A file from the Finder, the Evidence page and Build an agent lead here, so the way back names none of them.
  expect(page).toContain('<a href="../">Back to AMC</a>');
  expect(page).toContain("default-src 'none'");
  expect(page).not.toContain("<script>");
  const code = get("desktop-check.js");
  const digest = createHash("sha256").update(code).digest("base64");
  expect(page).toContain(`<script src="./desktop-check.js" integrity="sha256-${digest}"></script>`);
  const offline = readFileSync("dist/console/assets/check-evidence.html", "utf8");
  expect(offline.includes("<script>" + code + "</script>")).toBe(true);
  expect(offline).toContain(`script-src 'sha256-${digest}'`);
  expect(offline).not.toContain("desktop-check.js");
});

test("the native preview receipt requires each Windows check on the right package", async () => {
  const { requiredWindowsTests } = await import("../scripts/qualify-windows-preview.mjs");
  const Package = "github.com/AgentMaturity/AgentMaturityCompass/scripts/desktop/windows";
  const required = ["TestProtectedWindowsProfile", "TestWindowsEnvironmentAndJob", "TestPackagedEngine", "TestNativeStudioRestart"];
  const passes = required.map(Test => ({ Action: "pass", Package, Test }));
  const report = (events: unknown[]) => [...events, { Action: "skip", Package, Test: "TestNativeWindow" },
    { Action: "pass", Package }].map(event => JSON.stringify(event)).join("\r\n") + "\r\n";
  expect(requiredWindowsTests(report(passes))).toEqual(required);
  for (const item of passes) {
    for (const change of [{ Action: "skip" }, { Action: "fail" }, { Package: Package + "/pack" }, { Test: item.Test + "/setup" }]) {
      expect(() => requiredWindowsTests(report(passes.map(row => row === item ? { ...row, ...change } : row)))).toThrow(item.Test);
    }
    expect(() => requiredWindowsTests(report([...passes, item]))).toThrow(item.Test);
  }
  expect(() => requiredWindowsTests(passes.map(row => JSON.stringify(row)).join("\n"))).toThrow("package");
});

test("qualification does not attribute an untracked launcher to the named source commit", async () => {
  const { windowsPreviewCommit, buildWindowsPreview } = await import("../scripts/qualify-windows-preview.mjs");
  const repo = testHome(), folder = join(repo, "scripts/desktop/windows");
  mkdirSync(folder, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  const git = (...args: string[]) => execFileSync("git", ["-c", "core.hooksPath=.no-hooks", "-c", "commit.gpgSign=false",
    "-c", "user.name=AMC test", "-c", "user.email=fixture@example.invalid", ...args], { cwd: repo, env, encoding: "utf8" }).trim();
  git("init", "--quiet");
  writeFileSync(join(repo, ".gitignore"), "dist/\nignored.go\n");
  writeFileSync(join(folder, "main.go"), "package main\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "fixture");
  let expected = git("rev-parse", "HEAD");
  expect(windowsPreviewCommit(repo, expected)).toBe(expected);
  expect(() => windowsPreviewCommit(repo, "a".repeat(40))).toThrow("clean candidate");
  for (const name of ["ignored.go", "extra_windows.go", "main.go"]) {
    writeFileSync(join(folder, name), "package main\n// local change\n");
    expect(() => windowsPreviewCommit(repo, expected), name).toThrow("clean candidate");
    git("add", "-f", ".");
    git("commit", "--quiet", "-m", "fixture change");
    expected = git("rev-parse", "HEAD");
    expect(windowsPreviewCommit(repo, expected)).toBe(expected);
  }
  const implicit = ["docs/adapters/manifests/swarm-report.json", "qualification/example/receipt.json", "packages/verifier/src/ignored.ts"];
  writeFileSync(join(repo, ".gitignore"), "dist/\nignored.go\n" + implicit.join("\n") + "\n");
  git("add", ".gitignore");
  git("commit", "--quiet", "-m", "ignore local artifacts");
  expected = git("rev-parse", "HEAD");
  for (const name of implicit) {
    mkdirSync(join(repo, name, ".."), { recursive: true });
    writeFileSync(join(repo, name), "{}\n");
    expect(git("status", "--porcelain")).toBe("");
    expect.soft(() => windowsPreviewCommit(repo, expected), name).toThrow("clean candidate");
    git("add", "-f", name);
    git("commit", "--quiet", "-m", "tracked input");
    expected = git("rev-parse", "HEAD");
    expect(windowsPreviewCommit(repo, expected)).toBe(expected);
  }

  // Simulate the two npm commands through the real packaging entry point. An ignored runtime
  // left over from an earlier commit must be replaced before pack sees the directory.
  const npm = join(repo, "npm-cli.js");
  writeFileSync(npm, `
    const fs = require("node:fs");
    if (process.argv[2] === "run" && process.argv[3] === "build" && process.argv.includes("--ignore-scripts=false")) {
      fs.writeFileSync("dist/cli.js", fs.readFileSync("source.txt"));
    } else if (process.argv[2] === "pack") {
      fs.writeFileSync("dist/packed.txt", fs.readFileSync("dist/cli.js"));
      console.log("[]");
    } else process.exit(2);
  `);
  writeFileSync(join(repo, "source.txt"), "current");
  git("add", ".");
  git("commit", "--quiet", "-m", "fresh source");
  mkdirSync(join(repo, "dist"));
  writeFileSync(join(repo, "dist/cli.js"), "stale");
  vi.stubEnv("npm_execpath", npm);
  try {
    await expect(buildWindowsPreview({ arch: "x64", root: repo })).rejects.toThrow("Unexpected packed files");
    expect(readFileSync(join(repo, "dist/packed.txt"), "utf8")).toBe("current");
  } finally { vi.unstubAllEnvs(); }
});

test("Windows qualification refuses an unsupported host before any packaging or network access", () => {
  const run = spawnSync(process.execPath, ["scripts/qualify-windows-preview.mjs", process.platform === "win32" ? "other" : process.arch], {
    encoding: "utf8", timeout: 10_000, cwd: process.cwd(), env: { PATH: process.env.PATH }
  });
  expect(run.status).toBe(1);
  expect(run.stderr).toContain("requires native Windows");
});

function compileMacFixture(home: string, name: "CaseFile" | "Choices" | "FilePicker" | "Links" | "MainMenu" | "Notices" | "PageDialogs" | "QuickAsk" | "PreviewJourney" | "Report" | "Windows") {
  const program = join(home, name);
  execFileSync("/usr/bin/clang", ["-fobjc-arc", "-mmacosx-version-min=13.3", ...MAC_FRAMEWORKS, "-o", program, "tests/fixtures/desktop/" + name + ".m"]);
  return program;
}

test.skipIf(process.platform !== "darwin")("on a macOS that is too old for the pages, the Mac app says so and starts nothing", () => {
  const packager = readFileSync("scripts/package-desktop-installers.mjs", "utf8");
  const minimum = /MACOS_MINIMUM = "([\d.]+)"/.exec(packager)?.[1];
  // Safari 16.4 is the first with color-mix, :has and @property, and macOS 13.3 is the first that has its engine.
  expect(minimum).toBe("13.3");
  expect(packager).toContain("`-mmacosx-version-min=${MACOS_MINIMUM}`");
  expect(packager).toContain("<string>${MACOS_MINIMUM}</string>");
  const contents = join(testHome(), "Start.app/Contents"), executable = join(contents, "MacOS/Start");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  const source = `#define main AMCAppMain
#import "scripts/desktop/StudioApp.m"
#undef main
@interface StartCheck : AMCStudioDelegate
@end
@implementation StartCheck
- (void)tell:(NSString *)message detail:(NSString *)detail { puts(message.UTF8String); puts(detail.UTF8String); exit(0); }
- (void)buildWindow { puts("window"); exit(0); }
@end
int main(void) { @autoreleasepool {
  [NSApplication sharedApplication];
  [[StartCheck new] applicationDidFinishLaunching:[NSNotification notificationWithName:@"start" object:nil]];
} return 9; }`;
  execFileSync("/usr/bin/clang", ["-x", "objective-c", "-", "-fobjc-arc", ...MAC_FRAMEWORKS, "-o", executable], { input: source });
  // The number is the one in Info.plist, so a number above every macOS stands in for an older Mac.
  const start = (needed: string) => {
    writeFileSync(join(contents, "Info.plist"), `<plist version="1.0"><dict>
      <key>CFBundleIdentifier</key><string>co.agentmaturity.start-test</string>
      <key>CFBundleExecutable</key><string>Start</string>
      <key>LSMinimumSystemVersion</key><string>${needed}</string></dict></plist>`);
    return spawnSync(executable, { encoding: "utf8", timeout: 10_000 }).stdout;
  };
  expect(start("99.4")).toMatch(/^AMC needs macOS 99\.4 or later\nThis Mac has macOS \d+\.\d+/);
  expect(start(minimum!)).toBe("window\n");
}, 45_000);

test.skipIf(process.platform !== "darwin")("every page of the Mac app may ask for files, and nothing else may", () => {
  execFileSync(compileMacFixture(testHome(), "FilePicker"));
}, 45_000);

test.skipIf(process.platform !== "darwin")("the menu of the Mac app opens a new chat and the settings, goes back, and makes the page bigger", () => {
  expect(execFileSync(compileMacFixture(testHome(), "MainMenu"), { encoding: "utf8" })).toBe("The menu is right\n");
}, 45_000);

test.skipIf(process.platform !== "darwin")("a notice of the Mac app comes only after a tick and opens the chat it is about", () => {
  expect(execFileSync(compileMacFixture(testHome(), "Notices"), { encoding: "utf8" })).toBe("The notices are right\n");
}, 45_000);

test.skipIf(process.platform !== "darwin")("the Mac app keeps five choices for this Mac, and only its own settings page may change them", () => {
  expect(execFileSync(compileMacFixture(testHome(), "Choices"), { encoding: "utf8" })).toBe("The choices are right\n");
}, 45_000);

test.skipIf(process.platform !== "darwin")("a quick question of the Mac app goes into a new chat, and nothing sends it", () => {
  expect(execFileSync(compileMacFixture(testHome(), "QuickAsk"), { encoding: "utf8" })).toBe("The quick question is right\n");
}, 45_000);

test.skipIf(process.platform !== "darwin")("a link opens one of five places of the Mac app, and its words go in only after a yes", () => {
  expect(execFileSync(compileMacFixture(testHome(), "Links"), { encoding: "utf8" })).toBe("The links are right\n");
}, 45_000);

test.skipIf(process.platform !== "darwin")("the Mac app has up to eight more windows, and they close before AMC stops or changes the workspace", () => {
  expect(execFileSync(compileMacFixture(testHome(), "Windows"), { encoding: "utf8" })).toBe("The windows are right\n");
}, 60_000);

test.skipIf(process.platform !== "darwin")("the Mac app saves a report without keys after a problem, and shows the lines for amc in the Terminal", () => {
  const home = testHome();
  const output = execFileSync(compileMacFixture(home, "Report"), { encoding: "utf8", env: { ...process.env, TEST_ROOT: home } });
  expect(output).toBe("The report is right\n");
}, 60_000);

test.skipIf(process.platform !== "darwin")("a case file from the Finder goes into the checker once, and the person only types the code", () => {
  const home = testHome();
  // The page that travels with an export has the same script as the one in the app (the first test here).
  expect(execFileSync(compileMacFixture(home, "CaseFile"), ["dist/console/assets/check-evidence.html", home], { encoding: "utf8" })).toBe("The case file is right\n");
}, 60_000);

test.skipIf(process.platform !== "darwin")("a page of the Mac app can ask, warn and print, and nobody else can", () => {
  expect(execFileSync(compileMacFixture(testHome(), "PageDialogs"), { encoding: "utf8" })).toBe("The dialogs are right\n");
}, 60_000);

test.skipIf(process.platform !== "darwin")("the Mac app saves names in every language and rejects unsafe ones", () => {
  const home = testHome(), program = join(home, "check");
  const source = `#import "scripts/desktop/StudioDownloads.h"
int main(void) { @autoreleasepool {
  for (NSString *name in @[@"AMC-run-123456789abc.json", @"fleet.csv", @"candidate-123.txt", @"amc-review-digital-health-record-linked.txt", @"report.pdf",
      @"plan.md", @"x.docx", @"history.zip", @"stream.jsonl", @"pack.yml", @"policy.yaml",
      @"Größe.md", @"résumé.txt", @"re\u0301sume\u0301.txt", @"見積もり.csv", @"- fix this list.md", @"_plan.md", @"case-0123456789abcdef.amcaudit", @"north-clinic.amcaudit"]) {
    if (![AMCBlobFilename(name) isEqualToString:name]) return 1;
  }
  for (NSString *bad in @[@"../fleet.csv", @"bad.command", @"x.docm", @"bad.html", @"amc-review-digital-health-record-linked.html", @"name\\n.csv", @"x.svg", @".hidden.txt", @"-/x.md", @"../x.md", @"x.command", @"a/b.md", @"good\u202Etxt.md"]) {
    if (AMCBlobFilename(bad) != nil) return 2;
  }
  return 0;
} }`;
  execFileSync("/usr/bin/clang", ["-x", "objective-c", "-", "-fobjc-arc", "-framework", "Foundation", "-o", program], { input: source });
  execFileSync(program);
}, 45_000);

test.skipIf(process.platform !== "darwin")("native Preview refuses changed resources before even info or stop", () => {
  const home = testHome(), bundle = join(home, "Test.app"), contents = join(bundle, "Contents");
  const executable = join(contents, "MacOS/Test"), script = join(contents, "Resources/launch-studio.sh");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  mkdirSync(join(contents, "Resources"));
  writeFileSync(join(contents, "Info.plist"), `<plist version="1.0"><dict>
    <key>CFBundleIdentifier</key><string>co.agentmaturity.preview-test</string>
    <key>CFBundleExecutable</key><string>Test</string>
    <key>CFBundlePackageType</key><string>APPL</string></dict></plist>`);
  // Compile the app delegate with a headless main. The disposable shell fixture cannot start or stop a real service.
  const source = `#define main AMCAppMain
#import "scripts/desktop/StudioApp.m"
#undef main
@interface StopCheck : AMCStudioDelegate
@property BOOL retried;
@end
@implementation StopCheck
- (void)start:(NSString *)mode { exit(3); }
- (void)showProblem:(NSString *)text action:(NSString *)action {
  if (self.busy || self.studioURL) exit(2);
  if ([action isEqualToString:@"Retry Stop"]) {
    if (!self.startedStudio) exit(4);
    if (!self.retried) { self.retried = YES; [self retry:nil]; return; }
  } else if (self.startedStudio) exit(5);
  puts(action.UTF8String);
  puts(text.UTF8String);
  exit(0);
}
@end
int main(int argc, const char *argv[]) { @autoreleasepool {
  if (strcmp(argv[1], "stop-button") == 0) {
    StopCheck *window = [StopCheck new];
    window.startedStudio = YES;
    window.studioURL = @"http://127.0.0.1:33232/console/";
    [window stopStudio:nil];
    dispatch_main();
  }
  AMCStudioDelegate *app = [[AMCStudioDelegate alloc] init];
  [app runLauncher:[NSString stringWithUTF8String:argv[1]] onLine:^(NSString *key, NSString *value) {
    printf("%s=%s\\\\n", key.UTF8String, value.UTF8String);
  } done:^(int status) { exit(status); }];
  dispatch_main();
} }`;
  execFileSync("/usr/bin/clang", ["-x", "objective-c", "-", "-fobjc-arc", "-DAMC_PREVIEW=1", ...MAC_FRAMEWORKS, "-framework", "Security", "-o", executable], { input: source });
  writeFileSync(script, 'printf "AMC_STATUS=called-%s\\n" "$1"\n');
  execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", bundle], { stdio: "pipe" });
  for (const mode of ["info", "stop"]) {
    const result = spawnSync(executable, [mode], { encoding: "utf8", timeout: 10_000 });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("AMC_STATUS=called-" + mode);
  }
  const stopMessage = () => execFileSync(executable, ["stop-button"], { encoding: "utf8", timeout: 10_000 });
  expect(stopMessage()).toContain("AMC is stopped.");
  writeFileSync(script, 'echo "AMC_STATUS=called-changed"\n');
  for (const mode of ["info", "stop"]) {
    const result = spawnSync(executable, [mode], { encoding: "utf8", timeout: 10_000 });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).toContain("AMC_ERROR=AMC Preview has changed");
    expect(result.stdout).not.toContain("called-");
  }
  const message = stopMessage();
  expect(message).toContain("Retry Stop");
  expect(message).toContain("AMC Preview has changed");
  expect(message).not.toContain("AMC is stopped.");
}, 60_000);

test.skipIf(process.platform === "win32")("the preview launcher separates its runtime, workspace and user state from an existing Studio install", () => {
  const home = testHome();
  const launcher = join(home, "launch-studio.sh");
  const source = readFileSync("scripts/desktop/launch-studio.sh", "utf8")
    .replaceAll("__AMC_STUDIO_OS__", "macpreview").replaceAll("__AMC_NODE_MIN_MAJOR__", "22")
    .replaceAll("__AMC_PACKAGE_NAME__", "amc.tgz").replaceAll("__AMC_PACKAGE_SHA256__", "0".repeat(64));
  writeFileSync(launcher, source);
  const info = execFileSync("/bin/sh", [launcher, "info"], { env: envFor(home), encoding: "utf8" });
  expect(info).toContain("AMC_SETUP_DONE=0");
  expect(info).toContain("AMC_WORKSPACE_DIR=" + home + "/Library/Application Support/Agent Maturity Compass Preview/workspace");
  expect(info).toContain("AMC_RUNTIME_DIR=" + home + "/runtime");
  expect(info).not.toContain("/Agent Maturity Compass/");
  const missing = spawnSync("/bin/sh", [launcher, "workspace"], { env: envFor(home), encoding: "utf8" });
  expect(missing.status).toBe(1);
  expect(missing.stdout).toContain("AMC_ERROR=");
  expect(missing.stdout).not.toContain("AMC_SESSION=");
});

test("a preview refuses a same-version installed package without the desktop protocol before signing it", () => {
  const home = testHome();
  const name = "agent-maturity-compass", version = "1.2.0";
  const pkg = { name, version, amcDesktopProtocol: "amc-studio-desktop/1" };
  const modulePath = join(home, "node_modules", name);
  mkdirSync(modulePath, { recursive: true });
  const tarball = join(home, "fixture.tgz");
  writeFileSync(tarball, "local fixture");
  const integrity = "sha512-" + createHash("sha512").update(readFileSync(tarball)).digest("base64");
  writeFileSync(join(home, "package-lock.json"), JSON.stringify({ packages: { ["node_modules/" + name]: { version, integrity } } }));
  const probe = (descriptor: Record<string, unknown>) => {
    writeFileSync(join(modulePath, "package.json"), JSON.stringify(descriptor));
    return spawnSync(process.execPath, ["--input-type=module", "--eval", `
      import { installPreviewRuntime } from "./scripts/desktop/macPreview.mjs";
      const stop = () => { throw new Error("reached the code signing step") };
      installPreviewRuntime(process.env.AMC_PREVIEW_CONSUMER, process.argv[1], stop, JSON.parse(process.argv[2]));
    `, tarball, JSON.stringify(pkg)], { env: { ...process.env, AMC_PREVIEW_CONSUMER: home, AMC_PREVIEW_NODE: home }, encoding: "utf8" });
  };
  for (const descriptor of [{ name, version }, { ...pkg, amcDesktopProtocol: "other" }]) {
    const result = probe(descriptor);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/incompatible desktop protocol/i);
    expect(result.stderr).not.toContain("reached the code signing step");
  }
  expect(probe(pkg).stderr).toContain("reached the code signing step");
});

const app = process.env.AMC_PREVIEW_TEST_APP;
if (app && process.platform === "darwin" && process.env.AMC_PREVIEW_TRY_BUNDLED) {
  test("the local worker listens only on its private socket and shuts down on loss of the calling process", async () => {
    const dir = mkdtempSync("/tmp/amc-local-"), socket = join(dir, "amc.sock");
    const resources = join(app, "Contents/Resources");
    const guard = spawn(join(resources, "runtime/bin/node"), [join(resources, "inference/serve.mjs"), "test-local"],
      { cwd: dir, env: envFor(dir), stdio: ["pipe", "ignore", "ignore"] });
    const done = once(guard, "close");
    const children = () => spawnSync("/usr/bin/pgrep", ["-P", String(guard.pid)], { encoding: "utf8" }).stdout.trim();
    try {
      await expect.poll(() => existsSync(socket), { timeout: 35_000 }).toBe(true);
      const worker = children();
      expect(worker).toMatch(/^\d+$/);
      const files = execFileSync("/usr/sbin/lsof", ["-Pan", "-p", worker], { encoding: "utf8" });
      expect(files).toContain(socket);
      expect(files).not.toMatch(/\bIPv[46]\b/);
      guard.stdin.end();
      expect((await done)[0]).toBe(0);
      expect(existsSync(socket)).toBe(false);
      expect(spawnSync("/bin/ps", ["-p", worker]).status).toBe(1);
    } finally {
      if (!guard.stdin.destroyed) guard.stdin.end();
      await done;
    }
  }, 50_000);
}
function macTestProfile(app: string) {
  const home = testHome(), vault = join(home, "test-credentials");
  mkdirSync(vault, { mode: 0o700 });
  // An isolated stand-in for macOS Keychain. Never read or modify the user's Keychain in this test.
  writeFileSync(join(home, "security"), `#!/bin/sh
dir="$HOME/test-credentials"
if [ "$1" = "-i" ]; then
  read -r cmd a account s service w secret
  [ "$a" = "-a" ] && [ ! -f "$dir/$service.$account" ] || exit 45
  printf '%s' "$secret" > "$dir/$service.$account"
elif [ -f "$dir/deny" ]; then exit 51
elif [ "$1" = find-generic-password ] && [ -f "$dir/$5.$3" ]; then
  cat "$dir/$5.$3"
else exit 44
fi
`, { mode: 0o700 });
  const port = 33292, base = "http://127.0.0.1:" + port;
  const launcher = join(app, "Contents/Resources/launch-studio.sh");
  const run = (mode: string, setup = false) => {
    const result = spawnSync("/bin/sh", [launcher, mode], { cwd: home, env: { ...envFor(home),
      AMC_STUDIO_PORT: String(port), AMC_HOST_PORT: String(port), AMC_GATEWAY_PORT: "33290",
      AMC_PROXY_PORT: "33291", AMC_DASHBOARD_PORT: "34293", AMC_METRICS_PORT: "39564",
      ...(setup ? { AMC_PREVIEW_NEW_WORKSPACE: "1" } : {}) }, encoding: "utf8", timeout: 210_000 });
    const field = (key: string) => (result.stdout ?? "").split("\n").find(l => l.startsWith(key + "="))?.slice(key.length + 1);
    if (result.error) throw result.error;
    return { status: result.status, field };
  };
  const start = (setup = false) => {
    if (setup) {
      const chat = run("workspace", true);
      expect(chat.status).toBe(0);
      expect(!!chat.field("AMC_SESSION")).toBe(false);
      const link = chat.field("AMC_STUDIO_URL") ?? "";
      expect(link.split("#")[0]).toBe(base + "/console/chat");
      expect(/^start=[A-Za-z0-9_-]{32}$/.test(link.split("#")[1] ?? "")).toBe(true);
      expect(readdirSync(vault).some(name => name.startsWith("amc-console."))).toBe(false);
    }
    const { field, status } = run(setup ? "account" : "workspace");
    if (status !== 0) throw new Error(`${field("AMC_ERROR") ?? "Launcher failed"} (${home})`);
    expect(field("AMC_STUDIO_URL")).toBe(base + "/console/");
    expect(!!field("AMC_SESSION")).toBe(true);
    expect(field("AMC_RECORDER")).toMatch(/^[0-9a-f]{64}$/);
    return { session: field("AMC_SESSION")!, pin: field("AMC_RECORDER")! };
  };
  return { home, vault, run, start, base };
}

if (app && process.platform === "darwin" && process.env.AMC_PREVIEW_NATIVE_UI === "1") {
  const journeys = [
    { name: "reopens a sample record after switching connection choices", inbox: false, pair: false },
    { name: "requires the right code for each private reply", inbox: false, pair: true }
  ];
  if (process.env.AMC_PREVIEW_NATIVE_INBOX === "1") journeys.push({ name: "reopens both inbox exports after one local request", inbox: true, pair: false });
  test.each(journeys)("the native A4 window $name", async ({ inbox, pair }) => {
    const { previewCatalog, previewJourney } = await import("./fixtures/desktop/previewJourney.mjs");
    const { home, base, start, run } = macTestProfile(app);
    const program = compileMacFixture(home, "PreviewJourney");
    try {
      const { session, pin } = start(true);
      const challenge = await fetch(base + "/auth/owner-check", { redirect: "error", headers: { cookie: "amc_owner_check=" + session } });
      expect(challenge.status).toBe(200);
      const { step, manualKey } = await challenge.json() as { step: string; manualKey: string };
      expect(step).toBe("enroll");
      const digits = authenticatorCode(manualKey, Date.now());
      const catalog = "(" + previewCatalog.toString() + ")(" + inbox + ");";
      const script = "return await (" + previewJourney.toString() + ")(digits, code, " + JSON.stringify(pin) + ", " + inbox + ", " + pair + ");";
      const check = spawnSync(program, [], { cwd: home, env: envFor(home), timeout: inbox ? 220_000 : 120_000, encoding: "utf8",
        input: JSON.stringify({ base: base + "/console/", script, catalog, session, digits, inbox, pair }) });
      const why = check.stderr?.split("\n").find(line => line.startsWith("Desktop check failed"));
      expect(check.status, why ?? check.error?.message).toBe(0);
      if (pair) {
        const [first, second] = [0, 1].map(i => JSON.parse(readFileSync(join(home, "draft-" + i + ".json"), "utf8")));
        expect(first.reply).not.toEqual(second.reply);
        expect(first.textChecks).not.toEqual(second.textChecks);
        expect(first.manifest.envelope.payload).not.toEqual(second.manifest.envelope.payload);
        return;
      }
      const files = inbox ? ["check-this-run.json", "inbox.json"] : ["check-this-run.json", "reply.txt", "checks.json", "private-reply.json"];
      for (const name of files) expect(existsSync(join(home, name))).toBe(true);
      if (!inbox) {
        const text = (name: string) => readFileSync(join(home, name), "utf8");
        expect(JSON.parse(text("private-reply.json"))).toEqual({
          kind: "amc.reply-evidence/v1", manifest: JSON.parse(text("check-this-run.json")),
          reply: text("reply.txt"), textChecks: text("checks.json")
        });
      }
    } finally {
      run("stop");
    }
  }, 400_000);
}

if (app && process.platform === "darwin") test("bundled AMC can start, sign, restart and refuse a different recorder on a fresh Mac profile", async () => {
  const { home, vault, base, start, run } = macTestProfile(app);
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const browser = await (process.env.AMC_PREVIEW_WEBKIT ? webkit : chromium).launch({ headless: true });
  try {
    expect(run("workspace").field("AMC_ERROR")).toContain("Open the AMC app");
    writeFileSync(join(vault, "deny"), "denied");
    expect(run("workspace", true).field("AMC_ERROR")).toContain("Keychain");
    expect(readdirSync(vault)).toEqual(["deny"]);
    const { renameSync } = await import("node:fs");
    renameSync(join(vault, "deny"), join(home, "denied"));
    const { session, pin } = start(true);
    const page = await browser.newPage({ userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 AMCStudio/1", viewport: { width: 1320, height: 850 }, serviceWorkers: "block" });
    const snap = async (step: string) => {
      const out = process.env.AMC_PREVIEW_SCREENSHOTS;
      if (out) await page.screenshot({ path: join(out, step + ".png"), fullPage: true });
    };
    expect(session.startsWith("mfa1_")).toBe(true);
    await page.context().addCookies([{ url: base, name: "amc_owner_check", value: session, httpOnly: true, sameSite: "Strict" }]);
    expect((await page.request.get(base + "/auth/me")).status()).toBe(401);
    const challenge = await page.request.get(base + "/auth/owner-check");
    expect(challenge.status()).toBe(200);
    expect((await challenge.json()).step).toBe("enroll");
    const browserErrors: string[] = [];
    page.on("pageerror", error => browserErrors.push(error.name));
    page.on("response", response => {
      if (response.status() >= 400) browserErrors.push(response.status() + " " + new URL(response.url()).pathname);
    });
    await page.goto(base + "/console/login?next=a4%3Ftry%3D1");
    await page.locator("#ownerManual").click({ timeout: 14000 }).catch(async () => {
      const ids = await page.locator("form, main h2, #app > section").evaluateAll(nodes => nodes.map(n => n.id || n.className));
      throw new Error("Pairing page unavailable. " + JSON.stringify({ ids, browserErrors }));
    });
    const manualKey = (await page.locator("#ownerManualKey").innerText()).replaceAll(" ", "");
    await page.locator("#ownerCode").fill(authenticatorCode(manualKey, Date.now()));
    await page.locator("#ownerContinue").click();
    await page.locator("#ownerKept").check({ timeout: 12000 });
    await page.locator("#ownerConfirm").click();
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click({ timeout: 15_000 });
    await check(page.locator("[data-trial-station]")).toHaveCount(8, { timeout: 20_000 });
    await snap("welcome");
    await page.locator('[data-trial-station="health"]').click();
    await page.locator("#trialPack").selectOption("digital-health-record");
    await page.locator("#trialSources > summary").click();
    const [sheet] = await Promise.all([page.waitForEvent("download"), click("Save review sheet")]);
    expect(sheet.suggestedFilename()).toBe("amc-review-digital-health-record-linked.txt");
    const textSheet = readFileSync(await sheet.path(), "utf8");
    for (const text of ["Digital Health Record", "Who can stop the agent", "Ask your reviewer", "Which clinician will review", "https://capitol.texas.gov/", "Unsigned worksheet"])
      expect(textSheet).toContain(text);
    expect(textSheet).not.toContain("<!doctype");
    await page.locator("#trialSources > summary").click();
    await click("Use this example");
    await click("Save and choose a model");
    if (process.env.AMC_PREVIEW_TRY_BUNDLED) {
      await check(page.locator("#trialProvider")).toHaveValue("ondevice", { timeout: 6000 });
      await check(page.locator("#trialKey")).toHaveCount(0);
    }
    await page.locator("#trialProvider").selectOption("stub", { timeout: 25_000 });
    await click("Review this run");
    await click("Run sample");
    await check(page.locator("#trialResult")).toContainText("Sample reply", { timeout: 60_000 });
    await check(page.locator("#trialReceipt")).toContainText("Signature checked");
    await snap("sample");
    const download = async () => {
      const [file] = await Promise.all([page.waitForEvent("download", { timeout: 30_000 }), click("Save evidence")]);
      const code = await page.getByLabel("Run check code").inputValue();
      const runtime = join(app, "Contents/Resources/runtime");
      const verify = `import { readFileSync } from "node:fs";
        import { pathToFileURL } from "node:url";
        const { verifyRunCode } = await import(pathToFileURL(process.argv[1]));
        const input = JSON.parse(readFileSync(0, "utf8"));
        process.stdout.write(JSON.stringify(verifyRunCode(input.file, input.code).run));`;
      return JSON.parse(execFileSync(join(runtime, "bin/node"), ["--input-type=module", "-e", verify,
        join(runtime, "node_modules/agent-maturity-compass/dist/attest/runManifestVerification.js")], {
        cwd: home, env: envFor(home), encoding: "utf8", input: JSON.stringify({ file: JSON.parse(readFileSync(await file.path(), "utf8")), code })
      }));
    };
    await download();
    if (process.env.AMC_PREVIEW_TRY_BUNDLED) {
      await click("Try another run");
      const chooser = page.locator("#trialProvider");
      await check(chooser).toContainText("Built into this Mac app", { timeout: 5000 });
      await chooser.selectOption("ondevice");
      await check(page.locator("#trialKey")).toHaveCount(0);
      await snap("connect");
      await click("Review this run");
      await check(page.locator("#trialRun")).toContainText("stays on this Mac");
      await snap("review");
      await click("Run on this Mac");
      await check(page.locator("#trialResult")).toContainText("Model reply", { timeout: 110_000 });
      await check(page.locator("#trialReceipt")).toContainText("4 of 4 run checks passed");
      await snap("on-device");
      const saved = await download();
      expect(saved.requests).toMatchObject([{ providerId: "ondevice", model: "Qwen3-4B-Instruct-2507-Q4_K_M-3605803b982c", offeredTools: [] }]);
      expect(saved.trial.connection).toBe("local");
      expect(saved.endings).toEqual(["complete"]);
      await click("Try another run");
      await page.locator("#trialProvider").selectOption("ondevice");
      const { checkStationExercise } = await import("./helpers/stationBrowser.js");
      await checkStationExercise(page, snap, false, pin);
    }
    if (process.env.AMC_A4_LLAMA_MODEL) {
      if (!process.env.AMC_PREVIEW_TRY_BUNDLED) await click("Try another run");
      await page.locator("#trialProvider").selectOption("llamacpp");
      await click("Find local models");
      await page.locator("select#trialModel").selectOption(process.env.AMC_A4_LLAMA_MODEL);
      await click("Review this run");
      await click("Send and run once");
      await check(page.locator("#trialResult")).toContainText("Model reply", { timeout: 90_000 });
      await check(page.locator("#trialReceipt")).toContainText("4 of 4 run checks passed");
      await snap("model");
      expect((await download()).trial?.connection).toBe("local");
    }
    await page.close();
    const returning = start();
    expect(returning.pin).toBe(pin);
    expect(returning.session.startsWith("mfa1_")).toBe(true);
    const again = await browser.newPage();
    await again.context().addCookies([{ url: base, name: "amc_owner_check", value: returning.session, httpOnly: true, sameSite: "Strict" }]);
    await again.goto(base + "/console/login?next=home");
    await again.locator("#ownerSwitch").waitFor({ timeout: 14000 });
    expect(await again.locator("#ownerQr").count()).toBe(0);
    await again.locator("#ownerCode").fill(authenticatorCode(manualKey, Date.now() + 30000));
    await again.locator("#ownerContinue").click();
    await check(again.locator("#homeRunTile")).toBeVisible({ timeout: 20000 });
    await again.close();
    const support = join(home, "Library/Application Support/Agent Maturity Compass Preview");
    const state = () => (JSON.parse(readFileSync(join(support, "workspace/.amc/studio/state.json"), "utf8")) as { pid: number }).pid;
    const previous = state();
    const policy = join(support, "workspace/.amc/approval-policy.yaml");
    const approved = readFileSync(policy);
    try {
      writeFileSync(policy, "# changed outside Studio\n" + approved.toString("utf8"));
      const changed = run("workspace");
      expect(changed.status).toBe(1);
      expect(changed.field("AMC_SESSION")).toBeUndefined();
      expect(changed.field("AMC_ERROR")).toContain("signed workspace settings");
      expect(state()).toBe(previous);
    } finally { writeFileSync(policy, approved); }
    expect(start().pin).toBe(pin);
    expect(state()).toBe(previous);
    const identity = createHash("sha256").update(readFileSync(join(app, "Contents/MacOS/AMC Preview"))).digest("hex");
    const marker = join(support, "preview.sha256");
    expect(readFileSync(marker, "utf8").trim()).toBe(identity);
    const metadata = JSON.parse(readFileSync(join(app, "Contents/Resources/runtime/components.json"), "utf8"));
    writeFileSync(marker, metadata.packageSha256);
    expect(start().pin).toBe(pin);
    expect(state()).not.toBe(previous);
    expect(run("stop").status).toBe(0);
    expect(start().pin).toBe(pin);
    expect(run("stop").status).toBe(0);
    const key = readdirSync(vault).find(file => file.startsWith("amc-monitor."));
    expect(key).toBeTruthy();
    writeFileSync(join(vault, key!), "0".repeat(64));
    const changed = run("workspace", true);
    expect(changed.status).toBe(1);
    expect(changed.field("AMC_ERROR")).toMatch(/recorder/i);
    expect(!!changed.field("AMC_SESSION")).toBe(false);
    const log = readFileSync(run("info").field("AMC_LOG_FILE")!, "utf8");
    for (const name of readdirSync(vault)) expect(!log.includes(readFileSync(join(vault, name), "utf8"))).toBe(true);
    expect(!log.includes(session)).toBe(true);
  } finally {
    await browser.close();
    run("stop");
  }
}, 600_000);
