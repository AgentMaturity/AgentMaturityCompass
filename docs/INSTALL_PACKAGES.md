# Choose an AMC installation

For Chat and the project menu, use [the source installer](INSTALL.md#option-b-from-github-development).
You need Git and Node.js 22 or 24 with Corepack. Open a new terminal in an empty folder.
Type `amc up` and follow [your first chat](FIRST_FIVE_MINUTES.md). Type `amc down` when you finish.

Use the older release below only when you need that specific build. It lacks the current menu.

## Package formats

### Verified GitHub release
The release scripts below select 1.1.1. Check the version before following a guide.

```bash
curl -fsSL https://agentmaturity.co/install.sh | sh
```

```powershell
irm https://agentmaturity.co/install.ps1 | iex
```

These scripts pin the release, verify `SHA256SUMS`, and install the package tarball included in the platform archive. npm and Homebrew registry channels remain unavailable until their public publication is independently verified.

### Docker images
Best for:
- isolated evaluation
- demos
- team/local infra
- reproducible environments

Use local build commands for quickstart images unless a GHCR package has been verified public. GitHub Container Registry publication and visibility are release operations, not assumptions from source docs.

### From source
Best for:
- contributors
- debugging
- local development on the repo itself

```bash
corepack enable
git clone https://github.com/AgentMaturity/AgentMaturityCompass.git
cd AgentMaturityCompass
pnpm install --frozen-lockfile
pnpm run build
npm link
```

AMC is a pnpm workspace: `npm ci` cannot resolve the vendored packages' `workspace:*` protocol, so it fails here by design ([INSTALL.md](INSTALL.md#option-b-from-github-development)).

## OS notes

### macOS
- use the verified release installer; the desktop archive includes the native WebKit Studio app

### Linux
- use the verified release installer
- Docker/Compose and Helm are also supported for deployment scenarios

### Windows
- use the verified PowerShell installer for the native archive and system-browser Studio launcher
- Winget/Chocolatey support remains unavailable until maintained packages exist

## Team deployment options

For more than one person or for service-style setups:
- Docker Compose
- Helm / Kubernetes
- GitHub Actions / CI integrations

See also:
- `docs/INSTALL.md`
- `docs/DEPLOYMENT.md`
- `docs/integrations/ci-cd.md`

## Upgrade guidance

Use the path you installed with:
- macOS/Linux release installer -> rerun `curl -fsSL https://agentmaturity.co/install.sh | sh`
- Windows release installer -> rerun `irm https://agentmaturity.co/install.ps1 | iex`
- source → `git pull && pnpm install --frozen-lockfile && pnpm run build`
- Docker → pull/update image or compose stack

## Packaging roadmap

High-value future additions:
- single-binary releases for macOS/Linux/Windows
- Winget/Chocolatey packages
- clearer purpose-built container images (`core`, `all-packs`, `dev`, `sidecar`)
