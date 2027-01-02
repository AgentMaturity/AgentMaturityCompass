import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

function read(path: string): string {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

/** The packager and the launcher files it fills (scripts/desktop). */
function desktopSources(): string {
  return ["scripts/package-desktop-installers.mjs", "scripts/desktop/StudioApp.m", "scripts/desktop/StudioFiles.h", "scripts/desktop/StudioWindows.h", "scripts/desktop/StudioMainMenu.h", "scripts/desktop/StudioFolders.h", "scripts/desktop/StudioPageDialogs.h",
    "scripts/desktop/StudioChoices.h", "scripts/desktop/StudioNotices.h", "scripts/desktop/StudioQuickAsk.h", "scripts/desktop/StudioLinks.h", "scripts/desktop/StudioReport.h",
    "scripts/desktop/launch-studio.sh",
    "scripts/desktop/studio-windows.ps1", "scripts/desktop/amc-studio-linux.sh"].map(read).join("\n");
}

/** What the Info.plist of the app says to macOS. */
function macInfo(name: string): Record<string, unknown> {
  const text = /"Info\.plist"\), `([^`]+)`/.exec(read("scripts/package-desktop-installers.mjs"))![1]!;
  const own = (_: string, yes: string, no: string) => name === "AMC" ? yes : no;
  const filled = text.replaceAll("${studioAppName}", name).replaceAll(/\$\{studioMacOwnsCaseFiles \? "(\w+)" : "(\w+)"\}/g, own).replaceAll("${studioMacLinkScheme}", name === "AMC" ? "amc" : "amc-preview").replaceAll(/\$\{\w+(?:\.\w+)?\}/g, "x");
  return JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], { input: filled, encoding: "utf8" })) as Record<string, unknown>;
}

describe("desktop app packaging and visual identity", () => {
  test.skipIf(process.platform !== "darwin")("each of the two Mac apps has a link name of its own, and its code knows the same one", () => {
    expect(read("scripts/package-desktop-installers.mjs")).toContain('const studioMacLinkScheme = preview ? "amc-preview" : "amc";');
    expect(read("scripts/desktop/StudioLinks.h")).toMatch(/#ifdef AMC_PREVIEW\n.*AMCLinkScheme = @"amc-preview";\n#else\n.*AMCLinkScheme = @"amc";/);
    for (const [name, scheme] of [["AMC", "amc"], ["AMC Preview", "amc-preview"]] as const)
      expect(macInfo(name).CFBundleURLTypes).toEqual([{ CFBundleTypeRole: "Viewer", CFBundleURLName: "x", CFBundleURLSchemes: [scheme] }]);
  });

  test.skipIf(process.platform !== "darwin")("a double-click on a case file opens AMC, and the preview only as a second choice", () => {
    const type = "co.agentmaturity.case-file";
    for (const [name, rank, key] of [["AMC", "Owner", "UTExportedTypeDeclarations"], ["AMC Preview", "Alternate", "UTImportedTypeDeclarations"]] as const) {
      const info = macInfo(name);
      expect(info.CFBundleDocumentTypes).toEqual([{ CFBundleTypeName: "AMC case file", CFBundleTypeRole: "Viewer", LSHandlerRank: rank, LSItemContentTypes: [type] }]);
      expect(info[key]).toEqual([{ UTTypeConformsTo: ["public.data"], UTTypeDescription: "AMC case file", UTTypeIdentifier: type,
        UTTypeTagSpecification: { "public.filename-extension": ["amcaudit"] } }]);
    }
    expect(read("scripts/package-desktop-installers.mjs")).toContain('const studioMacOwnsCaseFiles = studioMacBundleId === "co.agentmaturity.studio";');
  });

  test.skipIf(process.platform !== "darwin")("the Services menu offers marked text to the app by its own name", () => {
    for (const name of ["AMC", "AMC Preview"]) expect(macInfo(name).NSServices).toEqual([
      { NSMenuItem: { default: `Ask ${name}` }, NSMessage: "askAMC", NSPortName: name, NSSendTypes: ["NSStringPboardType", "public.utf8-plain-text"] }
    ]);
    expect(read("scripts/desktop/StudioQuickAsk.h")).toContain("- (void)askAMC:(NSPasteboard *)board userData:(NSString *)data error:(NSString **)error {");
  });

  test("desktop package script creates macOS and Windows Studio app launchers", () => {
    const script = desktopSources();

    expect(script).toContain("writeMacStudioApp");
    expect(script).toContain("AMC.app");
    expect(script).toContain("CFBundleIdentifier");
    expect(script).toContain("co.agentmaturity.studio");
    expect(script).toContain("NSAllowsLocalNetworking");
    expect(script).toContain("writeMacLauncherExecutable");
    expect(script).toContain("studioMacBrowserOpenCommand");
    expect(script).toContain("const macRuntime = writeMacLauncherExecutable");
    expect(script).toContain("runtime: macRuntime");
    expect(script).toContain('run("codesign"');
    expect(script).toContain("launch-studio.sh");
    expect(script).toContain("WebKit/WebKit.h");
    expect(script).toContain("WKWebView");
    expect(script).toContain("native-webkit");
    // The app shows the launcher's own reason (AMC_ERROR) with Retry and Show Logs, not a fixed "not ready yet".
    expect(script).toContain("int status = task.terminationStatus;");
    expect(script).toContain("if (status != 0 || url == nil)");
    expect(script).toContain('out[@"AMC_ERROR"] ?: [NSString stringWithFormat:@"AMC could not start. Details are in %@.", [self logPath]]');
    expect(script).not.toContain("AMC Studio is not ready yet");
    expect(script).toContain("/opt/homebrew/bin:/usr/local/bin");
    expect(script).toContain("PACKAGE_DIGEST");
    expect(script).toContain("PACKAGE_SHA256");
    expect(script).toContain("AMC package checksum mismatch");
    expect(script).toContain("Get-FileHash");
    expect(script).toContain('ACTUAL_PACKAGE_DIGEST=$(sha256_of "$PACKAGE")');
    expect(script).toContain('if [ "$ACTUAL_PACKAGE_DIGEST" != "$PACKAGE_DIGEST" ]');
    expect(script).toContain("$ActualPackageDigest = (Get-FileHash -LiteralPath $Package -Algorithm SHA256).Hash.ToLowerInvariant()");
    expect(script).toContain('if ($ActualPackageDigest -ne $PackageDigest.ToLowerInvariant())');
    expect(script).toContain("npm install --prefix");
    expect(script).toContain("node_modules/.bin/amc");
    expect(script).toContain(String.raw`node_modules\.bin\amc.cmd`);
    expect(script).toContain("studio-workspace");
    expect(script).toContain('cd "$WORKSPACE_DIR"');
    expect(script).toContain("Push-Location -LiteralPath $WorkspaceDir");
    expect(script).toContain('run_limited "$START_LIMIT" in_dir "$DIR" "$AMC_BIN" up --no-open "$@"');
    expect(script).toContain('start_studio "$DEMO_DIR" --demo');
    expect(script).toContain('Start-Studio $DemoDir @("--demo")');
    expect(script).toContain('Stop-Launcher "AMC could not start. Details are in $LogFile."');
    expect(script).not.toContain('up --demo --no-open >>"$LOG_FILE" 2>&1 || true');
    expect(script).not.toContain("open \\\"http://127.0.0.1:3212/w/demo/console/\\\"");
    expect(script).toContain("writeWindowsStudioApp");
    // Both launchers open the chat through the helper, so it lies beside them in the package and the release check looks for it.
    expect(script.match(/"startLink\.mjs"\), join\(targetDir, "startLink\.mjs"\)/g)).toHaveLength(2);
    expect(read("scripts/verify-desktop-installers.mjs").match(/`\$\{base\}\/startLink\.mjs`/g)).toHaveLength(2);
    expect(script).toContain("Open AMC.cmd");
    // The launchers open the console on the port Studio bound (state.json apiPort), not an assumed 3212.
    expect(script).not.toContain("http://127.0.0.1:3212/");
    expect(script).toContain('$Url = "http://127.0.0.1:$(Get-StudioPort $DemoDir $env:AMC_HOST_PORT)/w/demo/console/"');
    expect(script).toContain('(Get-Content -LiteralPath (Join-Path $Dir ".amc\\studio\\state.json") -Raw | ConvertFrom-Json).apiPort');
    expect(script).toContain("task.standardOutput = pipe;");
    // Only a loopback console URL the launcher printed is loaded.
    expect(script).toContain('@"http://127[.]0[.]0[.]1:[0-9]{1,5}/(w/demo/)?console/"');
    expect(script).toContain("sed -n 's/^AMC_STUDIO_URL=//p'");
    expect(script).toContain("appLaunchers");
  });

  // No PowerShell host runs in CI, so these pin the generated Windows text.
  test("Windows launchers survive Windows PowerShell 5.1, the default execution policy and bracketed folders", () => {
    const script = desktopSources();

    // Redirected native stderr (npm warnings) must not become a terminating error under "Stop".
    const lines = script.split("\n").map((line) => line.trim());
    const nativeCalls = lines.flatMap((line, index) => (line.endsWith("*>> $LogFile") ? [index] : []));
    // amc down is the one native call left with redirected output; npm and amc up run through Invoke-Limited.
    expect(nativeCalls).toHaveLength(1);
    for (const index of nativeCalls) {
      expect(lines[index - 1]).toBe('$ErrorActionPreference = "Continue"');
      expect(lines.slice(index + 1, index + 3)).toContain('$ErrorActionPreference = "Stop"');
    }
    expect(script).toContain('powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0${ps1Name}" %*\\r\\nif errorlevel 1 (pause & exit /b 1)');
    expect(script).toContain('return platform.kind === "windows" ? ".\\\\install.cmd" : "sh ./install.sh";');
    expect(script).toContain('`& ".\\\\${studioWindowsCmdName}"`');
    expect(script).toContain("Get-FileHash -Algorithm SHA256 -LiteralPath $Package");
    expect(script).toContain("Test-Path -LiteralPath $DigestFile");
    expect(script).toContain("Set-Content -LiteralPath $DigestFile");
    expect(script).not.toMatch(/(?:Test-Path|Get-Content|Set-Content|Get-FileHash)(?: -Algorithm SHA256)? (?:-Path )?\$(?:Package|DigestFile|AmcBin)\b/);
    expect(script).toContain("Wait-Process -Id $DaemonPid -Timeout 15");
    expect(script).toContain('process.platform === "win32" && command === "npm"');
  });

  test("macOS app has the menus and keys of a Mac app, and a Quit button while AMC starts", () => {
    const script = desktopSources();

    for (const item of ["terminate:", "undo:", "redo:", "cut:", "copy:", "paste:", "selectAll:"]) {
      expect(script).toContain(`@selector(${item})`);
    }
    expect(script).toContain("NSApp.mainMenu = [self mainMenu];");
    for (const item of ["reload:", "openInBrowser:", "switchWorkspace:", "stopStudio:", "showLogs:", "showAbout:", "openPage:", "pageBack:", "pageForward:", "resizePage:",
      "toggleFullScreen:", "hide:", "hideOtherApplications:", "unhideAllApplications:"]) {
      expect(script).toContain(`@selector(${item})`);
    }
    expect(script).toContain('[self addChoice:@"Keep on Top" name:@"window.on-top" value:@"on" to:windowMenu]');
    expect(script).toContain('[self addItem:@"Reload" action:@selector(reload:) key:@"r" to:viewMenu];');
    expect(script).toContain('[self addPage:@"chat?chat=new" title:@"New Chat" key:@"n" to:fileMenu];');
    expect(script).toContain('[self addPage:@"settings" title:@"Settings…" key:@"," to:appMenu];');
    expect(script).toContain("- (NSApplicationTerminateReply)applicationShouldTerminate:");
    // S-14: Window and Help menus; Quit stays on screen during a start; quitting then stops the launcher run.
    for (const item of ["performMiniaturize:", "performZoom:", "arrangeInFront:", "openHelp:"]) {
      expect(script).toContain(`@selector(${item})`);
    }
    expect(script).toContain("[NSApp setWindowsMenu:windowMenu];");
    expect(script).toContain("[NSApp setHelpMenu:helpMenu];");
    expect(script).toContain('NSButton *quit = [NSButton buttonWithTitle:@"Quit" target:NSApp action:@selector(terminate:)];');
    expect(script).toContain("[starting terminate];");
  });

  test("desktop verifier checks app launcher files inside platform archives", () => {
    const verifier = read("scripts/verify-desktop-installers.mjs");

    expect(verifier).toContain("AMC.app/Contents/Info.plist");
    expect(verifier).toContain("AMC.app/Contents/MacOS/AMC");
    expect(verifier).toContain("AMC.app/Contents/Resources/launch-studio.sh");
    expect(verifier).toContain("Open AMC.ps1");
    expect(verifier).toContain("Open AMC.cmd");
    expect(verifier).toContain("appLaunchers");
    expect(verifier).toContain("nested npm tarball hash mismatch");
    expect(verifier).toContain("installer does not pin the nested npm tarball hash");
    expect(verifier).toContain("${appResources}/agent-maturity-compass-${manifest.packageVersion}.tgz");
    expect(verifier).toContain("[`${base}/Open AMC.ps1`]");
    expect(verifier).toContain("does not pin the nested npm tarball hash`);");
    // An upgrade stops the previous Studio only when that pid's command line is the Studio daemon (round 2).
    expect(verifier).toMatch(/if \(!launcher\.includes\("_studio-daemon"\)\)/);
    const packager = desktopSources();
    expect(packager).toContain("grep -q '_studio-daemon'");
    expect(packager).toContain('$CommandLine.Contains("_studio-daemon")');
  });

  test("Studio dashboard leads to Home in the console", () => {
    const dashboard = read("src/console/pages/dashboard.html");
    const home = read("src/console/pages/home.html");
    const styles = read("src/console/assets/styles.css");
    const app = read("src/console/assets/app.js");

    expect(dashboard).toContain('<link rel="manifest" href="./assets/manifest.json" />');
    expect(dashboard).toContain('<meta http-equiv="refresh" content="0;url=./home" />');
    expect(dashboard).toContain('data-page="home"');
    expect(dashboard).toContain('<a href="./home">Open Home</a>');
    expect(dashboard).not.toContain("<style>body{font-family:system-ui");
    expect(home).toContain("<title>Home · AMC</title>");
    // studio-ui redesign: two themes; the dark theme keeps the brand green, the older names are aliases of the new tokens.
    expect(styles).toContain("--accent: var(--compass-dark-accent)");
    expect(styles).toContain("--bg-terminal: var(--surface-2)");
    expect(styles).toContain(".studio-desktop-note");
    expect(styles).toContain(".topbar");
    expect(styles).toContain(".quick-action-grid");
    expect(styles).toContain(".mobile-nav-toggle");
    expect(styles).toContain("nav.mobile-nav-open a");
    expect(app).toContain("Desktop app");
    expect(app).toContain("native WebKit");
    expect(app).toContain("WebView2");
    expect(app).not.toContain("Windows still launches");
    expect(app).not.toContain("Ship proof_");
    expect(app).not.toContain('<span class="pill ok">local demo session</span>');
    expect(app).toContain("Test, Score, Tune and Deploy");
    expect(app).toMatch(/<!-- amc:count:assurancePacksRegistered -->[\d,]+<!-- \/amc:count --> registered assurance packs/);
    const commandCount = [...read("docs/CLI_COMMAND_INVENTORY.md").matchAll(/^\| `amc /gm)].length;
    expect(commandCount).toBeGreaterThan(0);
    expect(app).toContain(`${commandCount.toLocaleString("en-US")} CLI paths`);
    expect(app).toContain("workspace-authenticated trust boundary");
    expect(app).toContain("mutable local data");
    expect(app).toContain("status.policyCommitted");
    expect(app).toContain("status.mirrorExists");
    expect(app).toContain("const launchCommand = demoMode");
    // LIVE-UX-02: the phone menu toggle lives in the shared shell, which reaches pages that do not load app.js.
    const shell = read("src/console/assets/shell.js");
    // studio-ui redesign: on a phone the toggle is the tab bar's "More" (it reads "Close" while the sheet is open).
    expect(shell).toContain('<span class="nav-label">${open ? "Close" : "More"}</span>');
    expect(shell).toContain('nav.classList.toggle("mobile-nav-open"');
    const worker = read("src/console/assets/sw.js");
    expect(worker).toMatch(/const CACHE_NAME = "amc-console-v[1-9]\d*";/);
    const staticAssets = worker.match(/function staticAssets\(\) \{([\s\S]*?)\n\}/)?.[1];
    for (const asset of ["native-tasks", "assets/nativeTasks.js", "assets/nativeTasksView.js", "assets/nativeTasks.css"]) {
      expect(staticAssets).toContain(`assetPath("${asset}")`);
    }
    expect(worker).toContain("self.skipWaiting()");
    expect(worker).toContain('req.mode === "navigate"');
  });

  test("CLI format uses the same public website green and tagline", () => {
    const brand = read("src/brand/visualIdentity.ts");
    const cliFormat = read("src/cliFormat.ts");

    expect(brand).toContain('accent: "#4AEF79"');
    expect(brand).toContain("Evidence over claims.");
    expect(cliFormat).toContain("AMC_VISUAL_IDENTITY");
    expect(cliFormat).toContain("AMC_VISUAL_IDENTITY.colors.accent");
    expect(cliFormat).not.toContain("#00ff41");
  });

  test("desktop docs describe real launcher boundaries without claiming a bundled browser runtime", () => {
    const desktopDocs = read("docs/DESKTOP_PACKAGES.md");
    const installDocs = read("docs/INSTALL.md");
    const readme = read("README.md");
    const website = read("website/index.html");

    for (const content of [desktopDocs, installDocs, readme, website]) {
      expect(content).toContain("AMC");
      expect(content).not.toContain("Agent Maturity Compass Studio");
      expect(content).toContain("macOS");
      expect(content).toContain("Windows");
    }
    expect(desktopDocs).toContain("launcher app");
    expect(desktopDocs).toContain("version-pinned per-user runtime");
    expect(desktopDocs).toContain("native WebKit");
    expect(desktopDocs).toContain("does not bundle Electron");
    expect(desktopDocs).toContain("opens the same local Studio console");
    expect(readme).toContain("version-pinned per-user runtime");
    expect(website).toContain("native WebKit");
    expect(website).toContain("macOS and Windows launcher apps");
  });
});
