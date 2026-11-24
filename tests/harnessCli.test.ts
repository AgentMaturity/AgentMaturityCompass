import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSessionHarness } from "../src/a4/assembleBuild.js";
import { registerHarnessCommands } from "../src/cli-harness-commands.js";
import { registerSessionCommands } from "../src/cli-session-commands.js";
import { composeNativeAgent } from "../src/agent/nativeAgentComposition.js";
import { STUB_PROVIDER_ID, STUB_PROVIDER_MODEL, stubProviderRoute, stubProviderTransport } from "../src/agent/stubProvider.js";
import { EMPTY_TOOL_SEAM } from "../src/agent/toolSeam.js";
import { HarnessCliError, renderDiff, renderShownHarness, resolveHarnessRef, showHarness, verifyHarness } from "../src/harness/harnessCli.js";
import { diffHarnessRecords } from "../src/harness/harnessRecord.js";
import { openLedger } from "../src/ledger/ledger.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import { agentPromptProfile } from "../src/prompt/agentPromptProfile.js";
import { SessionService } from "../src/session/sessionService.js";
import { initWorkspace } from "../src/workspace.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

const dirs: string[] = [];
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); process.exitCode = undefined; for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function workspace(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-harness-cli-")));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-harness-cli-home-")));
  dirs.push(dir, home);
  vi.stubEnv("AMC_HOME", home);
  initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
  trustFolderForTest(dir);
  return dir;
}
/** One closed session composed on the stub route, as `agent-loop run` leaves it. */
function session(dir: string): string {
  const service = new SessionService(dir);
  const registry = new AdapterRegistry();
  registry.register(stubProviderRoute());
  composeNativeAgent({ session: service, open: { agentId: "default", harnessVersion: "test", compositionDigest: "c".repeat(64), policyDigest: "p".repeat(64) },
    prompt: { profile: agentPromptProfile({ workspace: dir, agentId: "default", persona: "Persona." }) },
    route: { providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL, params: {} }, tools: () => EMPTY_TOOL_SEAM,
    makeLlm: (bound: SessionService) => new LlmRuntime({ session: bound, registry, transport: stubProviderTransport(), credentials: {
      resolve: () => null, describe: () => ({ configured: false, source: null, writable: false }),
      set: async () => { throw new Error("fixture never writes credentials"); }, unset: async () => false } }) });
  service.close({ reason: "completed" });
  return service.sessionId;
}
function skill(dir: string, name: string): void {
  mkdirSync(join(dir, ".amc", "skills", name), { recursive: true });
  writeFileSync(join(dir, ".amc", "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: demo\n---\nbody\n`);
}
async function cli(dir: string, ...args: string[]): Promise<string> {
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  const out: string[] = [];
  vi.spyOn(console, "log").mockImplementation((text: string) => { out.push(text); });
  vi.spyOn(console, "error").mockImplementation((text: string) => { out.push(text); });
  const program = new Command().exitOverride();
  registerHarnessCommands(program);
  await program.parseAsync(["node", "amc", "harness", ...args]);
  return out.join("\n");
}

describe("amc harness show | diff | verify (HP-35)", () => {
  it("show prints the workspace part and its digest, which equals the workspace part a session records", async () => {
    const dir = workspace();
    const shown = showHarness(dir, "default");
    expect(renderShownHarness(shown).join("\n")).toContain(`Workspace part digest: ${shown.workspaceDigest}`);
    const id = session(dir);
    expect((await resolveHarnessRef(dir, id)).record.workspace).toEqual(shown.record.workspace);
    const json = JSON.parse(await cli(dir, "show", "--json"));
    expect(json.workspaceDigest).toBe(shown.workspaceDigest);
    expect(await cli(dir, "show")).toContain("shell sandbox");
  });

  it("diff of two sessions names exactly the component that changed between them", async () => {
    const dir = workspace();
    const first = session(dir);
    skill(dir, "deploy");
    const second = session(dir);
    const [a, b] = [await resolveHarnessRef(dir, first), await resolveHarnessRef(dir, second)];
    expect(diffHarnessRecords(a.record, b.record).changed).toEqual(["skills"]);
    const text = await cli(dir, "diff", first, second);
    expect(text).toContain("Changed: skills.");
    expect(await cli(dir, "diff", first, first)).toContain("Same harness");
    expect(JSON.parse(await cli(dir, "diff", b.digest, first, "--json"))).toMatchObject({ changed: ["skills"], a: { digest: b.digest } });
  });

  it("diff reads a record written by show --json, comparing the workspace part only", async () => {
    const dir = workspace();
    const id = session(dir);
    const file = join(dir, "shown.json");
    writeFileSync(file, await cli(dir, "show", "--json"));
    const shown = await resolveHarnessRef(dir, file);
    const lines = renderDiff(shown, await resolveHarnessRef(dir, id), diffHarnessRecords(shown.record, (await resolveHarnessRef(dir, id)).record));
    expect(lines.join("\n")).toContain("Not compared (one side has no session part): model,");
    writeFileSync(file, "{\"not\":\"a record\"}");
    await expect(resolveHarnessRef(dir, file)).rejects.toThrow(/is not a harness record/);
  });

  it("verify recomputes the workspace part and names what no longer matches", async () => {
    const dir = workspace();
    const id = session(dir);
    expect(await verifyHarness(dir, id)).toMatchObject({ matches: true, changed: [] });
    skill(dir, "deploy");
    const result = await verifyHarness(dir, id);
    expect(result).toMatchObject({ matches: false, changed: ["skills"] });
    expect(result.notRecomputed).toContain("model");
    expect(await cli(dir, "verify", id)).toContain("No longer matches this workspace: skills.");
    expect(process.exitCode).toBe(1);
  });

  it("refuses a session that does not verify, one with no record and an unknown digest, in words", async () => {
    const dir = workspace();
    const id = session(dir);
    await expect(resolveHarnessRef(dir, "f".repeat(64))).rejects.toThrow(/No session in this workspace recorded harness/);
    await expect(resolveHarnessRef(dir, "no-such-session")).rejects.toThrow(HarnessCliError);
    const ledger = openLedger(dir);
    try {
      ledger.db.exec("DROP TRIGGER IF EXISTS protect_evidence_immutable; DROP TRIGGER IF EXISTS no_update_evidence;");
      ledger.db.prepare(`UPDATE evidence_events SET meta_json = replace(meta_json, '"agentId":"default"', '"agentId":"tampered"') WHERE session_id = ? AND meta_json LIKE '%HARNESS_RECORD%'`).run(id);
    } finally { ledger.close(); }
    expect(await cli(dir, "verify", id)).toContain("does not verify, so its harness record is not used");
    expect(process.exitCode).toBe(1);
  });

  it("A4 Review names the harness a build session ran with, from its verified rows; status none without a record", async () => {
    const dir = workspace();
    const id = session(dir);
    const digest = (await resolveHarnessRef(dir, id)).digest;
    expect(buildSessionHarness(dir, id)).toEqual({ status: "recorded", digests: [digest], problems: [] });
    expect(buildSessionHarness(dir, "no-such-session")).toEqual({ status: "none" });
    const ledger = openLedger(dir);
    try {
      ledger.db.exec("DROP TRIGGER IF EXISTS protect_evidence_immutable; DROP TRIGGER IF EXISTS no_update_evidence;");
      ledger.db.prepare(`UPDATE evidence_events SET meta_json = replace(meta_json, '"agentId":"default"', '"agentId":"tampered"') WHERE session_id = ? AND meta_json LIKE '%HARNESS_RECORD%'`).run(id);
    } finally { ledger.close(); }
    expect(buildSessionHarness(dir, id)).toEqual({ status: "unverified" });
  });

  it("prints names and paths from files and rows with terminal controls escaped", async () => {
    const dir = workspace();
    const file = join(dir, "evil\u001b[31m.json");
    writeFileSync(file, await cli(dir, "show", "--json"));
    const text = await cli(dir, "diff", file, file);
    expect(text).toContain("evil\\u001b[31m.json");
    expect(text).not.toContain("\u001b");
    expect(await cli(dir, "diff", file, join(dir, "missing\u001b]0;x\u0007"))).not.toMatch(/[\u001b\u0007]/);
  });

  it("selects a session record by the digest recomputed from it, and names that digest", async () => {
    const dir = workspace();
    const id = session(dir);
    const found = await resolveHarnessRef(dir, id);
    const byDigest = await resolveHarnessRef(dir, found.digest);
    expect(byDigest.record).toEqual(found.record);
    expect(byDigest.digest).toBe(found.digest);
  });

  it("session show names the harness record in text and JSON", async () => {
    const dir = workspace();
    const id = session(dir);
    const digest = (await resolveHarnessRef(dir, id)).digest;
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((text: string) => { out.push(String(text)); });
    const run = async (...args: string[]) => {
      const program = new Command().exitOverride();
      registerSessionCommands(program);
      await program.parseAsync(["node", "amc", "session", "show", id, ...args]);
    };
    await run();
    expect(out.join("\n")).toContain(`Harness record: ${digest.slice(0, 16)}`);
    out.length = 0;
    await run("--json");
    expect(JSON.parse(out.join("\n")).harness).toEqual([expect.objectContaining({ harnessDigest: digest, problem: null })]);
  });

  it("L1/L4: a file that is not a record prints none of its content; a session id is resolved as such even when a file has its name", async () => {
    const dir = workspace();
    const id = session(dir);
    const secretFile = join(dir, "x.env");
    writeFileSync(secretFile, "API_KEY=sk-planted-file-secret\n");
    const text = await cli(dir, "diff", secretFile, id);
    expect(text).toContain("is not a JSON file this command can read");
    expect(text).not.toContain("API_KEY");
    writeFileSync(join(dir, id), "not a record");
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    expect((await resolveHarnessRef(dir, id)).label).toBe(`session ${id}`);
    await expect(resolveHarnessRef(dir, id, { file: true })).rejects.toThrow(/is not a JSON file|is not a harness record/);
  });

  it("show takes --credentials-home, diff takes --file, verify prints JSON, and an unexpected error is one plain line", async () => {
    const dir = workspace();
    const creds = realpathSync(mkdtempSync(join(tmpdir(), "amc-harness-cli-creds-")));
    dirs.push(creds);
    mkdirSync(join(creds, "skills", "credskill"), { recursive: true });
    writeFileSync(join(creds, "skills", "credskill", "SKILL.md"), "---\nname: credskill\ndescription: d\n---\nbody\n");
    expect(JSON.parse(await cli(dir, "show", "--credentials-home", creds, "--json")).record.workspace.skills).toEqual([expect.objectContaining({ name: "credskill" })]);
    writeFileSync(join(dir, "a"), await cli(dir, "show", "--json"));
    expect(await cli(dir, "diff", "a", "a", "--file")).toContain("Same harness");
    const id = session(dir);
    expect(JSON.parse(await cli(dir, "verify", id, "--json"))).toMatchObject({ sessionId: id, matches: true });
    vi.spyOn(process, "cwd").mockReturnValue(join(dir, "missing-folder"));
    const out: string[] = [];
    vi.spyOn(console, "error").mockImplementation((text: string) => { out.push(text); });
    const program = new Command().exitOverride();
    registerHarnessCommands(program);
    await program.parseAsync(["node", "amc", "harness", "verify", "x"]);
    expect(out.join("\n")).toMatch(/^(No session x|The harness record could not be read)/);
    expect(process.exitCode).toBe(1);
  });
});
