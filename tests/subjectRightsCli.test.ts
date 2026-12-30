import { Command } from "commander";
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import inquirer from "inquirer";
import { afterEach, expect, test, vi } from "vitest";
import { registerSessionCommands } from "../src/cli-session-commands.js";
import { registerDsarCommands } from "../src/cli-subject-rights-commands.js";
import { setMode } from "../src/mode/mode.js";
import * as workflow from "../src/vault/dsarWorkflow.js";
import { searchSessionSubjects } from "../src/session/sessionSubjectSearch.js";
import { AGENT_ENV_MARKERS, askToUnlockForSigning } from "../src/vault/operatorContext.js";
import * as vaultState from "../src/vault/vault.js";
import { UNANSWERED, unanswered } from "./helpers/terminalAnswers.js";

vi.mock("../src/vault/dsarWorkflow.js");
vi.mock("../src/session/sessionSubjectSearch.js");

const originalExit = process.exitCode;
const workspaces: string[] = [];

afterEach(() => {
  process.exitCode = originalExit;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  for (const workspace of workspaces.splice(0)) rmSync(workspace, { recursive: true, force: true });
});

function program() {
  const errors: string[] = [];
  const cli = new Command().exitOverride().configureOutput({ writeOut: () => {}, writeErr: line => errors.push(line) });
  return { cli, errors };
}

function operator(values: readonly string[] = []) {
  const workspace = mkdtempSync(join(tmpdir(), "amc-subject-rights-cli-"));
  workspaces.push(workspace);
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, undefined);
  vi.spyOn(process, "stdin", "get").mockReturnValue({ isTTY: true } as typeof process.stdin);
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
  const replies = [...values];
  const prompt = vi.spyOn(inquirer, "createPromptModule").mockReturnValue(
    (() => Promise.resolve({ value: replies.shift() })) as unknown as ReturnType<typeof inquirer.createPromptModule>
  );
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  return { workspace, output, error, prompt };
}

test("session search refuses an agent before touching history and keeps the query out of JSON and errors", async () => {
  const { cli, errors } = program();
  registerSessionCommands(cli);
  vi.stubEnv(AGENT_ENV_MARKERS[0]!, "fixture");
  vi.spyOn(process, "stdin", "get").mockReturnValue({ isTTY: true } as typeof process.stdin);
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const query = "private-fixture@example.invalid";
  await cli.parseAsync(["node", "amc", "session", "search", query, "--json"]);
  expect(output.mock.calls).toHaveLength(1);
  expect(JSON.parse(String(output.mock.calls[0]?.[0]))).toMatchObject({ ok: false, error: "Run this command yourself from a terminal in owner mode." });
  expect(JSON.stringify([output.mock.calls, errors])).not.toContain(query);
  expect(process.exitCode).toBe(1);
  expect(searchSessionSubjects).not.toHaveBeenCalled();
});

test("the existing vault DSAR family presents signed workflow commands with JSON", async () => {
  const { cli } = program();
  const vault = cli.command("vault");
  registerDsarCommands(vault);
  const paths = vault.commands.find(command => command.name() === "dsar")?.commands ?? [];
  for (const name of ["submit", "status", "list", "complete", "open", "search", "review", "request-erasure-approval",
    "export", "erase", "rectification-note", "close", "report", "open-access-package"]) {
    expect(paths.find(command => command.name() === name)?.options.map(option => option.long), name).toContain("--json");
  }
});

test("a private search writes omissions to JSON without printing the query and exits incomplete", async () => {
  const { cli } = program();
  registerSessionCommands(cli);
  const query = "private-search-incomplete";
  const { workspace, output, error, prompt } = operator([query]);
  vi.mocked(searchSessionSubjects).mockReturnValue({ rowsScanned: 50, sessionsScanned: 20, rowsChecked: 51, sessionsChecked: 0,
    peakEventRows: null, complete: false, omissions: ["history-limit"], coverageFailures: ["history-limit"],
    contentOmissions: [], hits: [], trustRoot: null });
  await cli.parseAsync(["node", "amc", "session", "search", "-", "--json"]);
  expect(searchSessionSubjects).toHaveBeenCalledWith(workspace, [query], undefined, undefined);
  expect(prompt).toHaveBeenCalledWith({ input: process.stdin, output: process.stderr });
  expect(JSON.parse(String(output.mock.calls[0]?.[0]))).toMatchObject({ complete: false, omissions: ["history-limit"] });
  expect(JSON.stringify(output.mock.calls)).not.toContain(query);
  expect(error).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
});

test("a private question without an answer is named as that, and searches nothing", async () => {
  const { cli } = program();
  registerSessionCommands(cli);
  const { error, prompt } = operator();
  prompt.mockReturnValue((() => Promise.reject(unanswered())) as unknown as ReturnType<typeof inquirer.createPromptModule>);
  await cli.parseAsync(["node", "amc", "session", "search", "-"]);
  expect(error.mock.calls.flat()).toEqual([UNANSWERED]);
  expect(searchSessionSubjects).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
});

test("human search coverage names quarantined sessions whose content was not searched", async () => {
  const { cli } = program();
  registerSessionCommands(cli);
  const { output } = operator(["private-fixture-query"]);
  vi.mocked(searchSessionSubjects).mockReturnValue({ rowsScanned: 3, sessionsScanned: 1, rowsChecked: 4, sessionsChecked: 3,
    peakEventRows: null, complete: false, omissions: ["quarantined-sessions"], coverageFailures: [],
    quarantinedSessions: ["archived-session-1", "archived-session-2"], contentOmissions: [{ code: "quarantined-sessions", count: 2, rows: [] }], hits: [], trustRoot: null });
  await cli.parseAsync(["node", "amc", "session", "search", "-"]);
  const printed = String(output.mock.calls[0]?.[0]);
  expect(printed).toContain("2 quarantined sessions were skipped. AMC did not search their content.");
  expect(printed).toContain("archived-session-1, archived-session-2");
  expect(printed).not.toContain("private-fixture-query");
  expect(process.exitCode).toBe(1);
});

test("a history refusal names the verification issue instead of a safety limit", async () => {
  const { cli } = program();
  registerSessionCommands(cli);
  const { output } = operator(["private-fixture-query"]);
  const historyRefusal = "TAMPERED: Session fixture has a legacy seal after the session seal format cutover.";
  vi.mocked(searchSessionSubjects).mockReturnValue({ rowsScanned: 0, sessionsScanned: 0, rowsChecked: 4, sessionsChecked: 2,
    peakEventRows: null, complete: false, omissions: ["history-unverified"], coverageFailures: ["history-unverified"],
    historyRefusal, contentOmissions: [], hits: [], trustRoot: null });
  await cli.parseAsync(["node", "amc", "session", "search", "-"]);
  const printed = String(output.mock.calls[0]?.[0]);
  expect(printed).toContain(historyRefusal);
  expect(printed).not.toContain("retry with --deadline-ms");
  expect(process.exitCode).toBe(1);
});

test("passes a raised deadline through both search commands and exits incomplete", async () => {
  const { cli } = program();
  const { workspace, output } = operator(["deadline-fixture", "deadline-fixture"]);
  registerSessionCommands(cli);
  registerDsarCommands(cli.command("vault"));
  vi.mocked(searchSessionSubjects).mockReturnValue({ complete: false, omissions: ["time-limit"], hits: [], rowsScanned: 3,
    sessionsScanned: 1, rowsChecked: 4, sessionsChecked: 0, peakEventRows: 1, trustRoot: null,
    coverageFailures: ["time-limit"], contentOmissions: [] });
  await cli.parseAsync(["node", "amc", "session", "search", "-", "--json", "--deadline-ms", "12000"]);
  expect(searchSessionSubjects).toHaveBeenCalledExactlyOnceWith(workspace, ["deadline-fixture"], undefined, 12000);
  expect(process.exitCode).toBe(1);
  process.exitCode = 0;
  output.mockClear();
  vi.mocked(workflow.searchSubjectRequest).mockReturnValue({ search: { complete: false } } as never);
  await cli.parseAsync(["node", "amc", "vault", "dsar", "search", "fixture", "--deadline-ms", "12000", "--json"]);
  expect(workflow.searchSubjectRequest).toHaveBeenCalledExactlyOnceWith(workspace, "fixture", ["deadline-fixture"], 12000);
  expect(process.exitCode).toBe(1);
});

test("refuses an out-of-range deadline before prompting for a private identifier", async () => {
  const { cli } = program();
  const { output, prompt } = operator();
  registerSessionCommands(cli);
  await cli.parseAsync(["node", "amc", "session", "search", "-", "--deadline-ms", "120001", "--json"]);
  expect(JSON.parse(String(output.mock.calls[0]?.[0]))).toEqual({ ok: false, error: "Choose a search time limit from 1 to 120,000 milliseconds." });
  expect(prompt).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
});

test("human search output escapes row references and explains the trust pin", async () => {
  const { cli } = program();
  registerSessionCommands(cli);
  const { workspace, output, error } = operator();
  const fingerprint = "a".repeat(64);
  vi.mocked(searchSessionSubjects).mockReturnValue({
    rowsScanned: 1, sessionsScanned: 1, rowsChecked: 1, sessionsChecked: 1, peakEventRows: 1,
    complete: true, omissions: [], coverageFailures: [], contentOmissions: [], trustRoot: { monitorFingerprint: fingerprint, anchored: true },
    hits: [{ sessionId: "fixture\u202E-session", eventId: "fixture-event", eventHash: "b".repeat(64),
      field: "blob", matchKind: "exact", identifierIndex: 0, wholeField: true }]
  });
  await cli.parseAsync(["node", "amc", "session", "search", "operator-query", "--expect-monitor", fingerprint]);
  expect(searchSessionSubjects).toHaveBeenCalledExactlyOnceWith(workspace, ["operator-query"], fingerprint, undefined);
  const printed = String(output.mock.calls[0]?.[0]);
  expect(printed).toContain("Monitor fingerprint matched.");
  expect(printed).toContain("fixture\\u202e-session");
  expect(printed).not.toContain("operator-query");
  expect(error).toHaveBeenCalledExactlyOnceWith(
    "A search argument is visible to other processes and can be saved in shell history. Use amc session search - to enter it privately.");
});

function dsarCommand() {
  const { cli } = program();
  registerDsarCommands(cli.command("vault"));
  return (args: readonly string[]) => cli.parseAsync(["node", "amc", "vault", "dsar", ...args, "--json"]);
}

test.each([
  { args: ["open", "access"], call: "openSubjectRequest", input: ["access", ["identifier-fixture"]] },
  { args: ["search", "fixture"], call: "searchSubjectRequest", input: ["fixture", ["identifier-fixture"], undefined] },
  { args: ["review", "fixture", "--exclude", "0:duplicate"], call: "reviewSubjectRequest", input: ["fixture", [{ hit: 0, reason: "duplicate" }]] },
  { args: ["review", "fixture", "--acknowledge-omissions"], call: "reviewSubjectRequest", input: ["fixture", [], true] },
  { args: ["request-erasure-approval", "fixture", "--agent", "default", "--session-token-file", "requester.token"],
    call: "requestSubjectErasureApproval", input: ["fixture", "default", "requester.token"] },
  { args: ["export", "fixture"], call: "exportSubjectRequest", input: ["fixture", ["identifier-fixture"], "synthetic-recipient-passphrase", undefined] },
  { args: ["erase", "fixture"], call: "eraseSubjectRequest", input: ["fixture"] },
  { args: ["rectification-note", "fixture", "manual-follow-up"], call: "recordSubjectRectificationNote", input: ["fixture", "manual-follow-up"] },
  { args: ["close", "fixture"], call: "closeSubjectRequest", input: ["fixture"] },
  { args: ["report", "fixture"], call: "readSubjectRequest", input: ["fixture"] }
] as const)("routes $call to signed workflow with private input", async ({ args, call, input }) => {
  const passphrase = "synthetic-recipient-passphrase";
  const { workspace, output } = operator(["identifier-fixture", passphrase, passphrase]);
  const receipt = { state: "fixture" };
  vi.mocked(workflow[call]).mockReturnValue(receipt as never);
  await dsarCommand()(args);
  expect(workflow[call]).toHaveBeenCalledExactlyOnceWith(workspace, ...input);
  const result = JSON.parse(String(output.mock.calls[0]?.[0]));
  expect(result).toMatchObject(receipt);
  if (call === "exportSubjectRequest") expect(result.packageDescription).toContain("signed index of where the identifier occurs");
});

test("decrypts only to a new private file and preserves an existing destination", async () => {
  const passphrase = "synthetic-recipient-passphrase";
  const { workspace, output } = operator([passphrase, passphrase]);
  const pack = join(workspace, "packet.json"), key = join(workspace, "public.pem"), result = join(workspace, "private.json");
  writeFileSync(pack, '{"fixture":1}');
  writeFileSync(key, "pinned-key-fixture");
  vi.mocked(workflow.openSubjectAccessPackage).mockReturnValue({ subject: "private-data-fixture" });
  const args = ["open-access-package", pack, "--public-key", key, "--out", result];
  await dsarCommand()(args);
  expect(workflow.openSubjectAccessPackage).toHaveBeenCalledWith(workspace, { fixture: 1 }, passphrase, "pinned-key-fixture");
  expect(JSON.parse(readFileSync(result, "utf8"))).toEqual({ subject: "private-data-fixture" });
  expect(lstatSync(result).mode & 0o777).toBe(0o600);
  expect(JSON.parse(String(output.mock.calls[0]?.[0])).packageDescription).toContain("amc session export");
  await dsarCommand()(args);
  expect(process.exitCode).toBe(1);
  expect(JSON.stringify(output.mock.calls)).not.toContain("private-data-fixture");
  expect(JSON.parse(readFileSync(result, "utf8"))).toEqual({ subject: "private-data-fixture" });
});

async function nonInteractiveLegacy() {
  const { workspace, output, error } = operator();
  vi.spyOn(process, "stdin", "get").mockReturnValue({ isTTY: false } as typeof process.stdin);
  vi.stubEnv("HOME", workspace);
  vi.stubEnv("AMC_HOME", join(workspace, "amc-home"));
  vi.stubEnv("AMC_NO_AUTO_REBUILD", "1");
  vi.stubEnv("NO_COLOR", "1");
  vi.resetModules();
  const fatal = await import("../src/runtime/fatalDiagnostic.js");
  vi.spyOn(fatal, "installFatalHandlers").mockImplementation(() => {});
  const preflight = vi.spyOn(await import("../src/vault/passphraseFile.js"), "unlockWithPassphraseFile");
  // cli.ts starts parsing on import. Capture its real program and run each case with its hooks registered.
  const registration: { cli?: Command } = {};
  const parse = vi.spyOn(Command.prototype, "parseAsync").mockImplementationOnce(function (this: Command) {
    registration.cli = this;
    return Promise.resolve(this);
  });
  await import("../src/cli.js");
  parse.mockRestore();
  const registered = registration.cli;
  if (registered === undefined) throw new Error("The CLI did not register its Commander program.");
  return {
    workspace, preflight,
    storePath: join(workspace, ".amc", "vault", "dsar", "requests.json"),
    auditPath: join(workspace, ".amc", "vault", "dsar", "audit.jsonl"),
    run: async (...args: string[]) => {
      output.mockClear();
      error.mockClear();
      process.exitCode = 0;
      await registered.parseAsync(["vault", ...args], { from: "user" });
      return { lines: output.mock.calls.map(fields => fields.join(" ")), errors: error.mock.calls.map(fields => fields.join(" ")),
        exit: process.exitCode };
    }
  };
}

test("legacy JSON commands preserve request shapes and identifiers without a terminal", async () => {
  const { run, storePath, auditPath, preflight } = await nonInteractiveLegacy();
  const subject = "legacy-characterisation-fixture";
  // d49969d7f~1:src/cli.ts:21379-21381
  const submitted = JSON.parse((await run("dsar", "submit", "--subject", subject, "--json")).lines[0]!);
  const id = submitted.request.requestId;
  expect(submitted).toEqual({ request: {
    requestId: id, subject, type: "access", status: "pending", createdTs: expect.any(Number),
    updatedTs: expect.any(Number), completedTs: null
  }, storePath, auditPath });
  // d49969d7f~1:src/cli.ts:21397-21399
  expect(JSON.parse((await run("dsar", "status", id, "--json")).lines[0]!)).toEqual(submitted);
  // d49969d7f~1:src/cli.ts:21416-21418
  expect(JSON.parse((await run("dsar", "list", "--json")).lines[0]!)).toEqual({ requests: [submitted.request], storePath, auditPath });
  // d49969d7f~1:src/cli.ts:21462-21472
  expect(JSON.parse((await run("dsar-status", "--json")).lines[0]!)).toEqual({
    total: 1, pending: 1, complete: 0, requests: [submitted.request], storePath, auditPath
  });
  // d49969d7f~1:src/cli.ts:21439-21441
  expect(JSON.parse((await run("dsar", "complete", id, "--json")).lines[0]!)).toEqual({
    ...submitted, request: { ...submitted.request, status: "awaiting-fulfilment", updatedTs: expect.any(Number) }
  });
  expect(preflight).toHaveBeenCalledTimes(5);
}, 120_000);

test("legacy text follows the pre-C13 CLI formatting and errors without a terminal", async () => {
  const { run, storePath, auditPath } = await nonInteractiveLegacy();
  const subject = "legacy-text-fixture";
  // d49969d7f~1:src/cli.ts:21419-21423
  expect((await run("dsar", "list")).lines).toEqual(["\nDSAR requests", "  No DSAR requests found.", `  Store: ${storePath}`]);
  const submitted = (await run("dsar", "submit", "--subject", subject)).lines;
  const id = submitted[1]?.slice("  Request ID: ".length);
  // d49969d7f~1:src/cli.ts:21382-21387
  expect(submitted).toEqual(["\nDSAR request submitted", `  Request ID: ${id}`, "  Type: access",
    "  Status: pending", `  Store: ${storePath}`, `  Audit: ${auditPath}`]);
  // d49969d7f~1:src/cli.ts:21400-21406
  expect((await run("dsar", "status", id!)).lines).toEqual(["\nDSAR request status", `  Request ID: ${id}`,
    `  Subject: ${subject}`, "  Type: access", "  Status: pending", expect.stringMatching(/^  Created: .*Z$/), expect.stringMatching(/^  Updated: .*Z$/)]);
  // d49969d7f~1:src/cli.ts:21425-21429
  expect((await run("dsar", "list")).lines).toEqual(["\nDSAR requests", `  ${id} access      pending    ${subject}`, `  Store: ${storePath}`, `  Audit: ${auditPath}`]);
  // d49969d7f~1:src/cli.ts:21474-21477
  expect((await run("dsar-status")).lines).toEqual(["\n🔒  DSAR Status", "Pending Requests: 1", "Complete Requests: 0", `Store: ${storePath}`]);
  // d49969d7f~1:src/cli.ts:21446-21452
  expect((await run("dsar", "complete", id!)).lines).toEqual([`DSAR request awaiting fulfilment: ${id}`,
    "  AMC recorded the request but did not access, export or erase any data.",
    "  Complete the data work in your systems, then record it here.", `  Audit: ${auditPath}`]);
  // d49969d7f~1:src/cli.ts:21407,21453,21388 forward the original DSAR errors.
  expect((await run("dsar", "status", "missing-request")).errors).toEqual(["DSAR request not found: missing-request"]);
  expect((await run("dsar", "complete", "missing-request")).errors).toEqual(["DSAR request not found: missing-request"]);
  expect((await run("dsar", "submit", "--subject", " ")).errors).toEqual(["DSAR subject is required."]);
  expect(process.exitCode).toBe(1);
}, 120_000);

test.each(["agent marker", "agent mode"] as const)("the real legacy DSAR commands refuse an %s", async (caller) => {
  const { run, workspace, storePath, auditPath } = await nonInteractiveLegacy();
  const subject = "synthetic-legacy-subject";
  const { request: { requestId } } = JSON.parse((await run("dsar", "submit", "--subject", subject, "--json")).lines[0]!);
  const paths = [storePath, auditPath];
  const prior = paths.map(path => readFileSync(path, "utf8"));
  if (caller === "agent marker") vi.stubEnv("CODEX_SANDBOX", "fixture");
  else setMode(workspace, "agent");
  for (const args of [["dsar", "submit", "--subject", subject], ["dsar", "status", requestId],
    ["dsar", "list"], ["dsar", "complete", requestId], ["dsar-status"]]) {
    expect(await run(...args, "--json"), args[1] ?? args[0]).toEqual({
      exit: 1, lines: [], errors: ["Legacy DSAR commands are available to people and owner scripts only."]
    });
  }
  expect(paths.map(path => readFileSync(path, "utf8"))).toEqual(prior);
}, 120_000);

test.each([["erase", "eraseSubjectRequest"], ["report", "readSubjectRequest"]] as const)(
  "%s displays interrupted absence with the recovered flag and explanation", async (command, call) => {
    const { output } = operator();
    const { cli } = program();
    registerDsarCommands(cli.command("vault"));
    const entry = { status: "interrupted-absence", reason: "spill-absence-after-interruption", recovered: true,
      message: "absent after an interrupted attempt; AMC cannot confirm that this request removed it" };
    vi.mocked(workflow[call]).mockReturnValue({ erasure: { entries: [entry] } } as never);
    for (const format of [[], ["--json"]]) {
      output.mockClear();
      await cli.parseAsync(["node", "amc", "vault", "dsar", command, "fixture", ...format]);
      expect(JSON.parse(String(output.mock.calls[0]?.[0]))).toEqual({ erasure: { entries: [entry] } });
    }
  });

test("an incorrect inline vault passphrase yields the signed command's plain refusal", async () => {
  const { cli } = program();
  const { workspace, output, prompt } = operator();
  const wrong = "synthetic-wrong-inline-passphrase";
  vi.stubEnv("AMC_VAULT_PASSPHRASE", wrong);
  vi.spyOn(vaultState, "vaultExists").mockReturnValue(true);
  vi.spyOn(vaultState, "vaultStatus").mockReturnValue({ ...vaultState.vaultStatus(workspace), unlocked: false });
  vi.spyOn(vaultState, "unlockVault").mockImplementation(() => { throw new Error(`fixture raw error with ${wrong}`); });
  cli.hook("preAction", () => askToUnlockForSigning(workspace, "vault dsar open"));
  registerDsarCommands(cli.command("vault"));
  await cli.parseAsync(["node", "amc", "vault", "dsar", "open", "access", "--json"]);
  expect(JSON.parse(String(output.mock.calls[0]?.[0]))).toEqual({
    ok: false, error: "The vault did not open with AMC_VAULT_PASSPHRASE. Check the passphrase and try again."
  });
  expect(prompt).not.toHaveBeenCalled();
  expect(workflow.openSubjectRequest).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
});

test("a saved access export is retrieved without prompting for replacement credentials", async () => {
  const { workspace, prompt } = operator();
  vi.mocked(workflow.readSubjectRequest).mockReturnValueOnce({ access: { packageSha256: "a".repeat(64) } } as never);
  vi.mocked(workflow.exportSubjectRequest).mockReturnValueOnce({ report: { state: "access" }, package: { fixture: true } } as never);
  await dsarCommand()(["export", "fixture"]);
  expect(prompt).not.toHaveBeenCalled();
  expect(workflow.exportSubjectRequest).toHaveBeenCalledExactlyOnceWith(workspace, "fixture", [], "", undefined);
});

test("malformed exclusions are refused without printing the supplied text", async () => {
  const { output } = operator();
  const excluded = "unknown-private-fixture";
  await dsarCommand()(["review", "fixture", "--exclude", "0:" + excluded]);
  expect(workflow.reviewSubjectRequest).not.toHaveBeenCalled();
  expect(JSON.parse(String(output.mock.calls[0]?.[0]))).toMatchObject({ ok: false, error: expect.stringContaining("hit number") });
  expect(JSON.stringify(output.mock.calls)).not.toContain(excluded);
});
