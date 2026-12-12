#!/usr/bin/env node
/**
 * P1-41: read-only checks of a published release against public endpoints, with no credentials.
 *
 *   node scripts/check-published-release.mjs <X.Y.Z> [--out <receipt.json>]
 *   node scripts/check-published-release.mjs --go-live [--api-origin <https://host>] [--out <receipt.json>]
 *
 * Checks npm (the version with an integrity, its SLSA provenance attestation, dist-tag latest), the GitHub release
 * (every asset release.yml attaches) and the Studio image (tag v<X.Y.Z> resolves for an anonymous client; its digest is
 * recorded for comparison with the release's image-digests.json). Each check is pass, fail or "not measured" when its
 * endpoint cannot be read; the result is pass only when every check passed, and the exit code is 0 only then.
 * post-publish-verify.yml runs it after every Release run and smoke-tests an install from npm.
 * The independent go-live mode compares public observations with website/publication-status.json.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import { getPublicJson } from "./lib/publicJson.mjs";

const PACKAGE = "agent-maturity-compass";
const REPO = "AgentMaturity/AgentMaturityCompass";
const IMAGE = "agentmaturity/amc-studio";
const NPM_TAGS = `https://registry.npmjs.org/-/package/${PACKAGE}/dist-tags`;
const WEBSITE = "https://agentmaturity.co/";
const GITHUB_RELEASES = `https://github.com/${REPO}/releases`;
const PROVENANCE = "https://slsa.dev/provenance/v1";
const INDEX_TYPES = "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json";

/** The assets release.yml's github-release job attaches (gh release create with failglob). */
export const REQUIRED_RELEASE_ASSETS = (version) => ["SHA256SUMS", `${PACKAGE}-${version}.tgz`, `amc-${version}.amcrelease`,
  "sbom.cdx.json", "licenses.json", "provenance.json", "release-verify.txt", "image-digests.json"];

const check = (name, status, detail) => ({ name, status, detail });
const unread = (name, reason) => check(name, "not measured", reason);

function npmChecks(version, reply) {
  if (!reply.ok && reply.reason !== "HTTP 404") return [unread("npm-version", reply.reason), unread("npm-provenance", reply.reason)];
  const body = reply.ok ? reply.body : null;
  const published = body?.version === version && /^sha512-/.test(body?.dist?.integrity ?? "");
  const provenance = body?.dist?.attestations?.provenance?.predicateType === PROVENANCE;
  return [
    check("npm-version", published ? "pass" : "fail", published ? body.dist.integrity : `${PACKAGE}@${version} is not on npm with an integrity`),
    check("npm-provenance", published && provenance ? "pass" : "fail", provenance ? PROVENANCE : "no SLSA provenance attestation")
  ];
}

async function imageCheck(fetchImpl, version) {
  const name = "studio-image-public";
  const token = await getPublicJson(fetchImpl, `https://ghcr.io/token?scope=repository:${IMAGE}:pull&service=ghcr.io`);
  if (!token.ok) return unread(name, `ghcr.io token: ${token.reason}`);
  if (typeof token.body?.token !== "string") return check(name, "fail", "ghcr.io issued no anonymous pull token");
  try {
    const response = await fetchImpl(`https://ghcr.io/v2/${IMAGE}/manifests/v${version}`, {
      method: "HEAD", redirect: "error", signal: AbortSignal.timeout(20_000),
      headers: { accept: INDEX_TYPES, authorization: `Bearer ${token.body.token}`, "user-agent": "amc-release-train" }
    });
    const digest = response.headers.get("docker-content-digest") ?? "";
    if (response.status >= 500) return unread(name, `HTTP ${response.status}`);
    if (response.status !== 200 || !/^sha256:[a-f0-9]{64}$/.test(digest)) {
      return check(name, "fail", `ghcr.io/${IMAGE}:v${version} is not pullable anonymously (HTTP ${response.status})`);
    }
    return check(name, "pass", `ghcr.io/${IMAGE}:v${version}@${digest}; compare with image-digests.json on the release`);
  } catch (error) {
    return unread(name, error instanceof Error ? error.message : String(error));
  }
}

/** @param {{ version: string; fetch?: (url: string, init?: any) => Promise<any>; now?: () => Date }} options */
export async function checkPublishedRelease({ version, fetch: fetchImpl = globalThis.fetch, now = () => new Date() }) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error(`"${version}" is not a release version (X.Y.Z)`);
  const checkedAt = now().toISOString();
  const checks = npmChecks(version, await getPublicJson(fetchImpl, `https://registry.npmjs.org/${PACKAGE}/${version}`));

  const tags = await getPublicJson(fetchImpl, NPM_TAGS);
  checks.push(!tags.ok ? unread("npm-latest", tags.reason)
    : check("npm-latest", tags.body?.latest === version ? "pass" : "fail", `dist-tag latest is ${tags.body?.latest}`));

  const release = await getPublicJson(fetchImpl, `https://api.github.com/repos/${REPO}/releases/tags/v${version}`);
  if (!release.ok && release.reason !== "HTTP 404") checks.push(unread("github-release-assets", release.reason));
  else {
    const names = new Set((release.ok && Array.isArray(release.body?.assets) ? release.body.assets : []).map((asset) => asset?.name));
    const missing = REQUIRED_RELEASE_ASSETS(version).filter((name) => !names.has(name));
    checks.push(check("github-release-assets", missing.length ? "fail" : "pass",
      !release.ok ? `no GitHub release v${version}` : missing.length ? `missing: ${missing.join(", ")}` : `${names.size} assets`));
  }

  checks.push(await imageCheck(fetchImpl, version));
  const result = checks.some((c) => c.status === "fail") ? "fail" : checks.some((c) => c.status === "not measured") ? "not measured" : "pass";
  return { version, checkedAt, host: `${process.platform}-${process.arch}`, ci: process.env.GITHUB_ACTIONS === "true", result, checks };
}

async function observeHttp(fetchImpl, url, redirect = "error") {
  try {
    const response = await fetchImpl(url, { redirect, signal: AbortSignal.timeout(20_000) });
    return { status: response.status, location: response.headers.get("location"), detail: `HTTP ${response.status}` };
  } catch (error) {
    return { status: null, detail: error instanceof Error ? error.message : String(error) };
  }
}

function compareVersion(name, expected, observed) {
  const matches = typeof expected === "string" && observed === expected;
  return check(name, matches ? "pass" : "fail", `recorded ${expected ?? "missing"}; live ${observed ?? "unknown"}`);
}

/** @param {{ publication: any; apiOrigin?: string; fetch?: (url: string, init?: any) => Promise<any>; now?: () => Date }} options */
export async function checkGoLive({ publication, apiOrigin, fetch: fetchImpl = globalThis.fetch, now = () => new Date() }) {
  let healthUrl;
  if (apiOrigin !== undefined) {
    const url = URL.canParse(apiOrigin) ? new URL(apiOrigin) : null;
    if (!url || url.protocol !== "https:" || url.username || url.password || url.href !== `${url.origin}/`) {
      throw new Error("--api-origin must be an HTTPS origin with no credentials, path, query or fragment");
    }
    healthUrl = `${url.origin}/api/health`;
  }
  const checkedAt = now().toISOString();
  const [health, site, manifest, npm, github] = await Promise.all([
    healthUrl && getPublicJson(fetchImpl, healthUrl),
    observeHttp(fetchImpl, WEBSITE),
    getPublicJson(fetchImpl, `${WEBSITE}docs/content-manifest.json`),
    getPublicJson(fetchImpl, NPM_TAGS),
    observeHttp(fetchImpl, `${GITHUB_RELEASES}/latest`, "manual")
  ]);
  const healthy = health?.ok && health.body?.status === "ok";
  const revision = manifest.ok && typeof manifest.body?.sourceRevision === "string" &&
    /^[a-f0-9]{40}$/i.test(manifest.body.sourceRevision) ? manifest.body.sourceRevision : null;
  const recordedRevision = publication?.sourceRevision;
  const tagPrefix = `${GITHUB_RELEASES}/tag/v`;
  const tag = github.status === 302 && github.location?.startsWith(tagPrefix) ? github.location.slice(tagPrefix.length) : null;
  const checks = [
    !health ? check("api-health", "not evaluated", "no --api-origin supplied")
      : check("api-health", healthy ? "pass" : "fail", health.ok ? (healthy ? "HTTP 200 status=ok" : "HTTP 200 without status=ok") : health.reason),
    check("website", site.status === 200 ? "pass" : "fail", site.detail),
    check("website-manifest", revision ? "pass" : "fail", manifest.ok ? (revision ? "HTTP 200 with sourceRevision" : "missing or invalid sourceRevision") : manifest.reason),
    revision ? check("website-revision", revision === recordedRevision ? "pass" : "info",
      `recorded ${recordedRevision ?? "missing"}; live ${revision}`)
      : check("website-revision", "not evaluated", "no valid live sourceRevision"),
    npm.ok ? compareVersion("npm-latest", publication?.channels?.npm?.version, npm.body?.latest)
      : check("npm-latest", "fail", npm.reason),
    tag ? compareVersion("github-latest", publication?.channels?.githubRelease?.version, tag)
      : check("github-latest", "fail", `${github.detail}; no latest release tag redirect`)
  ];
  return { mode: "go-live", checkedAt, apiOrigin: apiOrigin ?? null, publicationAsOf: publication?.asOf ?? null,
    result: checks.some(entry => entry.status === "fail") ? "fail" : "pass", checks };
}

function goLiveArgs(args) {
  /** @type {{apiOrigin?: string, out?: string}} */
  const opts = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i] === "--api-origin" ? "apiOrigin" : args[i] === "--out" ? "out" : null;
    if (!key || key in opts || !args[i + 1] || args[i + 1].startsWith("--")) {
      throw new Error(`invalid go-live option: ${args[i]}`);
    }
    opts[key] = args[i + 1];
  }
  return opts;
}

if (isEntrypoint(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--out");
  try {
    const goLive = args[0] === "--go-live" ? goLiveArgs(args.slice(1)) : null;
    const out = goLive ? goLive.out : at >= 0 ? args[at + 1] : undefined;
    if (at >= 0 && !out) throw new Error("--out requires a path");
    const receipt = goLive ? await checkGoLive({
      apiOrigin: goLive.apiOrigin,
      publication: JSON.parse(readFileSync(new URL("../website/publication-status.json", import.meta.url), "utf8"))
    }) : await checkPublishedRelease({ version: args.find((arg, index) => !arg.startsWith("--") && (at < 0 || index !== at + 1)) });
    const text = `${JSON.stringify(receipt, null, 2)}\n`;
    if (out) {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, text);
    }
    process.stdout.write(text);
    process.exitCode = receipt.result === "pass" ? 0 : 1;
  } catch (error) {
    console.error(`usage: node scripts/check-published-release.mjs <X.Y.Z> [--out <receipt.json>] or --go-live [--api-origin <https://host>] [--out <receipt.json>]: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 2;
  }
}
