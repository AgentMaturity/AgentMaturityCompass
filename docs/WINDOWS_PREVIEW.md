# Try AMC Preview on Windows

This is a local test build for Windows 10 or 11. The two executables are unsigned. Only use a build you trust on a test PC with permission to run it. If Windows or your organization blocks the file, stop and ask your administrator. Keep security settings on. This preview is separate from the [Studio installer](DESKTOP_PACKAGES.md#portable-installers).

AMC opens your workspace in its own window. It uses the [Microsoft Edge WebView2 Evergreen Runtime](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution), which Microsoft supplies on Windows 11 and most Windows 10 PCs. If AMC asks for it, ask your IT team or use [Microsoft’s Evergreen installer](https://developer.microsoft.com/en-us/microsoft-edge/webview2/). Reopen AMC after installation.

## Get to your first result

1. In Windows, open **Settings → System → About**. Check **System type**. Open **AMC Preview Windows arm64.exe** for an ARM processor, or **AMC Preview Windows x64.exe** for an x64 processor. Use your normal Windows account. AMC includes Node and the local Studio service.
2. Keep the AMC window open. It checks its files before starting Studio. Copy the selected setup code with **Ctrl+C**. Keep it private. If you need another code, use **Stop AMC** and open the app again.
3. Choose **Open workspace**. In the new AMC window, paste the code within ten minutes. Choose a username and a unique password of at least 12 characters. Press **Go on** and follow the authenticator steps. Save the eight recovery codes somewhere private. On later visits, use that account. Press **Alt+Tab** to switch back to the launcher.
4. The preview opens your chat. You can write there once an AI is connected. To try AMC without one, choose **Home**, open **More** and choose **Try a guided example**. Try **Health** with the made-up example. Choose **Use this example**, check the job and choose **Save and choose a model**. For your first run, choose **Sample reply**. Select **Review this run** and **Run sample**. The sample repeats your example to test the recording. It does not call a model.
5. To get a real draft, choose an available connection. The Windows preview has no built-in model. [See the connection guide](SIGN_IN_WITH_CLAUDE_OR_CHATGPT.md) for account and API options. Review the exact message and destination before sending. Only use made-up data. A model request can cost money.
6. Check the draft against your job. If you asked for a message, look for the actual words you could send. **Save evidence** keeps a record of the run. Keep the **Run check code** separately. Return to the first page of the guided example. Choose **Check a saved file**, select the file, paste the code and choose **Check the file**. The checker reads the file on this PC. A signed receipt can help detect changes. You still have to check the answer.

For a manual comparison, choose **Claude or another chat app · copy by hand**. Choose **Prepare a prompt**, read it, then choose **Copy prompt**. Open the chat app yourself and paste the text. Return to AMC to compare the reply. AMC cannot verify the source of a pasted reply.

For a pack reference, select the address and copy it with **Ctrl+C**. **Save review sheet** gives you a text file of the checks and references.

The launcher also shows a **Recorder fingerprint**. Press **Alt+R**, then **Ctrl+C** to copy the whole value. Save those 64 characters outside this PC. They identify the recorder you first trusted. To compare them with the recorder named in a saved file, open **Compare a workspace recorder** in the checker. You still need the complete run check code from a trusted source.

**Stop AMC** closes the workspace and local service. Closing only the workspace leaves Studio running. Choose **Open workspace** to return. Save drafts before closing the workspace and be ready to sign in again. Use [A4 Forge](A4_FORGE.md) to keep working on the project. An example does not give the agent access to tools or authorize a deployment.

## Use the sign-in you already have

Windows support for this option is awaiting a test on a Windows PC. It needs OpenAI’s standalone Codex 0.178.0 for your processor, installed in the usual folder for your Windows account. You do not need this program to try AMC.

If you already use it, check which ChatGPT account is open in Codex. After saving the job in the guided example, choose **Use my Codex sign-in · ChatGPT plan** and review one fictional example. AMC sends your example after you confirm. For two examples, choose **Review both drafts**, check both inputs and choose **Send both to Codex**. This sends two requests. Each request uses your ChatGPT plan allowance. Codex chooses the model. You can also try the ten inbox decisions in a single request. A permission exercise uses two requests.

If AMC cannot check your version, choose **Sign in with ChatGPT** in the guided example or use another connection. Keep your current Codex installation. Do not downgrade or copy a login file. AMC cannot use Codex for background tasks, a plan restricted to this device, or a workspace with managed or destination rules.

## When something goes wrong

- In the guided example, choose **Connect ChatGPT** and follow **Continue with ChatGPT** if the link appears. Windows opens OpenAI’s sign-in page. Return to AMC to finish. To use an existing Codex sign-in instead, see [Use the sign-in you already have](#use-the-sign-in-you-already-have).
- If the workspace cannot open, try **Open workspace** again. If the problem continues, stop AMC and update the WebView2 Evergreen Runtime.
- If AMC says it is already open, use that window. If startup fails, make sure another local service is not using ports 33230–33232, 34193 or 39464.
- Keep `%LOCALAPPDATA%\AMC Preview` together. It contains the workspace, logs and checkpoints, installed runtime, the private view’s `Workspace View` folder, and `preview.dat`. The latter protects the vault passphrase, recorder identity and setup state with [Windows account encryption](https://learn.microsoft.com/en-us/windows/desktop/api/dpapi/nf-dpapi-cryptprotectdata). Other processes running as you may also access your files. Treat the entire folder and backups as sensitive.
- If the first setup code expires, stop AMC and open it again. Use the new code from the AMC window.
- If your account, recorder or protected profile cannot be verified, keep the files intact. Use the original Windows account and ask your administrator to restore a matching backup. Moving the folder to another PC may leave it unreadable. A lost user file does not reopen enrollment. An interrupted first setup can require recovery.
- If the runtime check fails, check the executable against the original build record. Keep the workspace intact. Ask for help with the failed build before trying a new copy.

## For people making a test build

Use the [packed consumer check](DESKTOP_PACKAGES.md#build-and-verify-the-local-preview). You need the same AMC tarball and the kept clean consumer directory with its sibling `home/.npm` cache. The packer reads the lockfile and verifies each archive. It rejects unreviewed platform-specific dependencies, installation hooks and native add-ons. It adds the pinned Windows builds of Node and SQLite separately.

Use a fresh output path and absolute paths for the following variables.

| Variable | Value |
|---|---|
| `AMC_PREVIEW_CONSUMER` | Kept `consumer` directory |
| `AMC_DESKTOP_NPM_TARBALL` | Tarball that passed the installation check |
| `AMC_WINDOWS_RUNTIME_SOURCE` | Folder with both official `node-v22.23.1-win-{x64,arm64}.zip` files and both `better-sqlite3-v12.11.1-node-v127-win32-{x64,arm64}.tar.gz` files |
| `AMC_DESKTOP_PACKAGE_OUT` | New output directory under an existing private parent |

Use [Node's release hashes](https://nodejs.org/dist/v22.23.1/SHASUMS256.txt) and [the SQLite binding release](https://github.com/WiseLibs/better-sqlite3/releases/tag/v12.11.1). The source pins both the archives and the members. From `scripts/desktop/windows` use Go 1.27.5 and run the commands below.

```sh
go mod verify
go test -count=1 ./...
go vet ./...
go run ./pack
```

The build checks both extracted runtimes, the Windows binary type, the embedded archives and the launcher resources. The printed build folder holds each architecture's `runtime.zip`. Save its digest from the trusted build output separately. `SHA256SUMS.txt` covers the two executables. These hashes do not authenticate a publisher. No signing or publication runs here. Both archives include the MIT and ISC notices for [go-webview2](https://github.com/wailsapp/go-webview2/tree/v1.0.23) and its loader. The Microsoft runtime stays on the PC.

## Check the runtime without opening a desktop window

The nightly workflow checks x64 and ARM64 on separate Windows hosts. To run the same check locally, use a fresh, clean checkout with Node 22.23.1, pnpm 10.33.0 and Go 1.27.5. Use a Windows test account. From the repository root run the following commands.

```powershell
pnpm install --frozen-lockfile
npm run qualify:windows-preview
```

The check rejects uncommitted changes and untracked files before and after testing. It also checks the source, scripts, catalog and deployment profile folders for files that Git ignores. It rebuilds the package from the checked revision, replacing the earlier build output before it packs the preview. It downloads the two pinned versions above, scans the local npm package, builds both launchers and tests the embedded runtime for this PC. It verifies account protection, the process settings, runtime installation and a Studio restart with a temporary local owner. It rejects a missing or skipped check. It makes no call to a model.

Keep `tmp/windows-preview/report.json` for the commit you tested. A fresh run requires a new checkout or a different location for the earlier report. CI uploads only that report. The temporary files stay on the machine that ran the check. You still need to test the actual window on both kinds of PC.

### Checking the bundled connection rules

The desktop preview checks the [installer layout](https://releases.openai.com/codex/install.ps1) and the complete [0.178.0 release](https://github.com/openai/codex/releases/tag/rust-v0.178.0) before asking Codex for the sign-in method. AMC runs the checked program in the versioned directory. It does not search PATH, read a login file or run the installer. The Windows app contains no copy of Codex.

For each processor, verify the corresponding `codex-package-*-pc-windows-msvc.tar.gz` against [OpenAI’s SHA-256 values](https://github.com/openai/codex/releases/expanded_assets/rust-v0.178.0). Check the digest of `bin/codex.exe` against the matching standalone executable as well. To reproduce the package fingerprint in `src/llm/providers/codexWindows.ts`, sort the 46 files by relative path with forward slashes in ordinal order. Encode each row as an array of path, size in bytes and lowercase SHA-256. Hash the UTF-8 bytes of `JSON.stringify(rows)` without a newline. Check the supported command options and sign-in status again before changing the accepted version.

For a repeatable file check, use separate test profiles in `x64/Example User` and `arm64/Example User` under a test folder. In each profile, reproduce the normal `.codex/packages/standalone/current` link to `releases/0.178.0-<target>` with the matching verified package. Do not supply account files. Set `AMC_TEST_WINDOWS_CODEX_PACKAGES` to the test folder and run `pnpm exec vitest run tests/a4/codexWindows.test.ts`. That check reads files only. A live Windows sign-in and native desktop acceptance remain separate.

## Check each build on its matching Windows desktop

Use an interactive test account, a clean checkout of the same revision, a free set of Studio ports and the verified runtime ZIP for that processor. In PowerShell, enter the private test build paths and digest when prompted. Run from `scripts/desktop/windows`.

```powershell
$env:AMC_TEST_WINDOWS_PAYLOAD = Read-Host "Full path to runtime.zip"
$env:AMC_TEST_WINDOWS_HASH = Read-Host "Runtime SHA-256 from the trusted build log"
$env:AMC_TEST_WINDOWS_UI = "1"
go test -v -count=1 -timeout 15m .
```

Require passes for `TestProtectedWindowsProfile`, `TestWindowsEnvironmentAndJob`, `TestPackagedEngine`, `TestNativeStudioRestart`, `TestNativeWindow` and `TestNativeWorkspace`. The tests exercise Windows account encryption, folder permissions, locking, process cleanup settings, the real local account endpoint, rejected re-enrollment and the launcher controls. The UI tests use fictional data. They check the setup controls and render a local page in the native workspace twice, checking fresh private storage on reopen and a clean stop. The test settings have no effect on the app.

Finally, launch the executable as a normal user. Follow the first six steps, stop AMC, reopen it, sign back in, and check the same recorder and saved run. Test keyboard access, display scaling, the return to AMC after sign-in, saving evidence twice and closing the workspace during startup. Record the architecture, OS build, hashes and outcomes. Complete native testing, signing and release review before distribution.
