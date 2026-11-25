/**
 * Runs one conformance class against any implementation, started as a subprocess from a command template, and returns
 * a conformance-results v1 record (spec/schemas/v1/conformance-results.schema.json). Node built-ins only.
 *
 * The template is split on whitespace and run without a shell; each `{name}` is replaced after the split, so a path
 * with spaces stays one argument. A token that is exactly `{verifierArgs}` expands to several arguments.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync } from "node:fs";
import { release, tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { CLASS_RULES } from "./classes.mjs";
import { HOST_PROBE_IDS, HOSTS, judgeHostProbe } from "./hostProbes.mjs";

/** MAJOR and MINOR follow the spec's; a new normative case needs a new MINOR, a correction a PATCH. */
export const SUITE_VERSION = "1.0.0";
export const SPEC_VERSION = "1.0";
export const CLASSES = Object.keys(CLASS_RULES);
export const DEFAULT_TIMEOUT_MS = 30_000;

export class UsageError extends Error {}

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

/** Every file under `path` (or `path` itself), sorted. */
function filesUnder(path) {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path).sort().flatMap(name => filesUnder(join(path, name)));
}

/**
 * sha256 over `<sha256 of file>  <path from root>\n` for the manifest and every input file its cases read, sorted by
 * path: two runs name the same digest only when they judged the same bytes.
 */
function fixtureSetDigest(root, paths) {
  const lines = [...new Set(paths.flatMap(filesUnder))]
    .map(file => ({ file: relative(root, file).split(sep).join("/"), digest: sha256(readFileSync(file)) }))
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
    .map(({ file, digest }) => `${digest}  ${file}\n`);
  return sha256(lines.join(""));
}

export function loadManifest(root, cls) {
  if (!CLASSES.includes(cls)) throw new UsageError(`--class must be one of ${CLASSES.join(", ")}`);
  const path = join(root, "spec/conformance/v1", `${cls}.json`);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch (cause) {
    throw new UsageError(`cannot read ${path} (set --root to a checkout of the spec): ${cause.message}`);
  }
  if (manifest.suite !== SUITE_VERSION || manifest.class !== cls || !Array.isArray(manifest.cases)) {
    throw new UsageError(`${path} is not a suite ${SUITE_VERSION} manifest for class ${cls}`);
  }
  const ids = manifest.cases.map(item => item.id);
  if (new Set(ids).size !== ids.length) throw new UsageError(`${path} repeats a case id`);
  return { path, manifest };
}

/** argv for one case: placeholders are replaced per token; an unknown one is a usage error, never left in place. */
export function expandTemplate(template, values) {
  const tokens = template.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) throw new UsageError("--impl is empty");
  return tokens.flatMap(token => {
    if (token === "{verifierArgs}" && Array.isArray(values.verifierArgs)) return values.verifierArgs;
    return [token.replace(/\{([A-Za-z]+)\}/g, (_, name) => {
      const value = values[name];
      if (typeof value !== "string") throw new UsageError(`--impl uses {${name}}, which this class does not provide`);
      return value;
    })];
  });
}

/** `*` matches any run of characters; everything else is literal. */
const globMatcher = glob => new RegExp(`^${glob.split("*").map(part => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);

function invoke(argv, timeoutMs) {
  const started = process.hrtime.bigint();
  const run = spawnSync(argv[0], argv.slice(1), {
    encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"]
  });
  return { ...run, stdout: run.stdout ?? "", stderr: run.stderr ?? "", durationMs: Number((process.hrtime.bigint() - started) / 1_000_000n) };
}

function runCase(cls, item, options, schemas) {
  const rules = CLASS_RULES[cls];
  const at = path => resolve(options.root, path);
  const outDir = mkdtempSync(join(tmpdir(), "amc-conformance-"));
  try {
    const argv = expandTemplate(options.impl, rules.placeholders(item, at, outDir));
    const run = invoke(argv, options.timeoutMs);
    const base = { id: item.id, normative: item.normative === true, durationMs: run.durationMs };
    if (run.error?.code === "ETIMEDOUT") return { ...base, outcome: "error", diff: { error: `timed out after ${options.timeoutMs} ms` } };
    if (run.error) return { ...base, outcome: "error", diff: { error: run.error.message } };
    if (run.signal) return { ...base, outcome: "error", diff: { error: `killed by ${run.signal}` } };
    const { outcome, diff } = rules.judge(item, at, run, schemas, outDir);
    return { ...base, outcome, diff };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

/**
 * Conformant only when the class has normative cases and every one of them passed: a skipped, failed or errored
 * normative case, or a run filtered by --cases, is never conformant.
 */
export function summarize(cases) {
  const normative = cases.filter(item => item.normative);
  const normativePassed = normative.filter(item => item.outcome === "pass").length;
  return { summary: { normativePassed, normativeTotal: normative.length }, conformant: normative.length > 0 && normativePassed === normative.length };
}

/**
 * @param {{ root: string; cls: string; impl: string; cases?: string; timeoutMs?: number;
 *   implementation: { name: string; version: string; vendor: string | null; repository: string | null; language: string | null } }} options
 */
export function runSuite(options) {
  const root = resolve(options.root);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) throw new UsageError("--timeout must be a positive number of milliseconds");
  const { path, manifest } = loadManifest(root, options.cls);
  const rules = CLASS_RULES[options.cls];
  const at = path => resolve(root, path);
  const schemaCache = new Map();
  const schemas = name => {
    if (!schemaCache.has(name)) schemaCache.set(name, JSON.parse(readFileSync(join(root, "spec/schemas/v1", `${name}.schema.json`), "utf8")));
    return schemaCache.get(name);
  };
  const selected = options.cases ? globMatcher(options.cases) : null;
  // The template is checked once up front, so a bad --impl is a usage error rather than every case erroring.
  const first = manifest.cases.find(item => !item.pending);
  if (first) expandTemplate(options.impl, rules.placeholders(first, at, tmpdir()));
  const cases = manifest.cases.map(item => {
    const normative = item.normative === true;
    if (item.pending) return { id: item.id, normative, outcome: "skipped", durationMs: 0, diff: { skipped: item.pending } };
    if (selected && !selected.test(item.id)) return { id: item.id, normative, outcome: "skipped", durationMs: 0, diff: { skipped: "not selected by --cases" } };
    return runCase(options.cls, item, { root, impl: options.impl, timeoutMs }, schemas);
  });
  const inputs = manifest.cases.filter(item => !item.pending).flatMap(item => rules.inputs(item, at));
  return {
    suiteVersion: SUITE_VERSION,
    specVersion: SPEC_VERSION,
    class: options.cls,
    fixtureSetDigest: fixtureSetDigest(root, [path, ...inputs]),
    implementation: options.implementation,
    environment: { os: `${process.platform} ${release()}`, runtime: `node ${process.version}` },
    runAt: new Date().toISOString(),
    cases,
    ...summarize(cases)
  };
}

/** A command-backed probe uses the same subprocess timeout and isolation as the fixture runner. */
function probeDriver(impl, timeoutMs) {
  if (!impl.includes("{probe}")) throw new UsageError("a host probe --impl must use {probe}");
  expandTemplate(impl, { probe: "turn" });
  return id => {
    const run = invoke(expandTemplate(impl, { probe: id }), timeoutMs);
    if (run.error?.code === "ETIMEDOUT") throw new Error("host probe driver timed out");
    if (run.error || run.signal || run.status !== 0) throw new Error("host probe driver did not exit cleanly");
    return JSON.parse(run.stdout);
  };
}

async function runProbeCase(item, subject, selected, observe) {
  const base = { id: item.id, normative: false, hostVersion: subject.hostVersion, durationMs: 0 };
  if (!observe || (selected && !selected.test(item.id))) {
    const reason = !observe ? "no host observation driver was supplied" : "not selected by --cases";
    return { ...base, outcome: "not-run", diff: { reason } };
  }
  if (item.unobservable.includes(subject.host)) {
    const reason = item.id === "stream" ? "not governed: stream" : "not observable through this AMC host integration";
    return { ...base, outcome: "not-observable", diff: { reason } };
  }
  const started = process.hrtime.bigint();
  let outcome;
  let reason;
  try {
    const transcript = await observe(item.id);
    if (typeof transcript?.notRun === "string" && /^[ -~]{1,200}$/.test(transcript.notRun) && transcript.notRun.trim()) {
      outcome = "not-run";
      reason = transcript.notRun;
    } else {
      reason = judgeHostProbe(item.id, transcript);
      outcome = reason === null ? "pass" : "fail";
    }
  } catch {
    // The driver may handle private host payloads. Its exception text does not belong in results.
    outcome = "fail";
    reason = "host observation driver did not return a usable transcript";
  }
  const durationMs = Number((process.hrtime.bigint() - started) / 1_000_000n);
  return { ...base, durationMs, outcome, diff: reason === null ? null : { reason } };
}

const PROBE_MANIFEST = "spec/conformance/v1/host-probes.json";

function loadProbeManifest(root) {
  const maxBytes = 16 * 1024;
  let fd;
  try {
    fd = openSync(resolve(root, PROBE_MANIFEST), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) throw new Error("expected a file");
    const buffer = Buffer.alloc(maxBytes + 1);
    const count = readSync(fd, buffer, 0, buffer.length, 0);
    if (count > maxBytes) throw new Error("manifest is too large");
    const bytes = buffer.subarray(0, count);
    const { cases } = JSON.parse(bytes.toString("utf8"));
    if (!Array.isArray(cases) || cases.length !== HOST_PROBE_IDS.length || cases.some(item =>
      !HOST_PROBE_IDS.includes(item?.id) || !Array.isArray(item.unobservable) || item.unobservable.some(host => !HOSTS.includes(host))) ||
      new Set(cases.map(item => item.id)).size !== cases.length) throw new Error("manifest cases do not match the probe protocol");
    return { fixtures: cases, digest: sha256(`${sha256(bytes)}  ${PROBE_MANIFEST}\n`) };
  } catch {
    throw new UsageError("invalid host probe manifest");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Runs informative host probes within the adapter class, using trusted observation drivers.
 * @param {{ root?: string; host: string; hostVersion: string; double?: string | null; cases?: string;
 *   impl?: string; timeoutMs?: number }} options
 * @param {((id: string) => unknown) | undefined} [observe]
 */
export async function runHostProbes(options, observe) {
  const { host, hostVersion, double = null } = options;
  if (!HOSTS.includes(host)) throw new UsageError(`--probe-host must be one of ${HOSTS.join(", ")}`);
  if (!hostVersion?.trim()) throw new UsageError("--host-version is required for host probes");
  if (double !== null && !double.trim()) throw new UsageError("--probe-double must name the double");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) throw new UsageError("--timeout must be a positive number of milliseconds");
  const driver = observe ?? (options.impl ? probeDriver(options.impl, timeoutMs) : undefined);
  if (double !== null && !driver) throw new UsageError("--probe-double requires an observation driver");
  const { fixtures, digest } = loadProbeManifest(resolve(options.root ?? "."));
  const selected = options.cases ? globMatcher(options.cases) : null;
  const probeSubject = { host, hostVersion, double };
  const claimKind = double === null ? "self_reported" : "synthetic_example";
  const cases = [];
  const probeOutcomes = { pass: 0, fail: 0, "not-observable": 0, "not-run": 0 };
  for (const item of fixtures) {
    const result = await runProbeCase(item, probeSubject, selected, driver);
    cases.push(result);
    probeOutcomes[result.outcome]++;
  }
  return {
    suiteVersion: SUITE_VERSION,
    specVersion: SPEC_VERSION,
    class: "adapter",
    fixtureSetDigest: digest,
    implementation: { name: host, version: hostVersion, vendor: null, repository: null, language: null },
    environment: { os: `${process.platform} ${release()}`, runtime: `node ${process.version}` },
    runAt: new Date().toISOString(),
    cases,
    probeSubject,
    claimKind,
    summary: { normativePassed: 0, normativeTotal: 0, probeOutcomes },
    conformant: false
  };
}
