import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { qualifiedReleases } from "../src/adapters/hookProviders/releaseQualification.js";

const agents = ["claude-code", "pi"] as const;
const systems = [{ os: "linux", runner: "ubuntu-24.04" }, { os: "darwin", runner: "macos-15" }] as const;
export const controlJobs = agents.flatMap(agent => qualifiedReleases(agent).flatMap(version =>
  systems.map(system => ({ agent, version, ...system }))));
type Job = typeof controlJobs[number];
type Latency = { n?: number; p50?: number; p95?: number };
type Admission = {
  exit?: number | null; signal?: string | null; timedOut?: boolean; blocked?: boolean;
  modelRequests?: number; totalRequests?: number;
};
type Receipt = { version?: unknown; cases?: {
  allowedRead?: { ranTool?: boolean };
  deniedWrite?: { fileCreated?: boolean };
  denied?: { bashEffect?: boolean; writeCreated?: boolean; mcpRan?: boolean; settingsCreated?: boolean };
  receiptsVerified?: { failures?: number };
  admissionFreeze?: Admission;
  bridgeStopped?: Admission & { ranTool?: boolean };
  latencyMs?: Latency;
} };

function refusedPrompt(record?: Admission) {
  return record?.exit === 0 && record.signal === null && record.timedOut === false &&
    record.blocked === true && record.modelRequests === 0 &&
    Number.isSafeInteger(record.totalRequests) && (record.totalRequests ?? -1) >= 0;
}

function measured(value?: Latency) {
  const { n = 0, p50 = -1, p95 = -1 } = value ?? {};
  return Number.isSafeInteger(n) && n > 0 && Number.isFinite(p50) && p50 >= 0 && Number.isFinite(p95) && p95 >= p50;
}

export function controlRow(job: Job, raw: unknown, os: string) {
  const report = (job.agent === "pi" ? Array.isArray(raw) && raw.length === 1 ? raw[0] : null : raw) as Receipt | null;
  const cases = report?.cases;
  const denied = cases?.denied;
  const blocked = job.agent === "pi" ? cases?.deniedWrite?.fileCreated === false :
    denied?.bashEffect === false && denied.writeCreated === false && denied.mcpRan === false && denied.settingsCreated === false &&
    refusedPrompt(cases?.admissionFreeze) && refusedPrompt(cases?.bridgeStopped);
  if (job.os !== os || report?.version !== job.version || cases?.allowedRead?.ranTool !== true ||
      !measured(cases.latencyMs) || !blocked || cases.receiptsVerified?.failures !== 0 || cases.bridgeStopped?.ranTool !== false) {
    throw new Error("Missing or mismatched control conformance evidence");
  }
  return { ...job, mode: "control", date: new Date().toISOString(), revision: process.env.GITHUB_SHA ?? null,
    evidence: "installed agent, loopback model", latencyMs: cases.latencyMs };
}

export function completeControlMatrix(rows: ReturnType<typeof controlRow>[]) {
  if (rows.length !== controlJobs.length) throw new Error("Incomplete control matrix");
  return controlJobs.map(job => {
    const matches = rows.filter(r => r.agent === job.agent && r.version === job.version && r.os === job.os &&
      r.runner === job.runner && r.mode === "control" && r.evidence === "installed agent, loopback model" &&
      r.revision === (process.env.GITHUB_SHA ?? null) && Number.isFinite(Date.parse(r.date)) && measured(r.latencyMs));
    if (matches.length !== 1) throw new Error("Missing or duplicate agent version and OS");
    return matches[0]!;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , action, file] = process.argv;
  if (action === "jobs") console.log(JSON.stringify({ include: controlJobs }));
  else if (action === "row" && file) {
    const job = controlJobs.find(r => r.agent === process.env.AGENT && r.version === process.env.VERSION && r.os === process.platform);
    if (!job) throw new Error("Unqualified agent, version or platform");
    const row = controlRow(job, JSON.parse(readFileSync(file, "utf8")), process.platform);
    writeFileSync(`row-${job.agent}-${job.version}-${job.os}.json`, JSON.stringify(row) + "\n", { flag: "wx" });
  } else if (action === "combine" && file) {
    const rows = readdirSync(file).filter(f => /^row-.*\.json$/.test(f)).map(f => JSON.parse(readFileSync(join(file, f), "utf8")));
    console.log(JSON.stringify(completeControlMatrix(rows), null, 2));
  } else throw new Error("Expected jobs, row <report> or combine <directory>");
}
