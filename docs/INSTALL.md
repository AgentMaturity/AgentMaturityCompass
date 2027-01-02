# AMC Installation Guide

For the chat and project menu, use [the source installer](#option-b-from-github-development).
Open a new terminal in an empty folder and type `amc up`. Read the private link on this computer.
Type `amc down` where you started AMC to close it.

**Windows users** can install AMC, but the native shell is unavailable on Windows.
The unsafe flag cannot enable it. If your agent needs shell tools, try Linux
with [Bubblewrap](NATIVE_SANDBOX_UBUNTU.md) under WSL 2. This setup is untested.

## System Requirements

| Component | Minimum |
|-----------|---------|
| Node.js | 22 or 24 LTS for production; package engine floor remains ≥ 20 |
| RAM | 512 MB |
| CPU (Compose stacks) | 2 vCPUs by default: Docker refuses a container whose CPU limit exceeds the host's CPUs, so on a 1-vCPU host set `AMC_STUDIO_CPUS=1` in `deploy/compose/.env` |
| Disk | Allow room for the build, its dependencies and your records |
| OS | One line per platform, from run receipts: [Platform status](#platform-status) |

### Platform status

- macOS arm64: qualified (`docs/PLATFORM_MATRIX.md`).
- Linux arm64: the npm package and the desktop archive were installed and run on `node:22-bookworm` (aarch64) on 2026-11-07, in a maintainer verification run that recorded install defects; on 2026-11-08 the hosted installer installed the pinned 1.1.1 archive on `node:22-bookworm` and `node:22-bookworm-slim` (aarch64, prebuilt `better-sqlite3`), so it maps Linux aarch64 to the architecture-neutral `linux-x64` archive; no platform-matrix receipt.
- Linux x64, macOS x64, Windows x64: packages built and checksum-verified by the release scripts; no run receipt.
- Container images: built for amd64 and arm64. The container smoke passed on arm64, and on amd64 only under emulation on an arm64 host (2026-10-11, `qualification/2026-10-11-P0-35/`); no native amd64 run.

## Option A: Verified GitHub Release Install

The published npm package and GitHub release are **1.1.1**. The current repository is **2.0.0 source**; use [Option B](#option-b-from-github-development) for its native agent workflow and to continue development on another device. Public 1.1.1 installation does not provide the current `agent-loop guide` or chat workflow. See [publication evidence](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/website/publication-status.json).

macOS or Linux:

```bash
curl -fsSL https://agentmaturity.co/install.sh | sh
```

Windows PowerShell:

```powershell
irm https://agentmaturity.co/install.ps1 | iex
```

Without root: when the global npm folder (`$(npm prefix -g)/lib/node_modules`) is not writable by your user, the macOS and Linux installer stops before it downloads anything and prints the rerun command. Install into a folder you own, then add its `bin` directory to PATH:

```bash
AMC_INSTALL_PREFIX="$HOME/.local" sh -c "$(curl -fsSL https://agentmaturity.co/install.sh)"
export PATH="$HOME/.local/bin:$PATH"
```

Running the installer with `sudo` is the last resort: it runs the package postinstall and the native build as root. On Linux, if prebuilt `better-sqlite3` binaries cannot be downloaded, npm builds the native module and needs `python3`, `make` and `g++`; the installer names any that are missing.

Both hosted installers pin the published 1.1.1 release, fetch the platform archive and `SHA256SUMS` from GitHub Releases, and refuse to execute the packaged installer when integrity verification fails. The downloaded archive then verifies its included package tarball before npm installs that local file. npm also publishes 1.1.1; the Homebrew tap is not publicly available.

After installation:

```bash
amc demo run --no-vault  # try a live gateway demo without vault setup
amc demo prospect        # guided 5-minute prospect flow
amc setup --demo    # demo workspace with sample data
# or
amc init            # empty production workspace
```

`amc demo run --no-vault` uses an ephemeral demo workspace and labels its output `DEMO_ONLY`. `amc demo share --public-base-url <url>` writes a static prospect leave-behind bundle and prints a URL for the host you publish to. Both are for first-look demos, not production audit evidence.

Use Node 22 or 24 LTS. Node 20 reached end of life on April 30, 2026; the package's minimum engine declaration is not a production support recommendation. Native dependencies such as `better-sqlite3` must match the selected Node ABI. The configured CI matrix and an actual passing platform receipt are distinct; installation and launcher qualification remain tracked under AMC-1530. See the [official Node release schedule](https://github.com/nodejs/Release/blob/main/schedule.json).

## Option B: From GitHub (Development)

### One command (macOS and Linux)

You need git and Node.js 20, 22 or 24 (22 or 24 recommended). These include Corepack, which the script uses to get
the right pnpm; Node.js 25 and later no longer include it, so install 22 or 24. Then run:

```bash
curl -fsSL https://agentmaturity.co/install-source.sh | sh
```

The script fetches the newest source from GitHub, builds it on your computer and puts `amc` on your PATH. It
needs no administrator password (no sudo) and takes a few minutes. When it finishes it prints the commit it built.
Open a new terminal, go to your project folder and type `amc`.

What it does, step by step:

- Checks for git, Node.js and Corepack, and prints which Node.js it uses. It refuses a Node.js older than the
  version `package.json` asks for. It ignores empty or relative PATH entries, so it never runs a `node` that
  happens to sit in the folder you run it from.
- Fetches `https://github.com/AgentMaturity/AgentMaturityCompass` over https, at the default branch unless you
  name a ref. It downloads no other script.
- Installs dependencies exactly as the lockfile lists them (`pnpm install --frozen-lockfile`), with the pnpm version
  `package.json` names, through Corepack. Then it builds (`pnpm run build`).
- Keeps everything in one folder, `~/.amc-source` (about 2 GB with two builds and the package store), and puts a
  small `amc` launcher in `~/.amc-source/bin`. The launcher names the Node.js the script checked by its full path,
  so `amc` never runs a `node` from your current folder. If that Node.js is removed later (for example a version
  manager's per-shell copy), `amc` says so; run the install command again.
- Adds one line, marked `# AMC source install`, to your shell profile (`~/.zshrc` for zsh, `~/.bash_profile` for
  bash on macOS, `~/.bashrc` for bash on Linux, otherwise `~/.profile`), and only if that line is not there yet.
  It says which file it changed. Use `--no-modify-path` to change nothing and print the line instead. For fish it
  prints the `fish_add_path` command to run.

To pin a release tag or a commit (a commit id must be the full 40 characters):

```bash
curl -fsSL https://agentmaturity.co/install-source.sh | sh -s -- --ref <tag or commit id>
```

**Update:** run the same command again. The new build is made next to the one you use; only when it has built does
`amc` switch to it. If the build fails, your previous `amc` keeps working, and the script says so and exits with an
error. The build that was replaced is kept in `~/.amc-source/builds`, so you can go back by hand:
`ln -sfn builds/<old commit> ~/.amc-source/current`.

**Remove:** delete the folder and the one marked line:

```bash
rm -rf ~/.amc-source
# then delete the line ending in "# AMC source install" from your shell profile
```

This does not touch your AMC workspaces (the `.amc` folder in each project).

**Windows (untested).** `website/install-source.ps1` does the same in PowerShell. It has never been run on a real
Windows machine, so read it before you run it:

```powershell
irm https://agentmaturity.co/install-source.ps1 | iex
```

It installs into `%USERPROFILE%\.amc-source` and adds `%USERPROFILE%\.amc-source\bin` to your user PATH once. To
remove it, delete that folder and remove that entry from your user PATH. It needs Node.js in a folder whose name uses only plain
English letters (the nodejs.org installer puts it in Program Files); otherwise it stops and says so.

**Why not `npm install -g github:AgentMaturity/AgentMaturityCompass`?** It does not work for this repository. npm
builds a package installed from git only when the package has a `prepare` script, and AMC has none, so npm would
install it without `dist/`, and `amc` would not start. npm also runs the `prepack` script when it installs from git,
which here is the full release gate, and npm cannot read the `workspace:` dependencies AMC's pnpm workspace uses.
(Read from package.json and npm's documentation; not run.)

### By hand (development)

**Already have a trusted preview checkout?** Open a terminal in its root folder. Skip `git clone` and `cd AgentMaturityCompass` below. Cloning the public branch can give you an earlier build. Record `git rev-parse HEAD` before testing. For a private install without a global link, follow the [packaged example](START_HERE.md#use-a-terminal).

Install Node.js 22 or 24 first. Enable Corepack so the repository's `packageManager` field selects pnpm 10.33.0; if Corepack is unavailable, use `npm install --global pnpm@10.33.0` instead.

```bash
corepack enable
git clone https://github.com/AgentMaturity/AgentMaturityCompass.git
cd AgentMaturityCompass
pnpm install --frozen-lockfile
pnpm run build
npm link            # makes `amc` available globally
```

Type `amc` in any folder to chat in the terminal, `amc up` to chat in your browser, or `amc menu` to choose a job.
See [Your first five minutes](FIRST_FIVE_MINUTES.md) for a first question.

In your own terminal, `amc` and plain `amc up` can create and keep a password for new signing keys.
Keep `.amc/` private. If you already chose a password, AMC may ask for it.
Read [how to protect your keys](VAULT.md) before moving the folder.

AMC is a pnpm workspace (`packageManager` pins the version). `npm ci` cannot resolve the `workspace:*`
protocol the vendored `@amc/*` packages use, so it fails here by design.
`pnpm run build` compiles the CLI; the vendored packages and `@amc/core` ship
their compiled `lib/` in the tree, so no separate vendor build is needed unless
you edit them (`npm run build:vendor`).

A fresh source clone restores committed development work, not private runtime state or credentials. Choose an AI company and model on the new device using [the setup guide](NATIVE_AGENT_WORKFLOW.md), or explicitly select `stub` for a local recording demonstration. Session recovery does not grant cross-host takeover; review the [session ownership limits](SESSION_RESUME.md) before attempting runtime continuation.

**How quickly AMC starts.** The last step of `npm run build` packs the program into one file, `dist/amc-program.cjs`
(`scripts/pack-program.mjs`). `amc` and AMC's hooks in Claude Code and Codex start it with Node.js 22.15 or later, and each part loads when it is first
needed.
An older Node.js loads the separate files of `dist/`, which takes about one second longer for each command. So does a source
folder in which you compiled single files after the build. The packed file holds the same code as the separate files, and
every check runs as before. `node scripts/quality/start-speed.mjs` measures the commands that people type most.
Commands that read all records of a folder, such as `amc verify`, `amc sessions list` and `amc told`, take longer the more
records the folder has. They use several cores of the computer to work out the signatures, and then check every record.

**Source runtime vs published release.** The native governed agent loop is
built on the composition kernel `@amc/core` and the vendored `@amc/cordis`
family, which are private workspace packages. Since the build bundles that
closure into `dist/kernel/amcRuntime.js` (`scripts/bundle-kernel.mjs`), the
packed tarball carries the runtime too: `npm run check:packed-install` packs as
`npm publish` would, installs into a fresh directory with an empty HOME, checks that
`@amc/core` is *not* resolvable there, and still completes a keyless native
turn over a fully signed session. `npm run check:clean-source` runs the
documented frozen install and build with an empty HOME/config and only OS/tool
discovery settings inherited. It explicitly selects the built-in stub that repeats your words,
then requires structured signed-evidence verification and request reconstruction
for a tool turn and a session resumed by a separate process. Its output reports
the attempted source revision; successful execution qualifies only that checkout
and host. These local checks do not establish public release acceptance.

Verify:

```bash
amc --version
amc doctor
```

## Option C: Desktop Installer Archives

AMC can generate portable installer archives for macOS, Linux, and Windows from a local build:

```bash
npm run package:desktop
npm run package:desktop:verify
```

Archives are written to `dist/installers/archives/` and install AMC from the included AMC npm tarball. The macOS and Windows archives also include the `AMC` launcher app. It verifies the included package digest, installs that exact build into a version-pinned per-user runtime, and starts a loopback-only local Studio. The macOS app (native WebKit window) asks on first launch whether to set up your own workspace or try the demo. Your own workspace gets a vault passphrase and a console password kept in the macOS Keychain (services `amc-vault` and `amc-console`), and the app signs you in as its owner. It runs on its own ports (console 3232, gateway 3230 and 3231), so a terminal `amc up` keeps the defaults. The Windows launcher opens your own folder in the system browser. Use `-Demo` for made-up data. Neither launcher falls back to a global `amc` installation or bundles a browser runtime. npm still needs access to AMC's public runtime dependencies unless they are already cached or mirrored.

Without root, the macOS and Linux archive installer takes the same `AMC_INSTALL_PREFIX`: `AMC_INSTALL_PREFIX="$HOME/.local" sh ./install.sh`, then `export PATH="$HOME/.local/bin:$PATH"`. It stops before npm runs when the global npm folder is not writable; `sudo sh ./install.sh` is the last resort, because it runs the package postinstall and the native build as root.

See `docs/DESKTOP_PACKAGES.md` for user install commands, manifest hashes, and legal/provenance notes.

## Option D: Docker Compose

```bash
git clone https://github.com/AgentMaturity/AgentMaturityCompass.git
cd AgentMaturityCompass/deploy/compose
cp .env.example .env    # edit ports and deployment settings
cp secrets/amc_vault_passphrase.txt.example secrets/amc_vault_passphrase.txt
cp secrets/amc_owner_username.txt.example secrets/amc_owner_username.txt
cp secrets/amc_owner_password.txt.example secrets/amc_owner_password.txt
cp secrets/amc_backup_passphrase.txt.example secrets/amc_backup_passphrase.txt
```

Replace all four template values with your own vault passphrase, owner username, owner password and backup passphrase before starting; Compose refuses to start while one of the files is missing. These are untracked runtime files, not `.env` settings. Keep them private on the host and readable by container UID 10001, as described in [the container guide](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docker/README.md#studio-with-persistent-state). Then run:

```bash
docker compose up -d --build
```

Studio available at `http://localhost:3212` (published on `127.0.0.1` unless `AMC_PUBLISH_ADDRESS` says otherwise). Gateway at `http://localhost:3210`. Running AMC for live users, and the Compose runbooks: [docs/DEPLOYMENT.md](DEPLOYMENT.md#running-amc-for-live-users) and [docs/deploy/reference/COMPOSE.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/deploy/reference/COMPOSE.md).

For TLS termination (production):

Configure `AMC_TLS_HOST` and the additional notary secret files using the [Compose prerequisites and TLS instructions](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/deploy/compose/README.md) before starting this stack.

```bash
docker compose -f docker-compose.tls.yml up -d --build
```

## Option E: Kubernetes (Helm)

Validate the chart first (helm lint, the render checks and kubeconform run when those tools are installed):

```bash
node scripts/deploy/deploy-pack-check.mjs
```

Chart 0.4.2 allows one writer per workspace and refuses `replicaCount=2`. It renders no Secret by default. Before installing, create `amc-bootstrap` from files only you can read.

```bash
kubectl create namespace amc-system
kubectl -n amc-system create secret generic amc-bootstrap \
  --from-file=vaultPassphrase=./vault-passphrase.txt \
  --from-file=ownerUsername=./owner-username.txt \
  --from-file=ownerPassword=./owner-password.txt
helm upgrade --install amc deploy/helm/amc --namespace amc-system --atomic --wait --reuse-values \
  --set workspace.persistence.size=10Gi \
  --set ingress.enabled=true \
  --set env.AMC_CORS_ALLOWED_ORIGINS=https://amc.local
```

Before `helm test`, pin the monitor key and mint a one-time pairing code; see Verify Runtime in `docs/KUBERNETES_HELM_DEPLOYMENT.md`.

With the Ingress enabled, add its origin to `env.AMC_CORS_ALLOWED_ORIGINS` (the chart's `ingress.hosts` default is `amc.local`), or Studio refuses browser sessions through it. See `deploy/helm/amc/values.yaml` for all configurable values.

For production rollout, secret creation, health checks, rollback, Kustomize, and the Terraform Helm-release example, see `docs/KUBERNETES_HELM_DEPLOYMENT.md`.

## Platform-Specific Notes

### macOS

```bash
brew install node@22
curl -fsSL https://agentmaturity.co/install.sh | sh
```

For the packaged desktop app path, unpack the macOS archive generated by `npm run package:desktop`, run `sh ./install.sh`, then open `AMC.app`.

### Ubuntu / Debian

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
curl -fsSL https://agentmaturity.co/install.sh | sh
```

### RHEL / CentOS

```bash
curl -fsSL https://rpm.nodesource.com/setup_22.x | sudo bash -
sudo yum install -y nodejs
curl -fsSL https://agentmaturity.co/install.sh | sh
```

### Windows

Run `irm https://agentmaturity.co/install.ps1 | iex` in PowerShell. It downloads and verifies the published 1.1.1 Windows release archive. The source build includes the `Open AMC.cmd` launcher. You can also install WSL2 with Ubuntu and follow the Ubuntu instructions above.

No maintainer-run Windows receipt exists (`docs/PLATFORM_MATRIX.md` has no Windows run); the CLI natively and Studio under WSL2 are both untested.

## Post-Install Verification

```bash
amc --version       # prints version
amc doctor          # install readiness before init; full checks after init
amc doctor --strict # require an initialized, healthy workspace
amc doctor-fix      # auto-repairs common issues
```

In a new directory, default doctor exits zero when the CLI is healthy and tells you to run `amc`; it does not treat not-yet-created signatures or Gateway config as failures. Use `--strict` in CI and production deployment checks.

## Upgrading

Back up first. The new AMC can [make a signed copy](BACKUPS.md#before-you-update) with `amc backup create` before it changes the workspace. Check the copy and keep it off the machine. From 1.1.1, read [Migration from 1.1.1](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/releases/2.0.0.md#migration-from-111) and the [migration runbook](MIGRATION_RUNBOOK.md) first.

Is there a newer version? In the browser, an owner opens **Settings**, **This computer** and presses **Look for a newer version**. In a terminal, type `amc update`. AMC then asks one address, `https://github.com/AgentMaturity/AgentMaturityCompass/releases/latest`. It sends nothing about your computer, never offers an older version and installs nothing. It shows the command that fits the way AMC came to your computer.

AMC does not look by itself until you say yes. From the second day on, the browser asks an owner once: **Yes** or **No**. The same choice stands in **Settings**, **This computer**, at **Tell me about a new version**, and in a terminal as `amc settings set news.version weekly` or `never`. After a yes AMC asks the same address at most once in seven days on this computer. It then says on Home, over a new chat and at the start of `amc chat` when a newer version is out. You still install it yourself.

**What is new** on the same page, and `amc changelog` in a terminal, say in plain words what each version brought. Both work without a connection. `CHANGELOG.md` has every change with its details.

```bash
# Verified release channel
curl -fsSL https://agentmaturity.co/install.sh | sh

# Windows PowerShell
irm https://agentmaturity.co/install.ps1 | iex

# Current source, installed with the one command
curl -fsSL https://agentmaturity.co/install-source.sh | sh

# GitHub clone built by hand
cd AgentMaturityCompass && git pull && pnpm install --frozen-lockfile && pnpm run build
```

- Docker Compose: pin the new image in `.env` (`AMC_STUDIO_IMAGE`), keep the previous one for rollback, never run `docker compose up --build` once that pin names a release (Compose would tag the newly built code with it), and follow [docs/deploy/reference/COMPOSE.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/deploy/reference/COMPOSE.md) (backup, upgrade, upgrade from 1.1.1, rollback).
- Helm: upgrade by digest with `--reuse-values`, as [docs/deploy/reference/UPGRADE.md](https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/deploy/reference/UPGRADE.md) describes.

## Uninstalling

`amc uninstall` in your workspace lists the steps for the way AMC came to your computer, and each folder that stays behind with its full path and size. In the browser an owner finds the same under **Settings**, **This computer**, **Leave AMC**. AMC removes nothing itself.

```bash
npm uninstall -g agent-maturity-compass   # release or npm install
rm -rf ~/.amc-source                      # one-command source install; also delete the "# AMC source install" line in your shell profile
rm -rf .amc/    # removes workspace data (back up first!)
```
