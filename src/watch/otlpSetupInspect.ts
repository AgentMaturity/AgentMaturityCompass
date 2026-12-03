import { closeSync, constants, fstatSync, openSync, opendirSync, readSync, realpathSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import { traceExporterHints } from "../observability/otelEnvConfig.js";

const stacks = [
  { name: "TypeScript / JavaScript", manifests: ["package.json"], extensions: [".js", ".cjs", ".mjs", ".ts", ".mts", ".cts", ".tsx", ".jsx"],
    dependency: /@opentelemetry\//, imported: /(?:from\s+|require\s*\(\s*|import\s*)["']@opentelemetry\//,
    registration: /\b(?:sdk\.start\s*\(|\w+\.register\s*\(|setGlobalTracerProvider\s*\()/, launch: /(?:--require|--import|-r)\s+@opentelemetry\/auto-instrumentations-node/,
    recipe: "For a new application, start one NodeSDK with an OTLP trace exporter before loading the application. If an SDK already starts, configure its existing exporter." },
  { name: "Python", manifests: ["pyproject.toml", "requirements.txt", "setup.py", "setup.cfg", "Pipfile"], extensions: [".py"],
    dependency: /opentelemetry[-_]?(?:api|sdk|exporter|instrumentation)/i, imported: /(?:from|import)\s+opentelemetry\b/,
    registration: /\b(?:set_tracer_provider|add_span_processor)\s*\(/, launch: /\bopentelemetry-instrument\s+/,
    recipe: "For a new application, use the Python SDK with one tracer provider, batch processor and OTLP trace exporter. Keep an existing opentelemetry-instrument launcher." },
  { name: "Java", manifests: ["pom.xml", "build.gradle", "build.gradle.kts"], extensions: [".java", ".kt"],
    dependency: /io\.opentelemetry/, imported: /import\s+io\.opentelemetry\./,
    registration: /\b(?:buildAndRegisterGlobal|setTracerProvider|addSpanProcessor)\s*\(/, launch: /-javaagent:[^\s]*opentelemetry/i,
    recipe: "For a new service, configure the Java agent or a single SDK provider. For an existing JVM agent or SDK, configure its OTLP exporter in place." },
  { name: "Go", manifests: ["go.mod"], extensions: [".go"], dependency: /go\.opentelemetry\.io\/otel/,
    imported: /"go\.opentelemetry\.io\/otel(?:\/|")/,
    registration: /\b(?:otel\.SetTracerProvider|(?:sdktrace|trace)\.With(?:Batcher|Syncer))\s*\(/, launch: null,
    recipe: "For a new service, attach one OTLP trace exporter to the SDK tracer provider and shut it down on exit. For an instrumented service, reuse its processor." }
];
const omit = new Set(["node_modules", "vendor", "build", "dist", "target", "coverage", "out", "venv", "__pycache__", "test", "tests", "fixtures", "examples"]);
const limits = { entries: 3000, files: 400, bytes: 5 * 1024 * 1024, fileBytes: 96 * 1024, depth: 6 };
const launchFiles = new Set(["Dockerfile", "Procfile", "compose.yml", "compose.yaml", "docker-compose.yml", "docker-compose.yaml"]);
interface Findings { manifests: string[]; dependencies: string[]; imports: string[]; registration: string[]; launcher: string[] }
function add(list: string[], value: string): void { if (list.length < 8 && !list.includes(value)) list.push(value); }

/** Inspect bounded source text only. Never evaluate an application, import its packages or disclose configuration values. */
export function inspectOtlpApplication(directory: string, env: NodeJS.ProcessEnv = process.env) {
  const root = realpathSync(directory);
  const found: Findings[] = stacks.map(() => ({ manifests: [], dependencies: [], imports: [], registration: [], launcher: [] }));
  let entries = 0, files = 0, bytes = 0, incomplete = false;
  const pending = [{ path: root, depth: 0 }];
  while (pending.length && entries < limits.entries && files < limits.files && bytes < limits.bytes) {
    const location = pending.shift()!;
    const handle = opendirSync(location.path);
    try {
      for (let entry = handle.readSync(); entry; entry = handle.readSync()) {
        if (++entries > limits.entries || files >= limits.files || bytes >= limits.bytes) { incomplete = true; break; }
        if (entry.name.startsWith(".") || omit.has(entry.name) || entry.isSymbolicLink()) continue;
        const path = join(location.path, entry.name);
        if (entry.isDirectory()) {
          if (location.depth < limits.depth) pending.push({ path, depth: location.depth + 1 });
          else incomplete = true;
          continue;
        }
        if (!entry.isFile()) continue;
        const relevant = stacks.filter(stack => stack.manifests.includes(entry.name) || stack.extensions.includes(extname(entry.name)) || launchFiles.has(entry.name));
        if (!relevant.length) continue;
        const label = relative(root, path).replaceAll(/[\x00-\x1f\x7f]/g, "?");
        let fd: number | undefined;
        try {
          fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
          const stat = fstatSync(fd);
          if (!stat.isFile()) continue;
          const size = Math.min(stat.size, limits.fileBytes, limits.bytes - bytes);
          if (size < stat.size) incomplete = true;
          const data = Buffer.alloc(size);
          const read = readSync(fd, data, 0, size, 0);
          files++; bytes += read;
          const body = data.toString("utf8", 0, read).replace(/^\s*(?:\/\/|#|\*)[^\n]*/gm, "");
          for (const stack of relevant) {
            const facts = found[stacks.indexOf(stack)]!;
            if (stack.manifests.includes(basename(path))) {
              add(facts.manifests, label);
              if (stack.dependency.test(body)) add(facts.dependencies, label);
            }
            if (stack.extensions.includes(extname(path)) && stack.imported.test(body)) {
              add(facts.imports, label);
              if (stack.registration.test(body)) add(facts.registration, label);
            }
            if (stack.launch?.test(body)) add(facts.launcher, label);
          }
        } catch { incomplete = true; } finally { if (fd !== undefined) closeSync(fd); }
      }
    } finally { handle.closeSync(); }
  }
  const profiles = stacks.flatMap((stack, i) => {
    const facts = found[i]!;
    const option = stack.name === "Java" ? "JAVA_TOOL_OPTIONS" : stack.name === "TypeScript / JavaScript" ? "NODE_OPTIONS" : null;
    if (option && stack.launch?.test(env[option] ?? "")) add(facts.launcher, option);
    if (!facts.manifests.length && !facts.imports.length && !facts.launcher.length) return [];
    const registered = facts.registration.length > 0 || facts.launcher.length > 0;
    const status = registered ? "existing-registration-hint" : facts.imports.length || facts.dependencies.length ? "instrumentation-present" : "manifest-only";
    return [{ stack: stack.name, status, evidence: facts, recipe: registered ? "Reuse the existing provider and exporter. Confirm the active launch command before routing a copy to the loopback collector." : stack.recipe }];
  });
  const hints = traceExporterHints(env);
  const disabled = /^(1|true|yes|on)$/i.test(env.OTEL_SDK_DISABLED?.trim() ?? "") || env.OTEL_TRACES_EXPORTER?.trim().toLowerCase() === "none";
  const route = disabled ? "disabled" : hints.protocol === "http/json" ? "direct-json-if-supported-by-exporter" : "use-loopback-collector";
  return { profiles, incomplete: incomplete || pending.length > 0, filesRead: files, ...hints, route, receipt: "unverified",
    credential: "hook:observe lease scoped to workspace, agent and project; keep bearer material in a private file",
    next: disabled ? "Enable traces in the application before checking its first receipt." : profiles.length > 1 ? "Select one service directory and inspect it again." : "Use otel-setup probe to verify a synthetic route, or verify an actual application trace ID." };
}
