# AMC Desktop Packages

## Starting from a terminal

[Install the source build](INSTALL.md#option-b-from-github-development) for the current terminal commands.
Type `amc up` in an empty folder. It prints a link that opens Chat in the browser on this computer.
The private link works once. Type `amc account` to make the first account and `amc down` to close AMC.
The packaged launchers below manage their own folders. Check the folder before looking for a record.

## Select your desktop

For Windows 10 or 11, follow [Try AMC Preview on Windows](WINDOWS_PREVIEW.md). Choose the file for your processor. Both private builds still need native Windows acceptance. The [connection guide](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md) explains which options use an existing sign-in, a key or a local model.

## Try a local Apple Silicon preview

If you received **AMC Preview.app** directly from a local build you trust, open it to start a chat. The preview includes Node.js and the installed AMC package. Setup works without a terminal, an npm download or an AI account. This build has a local ad hoc signature. It has not been notarized by Apple.

To ask a question without an account, [start in Chat](START_HERE.md#first-recorded-action). For the guided task below, choose **Keep my work**, then **Make an account**. Have an authenticator app ready. When **Protect your workspace** appears, scan the QR code or enter the setup key from **Can’t scan? Enter a setup key**. Enter the six digits, choose **Continue** and save your recovery codes somewhere private. Check **I saved my codes somewhere safe** and choose **Open my workspace**. Keep your setup key and recovery codes out of chats, shared drives and screenshots. You can [follow a worked example](A4_FORGE.md#try-one-task-before-asking-for-approval).

1. On **Home**, open **More** and choose **Try a guided example**. Pick a field and choose **Use this example**. Edit the job and limits, then choose **Save and choose a model**.
2. Choose **Built into this Mac app** if available to get an AI reply without an AI account. Or use **Sample reply** to see a copy of your input and check what AMC records. For your own model, pick a [supported connection](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md). Keep real customer data out of this preview.
3. Choose **Review this run**. Check the text and destination before sending it. For the sample, choose **Run sample**. Review the result against your success check.
4. If **Signature checked**, **Complete reply recorded** and **One turn with no tools** have ticks, choose **Save evidence**. Save the check code separately. To check the words later, choose **Save reply as text**. To check on another computer, choose **Download offline checker**.
5. Once the files have finished saving, return to the first page of the guided example and choose **Check a saved file**. Pick the evidence file, paste the code and choose **Check the file**. The file stays on this Mac. If you saved the reply, open **Check a reply file** after the checker confirms the signature.

The first setup trusts the new workspace recorder. Open the **Studio** menu and choose **Show Recorder Fingerprint** to see its identity. Keep a copy outside this Mac. In **Check a saved file**, you can open **Compare a workspace recorder** and paste those 64 characters. It checks which recorder the signer named. You still need the complete run check code from a trusted source. A signed record can show changes to a run. It cannot establish whether an answer is correct or a deployment is safe. The recorder and signing keys are on the same computer, so protect the Mac, its Keychain and your backups.

AMC checks your signed settings before opening the workspace for normal use, even if Studio is running. If the check fails, quit and reopen the app. If the warning returns, keep the workspace intact and restore its signed settings from a trusted backup. The preview only opens on this Mac.

If AMC finds a signed catalog change that needs review, it can open a local review page first. Normal settings checks, agent runs and network services for agents stay paused. Review the change with the other owners and restart Studio before returning to work. This also applies to Windows.

### Run one draft on this Mac

Some builds include Qwen3 4B. Choose **Review this run** and then **Run on this Mac**. It can take a moment to load. AMC runs one text example with a reply limit of 1,024 tokens. It gives the model no tools. The engine accepts the request over a private socket, then closes. The run stays in the workspace. A failed local request does not switch to a cloud service. If memory is tight, choose a shorter example or use the sample reply.

This small model can miss facts, change figures or invent instructions. Compare its answer with the source before using it. The check code protects the exported run summary. Keep the original input and reply separately if you need to review the exact words later.

This app uses `~/Library/Application Support/Agent Maturity Compass Preview` with its own home, checkpoints, workspace and log. Your login keychain holds `amc-vault` and `amc-monitor` entries for the workspace. Making an account adds `amc-console`. The preview uses local ports 33230–33232, 34193 and 39464. If a port is busy, close the conflicting program. If a recorder check fails, unlock the original Keychain and restore the matching workspace from a trusted backup. The preview will not replace a saved recorder or reset a changed password on sign-in.

To compare two inputs, follow [Review two drafts together](A4_FORGE.md#review-two-drafts-together). Each request runs separately. With Codex, the confirmation sends two examples on your ChatGPT plan. A pair can need more memory than one request. You can read and copy both replies without Git.

To keep everything for one draft, choose **Save with reply** and keep its code separate. This private file includes the signed record, reply and any text checks. The reply and checks can reveal details of your input. **Save evidence** on its own leaves that text out. [How to open a private file and check the reply](A4_FORGE.md#save-a-reply-and-its-evidence-together).

### Save files

Every page of AMC can ask you for files in the Mac app: a picture or a document for a chat, a saved case for **Check a file**. AMC opens the usual file window of the Mac. The page gets only the files that you choose there, and never a whole folder.

The app saves files ending in `.csv`, `.txt`, `.json`, `.jsonl`, `.md`, `.docx`, `.pdf`, `.yaml`, `.yml`, `.zip` or `.amcaudit`. Names can have letters of every language, such as `Größe.md`. AMC keeps files that exist. For any other file the app says that it did not save it and offers **Open in Browser**. The offline checker has its own fixed HTML download. Inspect exports before sharing or opening them.

### Build and verify the local preview

On an Apple Silicon Mac, run `pnpm run build` and `pnpm run check:pack-contents`. Use `npm pack --ignore-scripts --pack-destination "$pack"` in the checkout with an empty pack directory. This deliberately skips the separate publication gate. Keep temporary directories outside any checkout. Run `node scripts/packed-install-check.mjs --no-build --keep --tarball "$archive"` with the full tarball path. Use the kept `consumer` directory only after all required checks pass.

Set `AMC_PREVIEW_CONSUMER` to that directory, `AMC_DESKTOP_NPM_TARBALL` to the same archive, `AMC_PREVIEW_NODE` to the matching official Node.js distribution including `bin/node` and `LICENSE`, and `AMC_DESKTOP_PACKAGE_OUT` to a new directory name with an existing parent. Run `AMC_BUILD_MAC_PREVIEW=1 node scripts/package-desktop-installers.mjs`. Check the component inventory in `Contents/Resources/runtime/components.json`.

To include the local model, set `AMC_PREVIEW_INFERENCE` to a directory containing the following three files before packaging. The script verifies their SHA-256 values and includes licenses in `Contents/Resources/inference`. The app will not download these on first use.

- `server.tgz` is the macOS arm64 archive from [llama.cpp b13171](https://github.com/ggml-org/llama.cpp/releases/tag/b13171), under the MIT license.
- `Qwen3-4B-Instruct-2507-Q4_K_M.gguf` is the [quantized model at revision a06e946b](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/tree/a06e946bb6b655725eafa393f4a9745d460374c9).
- `QWEN-LICENSE` is the Apache 2.0 [model license](https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507/blob/main/LICENSE). Review the license notices before redistribution.

The optional `AMC_PREVIEW_TEST_APP="/path/to/AMC Preview.app" pnpm exec vitest run tests/desktopPreview.test.ts` exercises the bundled launcher, local console and real signing stack with a disposable home and simulated Keychain. Add `AMC_PREVIEW_TRY_BUNDLED=1` to run an example with the included model and `AMC_PREVIEW_WEBKIT=1` for Playwright WebKit. Separately test the real macOS permission dialogs, window and save panel before distribution.

## Try a local Windows preview

For the unsigned x64 and ARM64 test builds, see [Try AMC Preview on Windows](WINDOWS_PREVIEW.md). They include their own runtime and open the workspace inside AMC using Microsoft Edge WebView2. The Windows preview uses a separate workspace and a Windows account to protect the recorder and vault. It does not include a model.

## Portable installers

AMC can produce portable installer archives for macOS, Linux, and Windows from the local repository build. Each archive includes an `AMC` launcher app so people can start the local Studio console without typing CLI commands.

```bash
npm run package:desktop
npm run package:desktop:verify
```

The command writes:

- `dist/installers/archives/amc-<version>-macos-universal.tar.gz`
- `dist/installers/archives/amc-<version>-linux-x64.tar.gz` (Linux x64 and arm64: the archive is architecture-neutral, so the `linux-x64` name covers both)
- `dist/installers/archives/amc-<version>-windows-x64.zip`
- `dist/installers/manifest.json`

Each archive contains the AMC npm tarball built from this repository, a platform installer, a README, and a legal notice.

Each archive also contains a Studio launcher:

- macOS: `AMC.app`
- Windows: `Open AMC.cmd`, `Open AMC.ps1`, `startLink.mjs` (it opens the chat) and `amc-studio.ico` (the icon of the Start menu shortcut the launcher makes)
- Linux: `amc-studio.sh` (the launcher), `launch-studio.sh` (the steps it runs, shared with the macOS app), `startLink.mjs` (it opens the chat) and `icons/hicolor/{48x48,128x128,256x256,512x512}/apps/agent-maturity-compass-studio.png`

Each launcher app verifies the included tarball digest, installs that exact AMC package into a version-pinned per-user runtime, and runs its private `amc` executable. It never falls back to an older global `amc` install. Studio binds only to loopback, on the app's own ports (below), and every launcher starts your own workspace by default, with A4 Forge on (it is on by default; only `AMC_A4_PREVIEW=0` turns it off) and the console's home page first.

The native macOS build renders AMC in a native WebKit window. It needs macOS 13.3 or later, because the pages use features that came with Safari 16.4 and the window has the web engine of its macOS. On an older Mac, macOS or the app itself says which version is needed, and nothing is installed. Each of the Windows and Linux launchers, and the macOS cross-build fallback, opens the same local Studio console in the system browser. The launcher app does not bundle Electron, Chromium, WebKit content, or another browser runtime.

**Node.js.** One rule everywhere: Node.js 20 or newer (`engines.node` in package.json; the launchers read it from there when they are built). Every launcher, and `install.sh` and `install.ps1`, says which `node` it picked, and refuses an older one with a message that names the version and the path it found.

**Time limits.** A first launch downloads AMC's dependencies from the npm registry. npm gets 30 seconds per request and two retries, and the whole install at most 15 minutes; starting Studio gets 5 minutes. When a limit passes, the launcher stops npm or `amc up` with every process under it and says what happened and what to do next. Stopping the launcher (quitting the app or pressing Ctrl+C in a terminal) stops what it started, including a Studio it was still starting.

## The macOS app

### First launch

1. AMC creates your workspace in `~/Library/Application Support/Agent Maturity Compass/workspace` and opens Chat. Anyone using this Mac login shares that chat identity.
2. The window shows each stage as it starts. The version that installs with npm needs internet access and allows up to 15 minutes for the install. You can quit while it works.
3. In the **Studio** menu, choose **Keep my work**, then **Make an account** for owner access. Scan the code with your authenticator, enter the six digits and save the recovery codes. On later visits enter a fresh code to open Home.

Studio > Try the Demo switches to the view-only sample workspace. Studio > Open My Workspace returns to your private workspace. Only one runs at a time.

### Work in a folder of your own

Choose **File**, then **Open Folder** (Command-O), and pick the folder of your project. The chats and records are then those of this folder. With an owner account the agents can read and change its files, within the rules you set. The window names the folder.

- **Open Recent** lists the last five folders. **My Workspace** takes you back. **Show Folder in Finder** shows where you are. The app opens the same folder at the next start.
- AMC keeps the records inside the folder, in `.amc`, and asks before it makes one. Only your user account can open `.amc`. The folder and your files keep their rights, and what an agent makes gets the usual ones.
- Does the folder bring an `.amc` that this Mac did not make? AMC asks before it opens it. If somebody else gave you the folder, do not open it there. AMC refuses an `.amc` with links in it.
- Keep the name and the place of the folder. The passphrase and the account belong to its path. If you renamed or moved it, give it its old name and place, and open it again. Is the `.amc` of a folder with an account gone? Put it back, or give the folder another name to start again.
- Each folder has its own chats, people and rules. An account counts for one folder. To let agents work in a second one, choose **Keep my work** there too.
- One AMC runs in the app at a time. If an agent is working, or AMC could not check, it asks before it stops. The same question comes before the demo. An AMC that you started in a terminal goes on when the app leaves its folder. An update of the app stops it when it runs from the files of the app.
- AMC refuses your whole home folder, the top of a disk, its own folders, a folder of somebody else and one where it cannot write.
- When AMC starts in a folder, it asks your own shell once where your programs are (its `PATH`), and waits five seconds at most. It uses nothing else that the shell prints. So an agent finds the programs that you find in a terminal. The Node.js that your home folder uses runs AMC in every folder.
- Did you set up the folder in a terminal yourself? The app may not know its passphrase yet. Then it shows one line for the terminal. Say yes to both questions there, and click **Retry**. An owner account made in a terminal signs in on the page with its own password.

Instructions, programs and tool programs that a folder brings along stay off until you trust the folder. AMC Preview always works in a folder of its own.

### How the app signs you in

- The launcher generates a vault passphrase and writes it to the macOS Keychain entry that `amc up` already reads (service `amc-vault`, one account per workspace). It reaches `security` on stdin and `amc` in its environment; it is never shown, written to a file, or passed as a command argument.
- Before you make an account, AMC uses a one-time link to open a limited chat on this computer. Never share that link.
- When you confirm **Make an account**, AMC creates the owner account with `amc user init --username <you> --password-file /dev/stdin`, using a generated password that it keeps in the Keychain (service `amc-console`). Look it up in Keychain Access if you want to sign in from a browser.
- If the console refuses the password, the launcher leaves the account and Keychain unchanged. Open Keychain Access and update `amc-console` for that workspace with the current password, then click **Retry**.
- After setup, each launch sends the owner password from Keychain to the local sign-in endpoint through the launcher. WebKit receives a temporary cookie for the authenticator step. During account creation, the local launcher can authorize initial pairing without displaying the setup credential. Pairing still requires a valid code. Only the local Studio address opens inside the app. When you click a web link to another site, it opens in the default browser.

See [Protect an owner account](CONSOLE.md#protect-an-owner-account) for manual pairing and recovery. Never send the QR image, setup key or recovery codes to support.

Forgot the password? You need it only to sign in from a browser: it stands in Keychain Access under `amc-console`. If that entry is gone or wrong, set a new password with one of your saved recovery codes. Then write the same password into `amc-console` and click **Retry**:

```bash
# macOS
cd ~/"Library/Application Support/Agent Maturity Compass/workspace" && ../runtime/node_modules/.bin/amc user password <you> --spare-code
```

[Forgot your password?](CONSOLE.md#forgot-your-password) says what this changes and what to do without a code.

### Menus, quitting and errors

- **AMC** menu: About, which shows the version, the Node.js in use, the runtime folder, the workspace folder, the launcher log and the console account; Settings (Command-comma); [This Mac](#how-the-app-starts-stops-and-stays-awake); [Notices](#notices); Services; Hide (Command-H) and Quit (Command-Q).
- **File**: New Chat (Command-N), [New Window](#work-in-more-windows) (Shift-Command-N), Open Folder (Command-O), Open Recent, My Workspace, Show Folder in Finder, [Check a File](#check-a-case-file), Print (Command-P) and Close Window (Command-W). **View**: Back (Command-[) and Forward (Command-]), Reload (Command-R), Bigger, Smaller and Actual Size (Command with plus, minus and 0), and full screen (Control-Command-F). AMC keeps the size of the page, from 75 to 200 percent, on this Mac.
- **Studio**: Open in Browser (Shift-Command-O), Keep my work, Try the Demo or Open My Workspace, Stop AMC, Show Logs. **Window**: Minimize (Command-M), Zoom, Keep on Top, Bring All to Front. **Help**: AMC Help (opens https://agentmaturity.co/docs/), Use amc in the Terminal and Show Logs.
- Items that need a page of your workspace are grey while AMC starts and in the demo. A right click on the Dock icon offers New Chat, What Needs You and, with an owner account, Stop Every Agent.
- **Print** under an answer and Command-P open the print window of the Mac, where you can also save a PDF. When a page asks "Are you sure?" or warns you, the question stands in the window of AMC. A frame inside a page cannot ask.
- Quitting leaves a server that was already running open. Choose **Stop AMC** in the **Studio** menu to stop it. If the app started the server, you can stop it on quit or keep it running. **Do not ask again** saves that choice. AMC asks again before stopping if the latest check found work in progress or could not tell. In either case, keeping it running is the default. Quitting during startup cancels the launch.
- Closing the window leaves AMC open. Use the needle in the menu bar or the Dock icon to reopen it. The number counts decisions you can make. AMC checks every 30 seconds while the workspace is open. A missing number can also mean AMC could not check. The menu shows work in progress and lets an owner stop new work across the workspace after giving a reason. Work already sent may finish. After that **See what stopped** opens the page that says who stopped it and why. An owner opens work again there. Without an account the menu says whether your AI is answering, and the stop is grey.
- If startup fails, follow the action on screen. **Show Logs** opens `~/Library/Logs/Agent Maturity Compass/studio-launcher.log` in the standard app. **Save a Report** writes one text file for somebody who helps you. It has the versions of AMC, macOS and Node.js, the kind of Mac, the problem and the last 400 lines of the log. AMC takes out links that sign in, passwords and keys, and it sends the file to nobody. Read the report before you send it. It holds names of folders.
- **Help**, **Use amc in the Terminal** shows two lines to copy. Paste them into the Terminal, and the `amc` of the app works there, in the folder that is open in the app. They count for that Terminal window only. AMC Preview does not have this.
- After an update to a new AMC version, the app clears its cached scripts and service workers before the first load, so an old cached console cannot run under the new one. Local storage stays. AMC clears the previous sign-in before opening a workspace.

### Work in more windows

**File**, **New Window** (Shift-Command-N) opens another window with a new chat, up to eight more. Hold Command and press a link, or a chat in the list: it opens in a new window. So two chats can answer at the same time, or a chat stands next to **Approvals**. A window of AMC is at least 1024 points wide, so on a small screen they lie on top of each other. All windows share one sign-in and one workspace.

**New Chat**, **Back**, **Bigger**, **Print**, **Reload** and **Open in Browser** mean the window in front. The size of the page and **Keep on Top** hold for every window. The red line that says that everything is stopped stands in the first window.

The other windows close when AMC stops or starts again, and when you open the demo, another folder or an account. Your chats stay. Words that you did not send yet in one of these windows are gone. A page of somebody else still opens in your browser.

### How the app starts, stops and stays awake

Open the **AMC** menu, then **This Mac**. With an account the same choices stand on the settings page of the app under **This computer**. With **Simple** you see the first two there, with **Pro** all of them. The app keeps them for you on this Mac, also when another person signs in to AMC.

- **Start AMC with This Mac** is off. When you turn it on, AMC opens when you sign in to the Mac. macOS shows it in **System Settings**, **General**, **Login Items**, and you can take it away there too. macOS may ask you to allow it. AMC has to be in your Applications folder for this.
- **When I quit:** ask you, always stop AMC, or always keep it running without its window. AMC still asks before it stops an agent at work. If you once chose "Do not ask again", you change that here.
- **Keep This Mac Awake While an Agent Works** is off. When you turn it on, the Mac does not go to sleep while the app is open and an agent works, also while the agent waits for your yes. An agent that only sends its records to AMC does not count, and AMC looks at five agents at most. After you quit the app, nothing keeps the Mac awake. The menu bar then says "Keeping this Mac awake". The Mac still sleeps when you close the lid.
- **Show AMC in the Menu Bar** is on. When you turn it off, the number on the Dock icon still tells you what waits for you.

### Notices

Start a long task, go to another program, and let the Mac tell you when AMC has something for you. Open the **AMC** menu, then **Notices**. Nothing is on until you choose it, and macOS asks you once whether AMC may send notices.

With an account, the app follows your choices under **Settings**, **Sounds and messages**, together with the sound, the quiet hours and the news during long work. A line of the menu then opens that page. Press **Allow** there once, so that macOS lets AMC send notices.

- **When an answer is ready:** never, only while you are away from AMC, or always. AMC leaves out the chat that you have open in front of you. If your AI breaks off, the notice says that. A chat that you stopped yourself gives no notice. Chats with Codex give no notice yet, and AMC watches the chats of five agents at most.
- **Tell Me When an Agent Needs Me** is for people with an account. It says that an agent asks you something and how many minutes are left. You say yes or no on the page. The notice has no button for it.
- **Show the Name of the Chat** is off. macOS keeps the text of notices, so a notice shows only the name that you gave a chat, or the name of the agent that asks. A chat without a name is "A chat". The words of a chat never stand in a notice.

Press a notice to open the chat or **Approvals**. Three or more new things come as one notice. While an agent works, AMC looks every 5 seconds, also when the window is closed. It tells you nothing about the demo or about what happened while the app was closed. With an account, AMC signs you out after eight hours. If that happens while an answer is being written, one notice asks you to sign in again. If macOS refuses, allow AMC in **System Settings**, **Notifications**, and choose it again.

### Ask from any program

- **A key:** choose one in the **AMC** menu, **This Mac**, **Quick Question Key**: Option-Space, Control-Option-Space or Shift-Option-Space. AMC has no key until you choose one. Press it in any program, type your question and press Return. Press the key again or Escape to close the field. Your words stay in it.
- **Marked text:** mark words in another program, then choose **Ask AMC** in its **Services** menu. If macOS does not show it, turn it on in **System Settings**, **Keyboard**, **Keyboard Shortcuts**, **Services**.

AMC opens a new chat and puts the words into its field, after anything that stands there already. It sends nothing. You see which AI gets the words, and you press Return yourself. AMC takes up to 5,000 characters this way. It leaves out signs that you cannot see, except where a script or a picture needs one. If another program uses the key already, AMC says so and keeps the key from before. macOS asks for no permission, because AMC hears only this one key.

### Check a case file

Somebody sent you a file that ends in `.amcaudit`? Double-click it, or drop it on the Dock icon of AMC. AMC opens its checker with this file in it. Type the check code that came another way, then choose **Check the file**. AMC says nothing about the file before that. The file stays where it is and goes nowhere.

**File**, **Check a File** does the same with the file window of the Mac. There you can also choose a saved run (`.json`). AMC checks one file at a time. When you are signed out, AMC asks you to sign in first and then opens the checker, within ten minutes. The demo checks no files. If another program opens your `.amcaudit` files, choose AMC in the Finder: **Get Info**, **Open with**, **Change All**.

### Links that open AMC

Put a link into a ticket, a note or a script. A click opens AMC at that place, and starts AMC first when it is closed:

| Link | Opens |
| --- | --- |
| `amc://chat/new` | A new chat |
| `amc://chat/new?text=Is%20it%20open%3F` | A new chat with these words in its field |
| `amc://chat/<number>` | One chat. Choose **Studio**, **Open in Browser**: the number stands after `chat=` in the address |
| `amc://chat/<agent>/<number>` | One chat of another agent. Its name stands after `agent=` in the address |
| `amc://approvals`, `amc://evidence`, `amc://settings` | That page |

Words from a link go in only after AMC showed you all of them and you pressed **Put Them In**. It says how many lines there are, and it makes long gaps between the words short. AMC sends nothing. A link can hold up to 5,000 characters. Write a space as `%20`.

A link opens your own workspace or the folder that is open. It cannot choose a folder, an AI or a rule, and it cannot say yes to anything. AMC refuses every other link with "AMC does not know this link." You see only what you may see: AMC asks you to sign in first when you are signed out. AMC Preview takes `amc-preview://` instead, so the two apps do not take each other's links.

### Ports

The app runs Studio on its own ports so a terminal `amc up` elsewhere keeps the defaults (3210 to 3212, 4173, 9464): the console on 127.0.0.1:3232, the gateway on 3230 and 3231, the dashboard on 4193 and metrics on 9484. The app opens the console on the port Studio actually bound. If one of these ports is taken, the window says by whom: another AMC Studio (told by its `_studio-daemon` process), or another program by its process name, and asks you to stop it, then click Retry. The Windows and Linux launchers use the same ports.

### Files

Launcher runtimes are stored under `~/Library/Application Support/Agent Maturity Compass/runtime` on macOS, `%LOCALAPPDATA%\Agent Maturity Compass\runtime` on Windows and `~/.local/share/agent-maturity-compass/runtime` on Linux (`$XDG_DATA_HOME` when set). Your workspace lives in the adjacent `workspace` folder and the demo in `studio-workspace`, so moving, replacing, or rebuilding an extracted app cannot corrupt them. The macOS app carries its own copy of the package tarball, so it keeps working after you move it, for example to `/Applications`. A package digest marker makes launcher upgrades deterministic: when the digest changes, the launcher stops the Studios the previous runtime started, installs the new package, and starts Studio again.

Stop Studio from Terminal with the launcher runtime's own `amc`:

```bash
# macOS
cd ~/"Library/Application Support/Agent Maturity Compass/workspace" && ../runtime/node_modules/.bin/amc down
```

```powershell
# Windows (Studio keeps running after you close the browser tab)
& ".\Open AMC.cmd" -Stop
```

```bash
# Linux
sh ./amc-studio.sh --stop
```

### Testing a build without touching your own data

The launcher files live in `scripts/desktop/`: `StudioApp.m` (the macOS window), `launch-studio.sh` (macOS and Linux), `amc-studio-linux.sh` and `studio-windows.ps1`. The packager fills their `__AMC_…__` values (package name, digest, Node.js rule, platform) through `scripts/desktop/files.mjs`, which the tests use too.

`AMC_DESKTOP_DEV_BUNDLE=1 npm run package:desktop` builds the app with the bundle identifier `co.agentmaturity.studio.dev`, so it has its own WebKit profile and keeps its data in `~/Library/Application Support/Agent Maturity Compass Dev`. The generated `launch-studio.sh` also accepts `AMC_STUDIO_SUPPORT_DIR` (all app data and the log move there) and the `AMC_*_PORT` variables, so it can be run headlessly: `launch-studio.sh info|workspace|account|demo|stop`. Use the app for **Keep my work**. The `account` step creates the owner after confirmation. Keep launcher output private because it can contain a one-time link or a sign-in cookie. `AMC_LAUNCHER_INSTALL_LIMIT` and `AMC_LAUNCHER_START_LIMIT` (seconds) shorten the time limits for a test.

## Windows and Linux launchers

Both are generated and unit-tested on macOS only; neither has been run on a real Windows or Linux machine yet.

Both check Node.js, install the runtime, start your own workspace on the app's ports and open a chat in your browser. A terminal `amc up` on 3210 to 3212 can run beside them. You need no password for the first chat, as in the Mac app.

- **Windows.** Double-click `Open AMC.cmd`. The runtime and your workspace are under `%LOCALAPPDATA%\Agent Maturity Compass`. The first run adds a Start menu shortcut, `AMC`, with `amc-studio.ico` as its icon (`-NoShortcut` skips it). A problem's message stays on screen until you press a key.
- **Linux.** Run `sh ./amc-studio.sh` in a terminal. The data is under `~/.local/share/agent-maturity-compass`. `sh ./amc-studio.sh --add-to-menu` adds AMC, with its icons, to your applications menu.

| What you want | Windows (PowerShell, in the folder) | Linux |
| --- | --- | --- |
| Open your chat | `& ".\Open AMC.cmd"` | `sh ./amc-studio.sh` |
| Make an account and keep your chats | `& ".\Open AMC.cmd" -Account` | `sh ./amc-studio.sh --account` |
| Start AMC with the computer | `& ".\Open AMC.cmd" -StartWithComputer` | `sh ./amc-studio.sh --start-with-computer` |
| Not start AMC with the computer | `& ".\Open AMC.cmd" -NotWithComputer` | `sh ./amc-studio.sh --not-with-computer` |
| Look at the demo, view only | `& ".\Open AMC.cmd" -Demo` | `sh ./amc-studio.sh --demo` |
| Stop AMC | `& ".\Open AMC.cmd" -Stop` | `sh ./amc-studio.sh --stop` |

- The launcher hands the chat to your browser with a link that works once, for ten minutes. The link stands in the terminal only when no browser opens. It is in no log.
- Some workspaces need a named owner, for example one with rules for regulated work or one behind a proxy. The launcher then asks for the owner's password in its window (`amc user init`) and opens the page for signing in.
- Starting with the computer is off until you choose it, and AMC must have been opened once. It then starts without a page and without a question, and it installs nothing. When you unpacked a newer AMC, or when AMC has to update how it keeps your records, it does not start by itself: open AMC, and it tells you. The log says why. On Windows it is a shortcut in your Startup folder. On Linux it is `~/.config/autostart/agent-maturity-compass-studio.desktop`.
- The shortcuts and menu entries run the launcher from the extracted folder, so keep the folder where it is. Each time you open AMC, the ones that are there change to the folder that you opened. On Linux the entry also names the folder of your Node.js. Open AMC once after you change your Node.js.

## Why the app does not carry its dependencies

A first launch needs the internet because npm downloads AMC's dependencies. Carrying them in the app was studied on 2026-11-17 (AMC 1.2.0): its 141 production packages take about 54 MB unpacked, and every licence is permissive (MIT, ISC, Apache-2.0, BSD-2-Clause, BSD-3-Clause, 0BSD, and two dual-licensed packages, `expand-template` (MIT or WTFPL) and `rc` (BSD-2-Clause, MIT or Apache-2.0)). They are still not bundled, because `better-sqlite3` is a native module built for one Node.js version and one processor: a bundle would have to carry a prebuilt binary for every Node.js major from 20 up on both arm64 and x64, fetched from GitHub when the package is built, and a newer Node.js on the user's Mac would still need the internet. Until AMC can ship those binaries, or a dependency-free database, the launcher limits the download and says plainly when it fails.

## User Install

macOS and Linux install:

```bash
tar -xzf amc-<version>-macos-universal.tar.gz
cd amc-<version>-macos-universal
sh ./install.sh
amc
```

Without root: when the global npm folder (`$(npm prefix -g)/lib/node_modules`) is not writable by your user, `install.sh` stops before npm runs and prints the rerun command. Install into a folder you own, then add its `bin` directory to PATH:

```bash
AMC_INSTALL_PREFIX="$HOME/.local" sh ./install.sh
export PATH="$HOME/.local/bin:$PATH"
```

`sudo sh ./install.sh` is the last resort: it runs the package postinstall and the native build as root.

macOS Studio app launch:

```bash
open "AMC.app"
```

The installer ends with the one next step: type `amc`, which opens your first chat (`amc --version && amc doctor` checks the machine first if you want).

The app is ad-hoc signed, not notarized. If macOS says it cannot verify the app, open System Settings > Privacy & Security and choose Open Anyway. If you checked the archive against the release's `SHA256SUMS`, you can instead clear the download quarantine in the extracted folder with `xattr -dr com.apple.quarantine "AMC.app"`.

Windows PowerShell:

```powershell
Expand-Archive .\amc-<version>-windows-x64.zip -DestinationPath .
cd .\amc-<version>-windows-x64
.\install.cmd
amc --version
amc doctor
```

`install.cmd` runs `install.ps1` with `-ExecutionPolicy Bypass`, because the default execution policy on Windows clients refuses to run `.ps1` files directly.

Platform status, from run receipts: macOS arm64 is qualified (`docs/PLATFORM_MATRIX.md`). The Linux archive was installed and run on `node:22-bookworm` (aarch64) on 2026-11-07, and through the hosted installer on `node:22-bookworm` and `node:22-bookworm-slim` (aarch64) on 2026-11-08, with no platform-matrix receipt. The Linux x64, macOS x64 and Windows x64 packages are built and checksum-verified by the release scripts, with no run receipt: no maintainer-run Windows receipt exists, and the CLI natively and Studio under WSL2 are both untested. The Linux archive's Studio launcher (`amc-studio.sh`) and the Windows Studio launcher have not been run on those systems.

Launch the Studio app by double-clicking `Open AMC.cmd`, or from PowerShell:

```powershell
& ".\Open AMC.cmd"
```

## Requirements

- Node.js 20 or newer, with npm (it comes with Node.js)
- Linux: the archive is architecture-neutral (npm tarball + sh installer). On arm64, or whenever prebuilt `better-sqlite3` binaries cannot be downloaded, npm builds the native module and needs `python3`, `make` and `g++`.

These packages intentionally install AMC from a local npm tarball, so they work before the public AMC registry package is available. npm still needs access to AMC's public runtime dependencies unless they are already present in the user's npm cache or installed by an enterprise package mirror.

## Legal And Source Safety

The desktop packages include AMC's own npm tarball, installer scripts, and lightweight launcher app scripts only. They do not include:

- competitor implementation code
- cloned GitHub repository source snapshots
- academic paper full text
- arXiv PDFs or extracted text
- Electron, Chromium, WebKit content, or a bundled browser runtime

Research artifacts may inform AMC-original implementation work, but copied source text or third-party code must not be placed into AMC packages unless a license review explicitly allows it.

The generated `manifest.json` records archive hashes and this legal posture for release review.

## Release Verification

Before publishing archives, run:

```bash
npm run package:desktop
npm run package:desktop:verify
```

The verifier checks archive hashes, required platform files, the macOS, Windows and Linux launcher files and icons, that every installer and Studio launcher pins the npm tarball digest, npm tarball contents, and the manifest legal posture.
