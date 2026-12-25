# syntax=docker/dockerfile:1@sha256:4edf897a3ffa55b89f906fc8cc78afdb3f1834cc9c7083565e611a8a7d5fe99e
# Build from the repository root: --target studio (default), runner or api.
# Base and frontend are pinned by multi-platform index digest (linux/amd64 and linux/arm64), resolved
# 2026-10-11 (P0-35). Refresh at each release; scripts/check-image-pins.mjs refuses an unpinned base.
# Operators may override NODE_IMAGE with another reviewed node:22-bookworm-slim@sha256:<digest>.
ARG NODE_IMAGE=node:22-bookworm-slim@sha256:c3de60bf2f9dd0ac6370e6117950ff62d6e339527e7472301c9c78a017978392
FROM ${NODE_IMAGE} AS native-tools
ENV npm_config_nodedir=/usr/local
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/*

FROM native-tools AS build
WORKDIR /build/amc
ENV CI=1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json tsconfig.base.json README.md LICENSE THIRD_PARTY_NOTICES ./
RUN npm install --global "$(node -p 'require("./package.json").packageManager')"
# All workspace members and lifecycle/build scripts are required by the frozen install.
COPY vendor/ vendor/
COPY packages/ packages/
COPY scripts/ scripts/
RUN pnpm install --frozen-lockfile
COPY src/ src/
# The build exports the same Python client as an installed AMC package.
COPY sdk/python/ sdk/python/
COPY website/tokens.css website/
COPY website/look/fonts/OFL.txt website/look/fonts/
COPY api/ api/
COPY fixtures/policy/ fixtures/policy/
# Build inputs read by scripts/copy-build-assets.mjs: the adapter claim manifests and the receipts they name.
COPY docs/adapters/manifests/ docs/adapters/manifests/
COPY qualification/2026-10-18-P1-22/pi-conformance.json qualification/2026-10-18-P1-22/receipt.json qualification/2026-10-18-P1-22/
COPY qualification/2026-10-18-P1-23/claude-code-conformance.json qualification/2026-10-18-P1-23/receipt.json qualification/2026-10-18-P1-23/
COPY qualification/2026-11-16-P1-23-watch/claude-code-conformance.json qualification/2026-11-16-P1-23-watch/pi-conformance.json qualification/2026-11-16-P1-23-watch/receipt.json qualification/2026-11-16-P1-23-watch/
# Non-dist entries of package.json "files": npm pack silently omits any that are not in the context.
COPY catalog/ catalog/
COPY deploy/apparmor/ deploy/apparmor/
COPY docs/NATIVE_SANDBOX_UBUNTU.md docs/ONLINE_SPAN_EVALUATION.md docs/
COPY docs/source-reviews/TRACE_EVALUATION_ARCHIVE.md docs/source-reviews/
# npm also packs the parent README alongside the worker example.
COPY examples/README.md examples/
COPY examples/online-evaluation-worker/supervisord.conf examples/online-evaluation-worker/
# The build compares the default Action grade with the reachable grade.
COPY action.yml ./
# Set a heap limit for build tools on small builders. The root TypeScript build sets its own 8192 MB limit.
RUN NODE_OPTIONS=--max-old-space-size=4096 pnpm run build
# The separate release/prepack gate is NOT exercised by this source image build.
# This packs the actual publish file set, including bundled kernel + notices.
RUN mkdir /out \
    && npm pack --ignore-scripts --pack-destination /out \
    && mv /out/agent-maturity-compass-*.tgz /out/amc.tgz \
    && cd /out && sha256sum amc.tgz > amc.tgz.sha256

FROM native-tools AS install
WORKDIR /opt/amc
# The pinned Node image ships its matching headers. Native fallback builds can use
# those directly even when the binary mirror and Node download service are offline.
ENV CI=1
# No source checkout, private workspace package, or build node_modules enters this stage.
COPY --from=build /out/amc.tgz /tmp/amc.tgz
RUN npm install --omit=dev --no-audit --no-fund /tmp/amc.tgz \
    && npm ls --omit=dev \
    && node -e 'new (require("better-sqlite3"))(":memory:").close()' \
    && node -e 'try { require.resolve("@amc/core"); process.exit(1) } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e }' \
    && ./node_modules/.bin/amc --help > /dev/null
COPY --from=build /out/amc.tgz.sha256 /opt/amc/artifact.sha256

FROM ${NODE_IMAGE} AS runtime
LABEL org.opencontainers.image.source="https://github.com/AgentMaturity/AgentMaturityCompass" \
      org.opencontainers.image.description="Agent Maturity Compass — governed runtime and evidence verification" \
      org.opencontainers.image.licenses="MIT"
RUN apt-get update && apt-get install -y --no-install-recommends bash ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=install /opt/amc/ /opt/amc/
RUN ln -s /opt/amc/node_modules/.bin/amc /usr/local/bin/amc \
    && groupadd --gid 10001 amc \
    && useradd --uid 10001 --gid 10001 --create-home --shell /bin/bash amc \
    && mkdir -p /workspace /data/amc /data/notary /home/amc/.config/amc/state \
    && chown -R 10001:10001 /workspace /data/amc /data/notary /home/amc \
    && chmod 0700 /home/amc/.config/amc /home/amc/.config/amc/state
ENV NODE_ENV=production HOME=/home/amc
USER 10001:10001
WORKDIR /workspace
ENTRYPOINT ["amc"]
CMD ["--help"]

FROM runtime AS runner
USER root
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 python3-pip python3-venv git curl jq \
    && rm -rf /var/lib/apt/lists/* \
    && ln -s /usr/bin/python3 /usr/local/bin/python
USER 10001:10001
LABEL org.opencontainers.image.title="amc-runner"

# The independent lightweight API uses its packaged bundle and no dev-time TS loader.
FROM runtime AS api
ENV PORT=3220
WORKDIR /data/amc
EXPOSE 3220
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
  CMD node -e 'fetch("http://127.0.0.1:"+process.env.PORT+"/api/health",{signal:AbortSignal.timeout(4000)}).then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))'
ENTRYPOINT ["node", "/opt/amc/node_modules/agent-maturity-compass/dist/standalone-api.js"]
CMD []

# Studio is the default target. No arguments starts Studio; explicit arguments
# retain normal `amc <args>` CLI behavior (including notary and --help).
FROM runtime AS studio
COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/amc-entrypoint
ENV AMC_WORKSPACE_DIR=/data/amc
EXPOSE 3210 3211 3212 3213 4173
# HTTP probe of /healthz and /readyz, each bounded at 8 s in-process (scripts/lib/studio-http-probe.mjs; tests pin this copy
# to it). `amc studio healthcheck` loaded the whole CLI and timed out under load. It covers the entrypoint's
# single-workspace `amc studio start`, not `amc host`. The start period covers a cold bootstrap (34-52 s measured on a
# loaded 4-vCPU VM).
HEALTHCHECK --interval=30s --timeout=10s --start-period=120s --retries=5 \
  CMD ["node","-e","const h=['0.0.0.0','::',''].includes(process.env.AMC_BIND||'')?'127.0.0.1':process.env.AMC_BIND;const b='http://'+(h.includes(':')?'['+h+']':h)+':'+(process.env.AMC_STUDIO_PORT||3212);Promise.all(['/healthz','/readyz'].map(p=>fetch(b+p,{signal:AbortSignal.timeout(8000)}))).then(r=>process.exit(r.every(x=>x.ok)?0:1),()=>process.exit(1))"]
ENTRYPOINT ["/usr/local/bin/amc-entrypoint"]
CMD []
