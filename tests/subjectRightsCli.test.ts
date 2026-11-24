import { Command } from "commander";
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import inquirer from "inquirer";
import { afterEach, expect, test, vi } from "vitest";
import { registerSessionCommands } from "../src/cli-session-commands.js";
import { registerDsarCommands } from "../src/cli-subject-rights-commands.js";
import * as workflow from "../src/vault/dsarWorkflow.js";
import { searchSessionSubjects } from "../src/session/sessionSubjectSearch.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";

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
  const { workspace, output, prompt } = operator([query]);
  vi.mocked(searchSessionSubjects).mockReturnValue({ rowsScanned: 50, sessionsScanned: 20, complete: false, omissions: ["history-limit"], hits: [], trustRoot: null });
  await cli.parseAsync(["node", "amc", "session", "search", "-", "--json"]);
  expect(searchSessionSubjects).toHaveBeenCalledWith(workspace, [query], undefined);
  expect(prompt).toHaveBeenCalledWith({ input: process.stdin, output: process.stderr });
  expect(JSON.parse(String(output.mock.calls[0]?.[0]))).toMatchObject({ complete: false, omissions: ["history-limit"] });
  expect(JSON.stringify(output.mock.calls)).not.toContain(query);
  expect(process.exitCode).toBe(1);
});

test("human search output escapes row references and explains the trust pin", async () => {
  const { cli } = program();
  registerSessionCommands(cli);
  const { workspace, output } = operator();
  const fingerprint = "a".repeat(64);
  vi.mocked(searchSessionSubjects).mockReturnValue({
    rowsScanned: 1, sessionsScanned: 1, complete: true, omissions: [], trustRoot: { monitorFingerprint: fingerprint, anchored: true },
    hits: [{ sessionId: "fixture\u202E-session", eventId: "fixture-event", eventHash: "b".repeat(64),
      field: "blob", matchKind: "exact", identifierIndex: 0, wholeField: true }]
  });
  await cli.parseAsync(["node", "amc", "session", "search", "operator-query", "--expect-monitor", fingerprint]);
  expect(searchSessionSubjects).toHaveBeenCalledExactlyOnceWith(workspace, ["operator-query"], fingerprint);
  const printed = String(output.mock.calls[0]?.[0]);
  expect(printed).toContain("Monitor fingerprint matched.");
  expect(printed).toContain("fixture\\u202e-session");
  expect(printed).not.toContain("operator-query");
});

function dsarCommand() {
  const { cli } = program();
  registerDsarCommands(cli.command("vault"));
  return (args: readonly string[]) => cli.parseAsync(["node", "amc", "vault", "dsar", ...args, "--json"]);
}

test.each([
  { args: ["open", "access"], call: "openSubjectRequest", input: ["access", ["identifier-fixture"]] },
  { args: ["search", "fixture"], call: "searchSubjectRequest", input: ["fixture", ["identifier-fixture"]] },
  { args: ["review", "fixture", "--exclude", "0:duplicate"], call: "reviewSubjectRequest", input: ["fixture", [{ hit: 0, reason: "duplicate" }]] },
  { args: ["request-erasure-approval", "fixture", "--agent", "default"], call: "requestSubjectErasureApproval", input: ["fixture", "default"] },
  { args: ["export", "fixture"], call: "exportSubjectRequest", input: ["fixture", ["identifier-fixture"], "synthetic-recipient-passphrase"] },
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
  expect(JSON.parse(String(output.mock.calls[0]?.[0]))).toEqual(receipt);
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
  await dsarCommand()(args);
  expect(process.exitCode).toBe(1);
  expect(JSON.stringify(output.mock.calls)).not.toContain("private-data-fixture");
  expect(JSON.parse(readFileSync(result, "utf8"))).toEqual({ subject: "private-data-fixture" });
});

test("legacy CLI keeps request tracking without echoing identifiers", async () => {
  const { output } = operator();
  const fixture = "legacy-subject-fixture";
  await dsarCommand()(["submit", "--subject", fixture]);
  const { request } = JSON.parse(String(output.mock.calls[0]?.[0]));
  await dsarCommand()(["status", request.requestId]);
  await dsarCommand()(["complete", request.requestId]);
  await dsarCommand()(["list"]);
  expect(output.mock.calls.map(call => String(call[0])).join("\n")).not.toContain(fixture);
  expect(JSON.parse(String(output.mock.calls[2]?.[0])).request.status).toBe("awaiting-fulfilment");
});

test("a saved access export is retrieved without prompting for replacement credentials", async () => {
  const { workspace, prompt } = operator();
  vi.mocked(workflow.readSubjectRequest).mockReturnValueOnce({ access: { packageSha256: "a".repeat(64) } } as never);
  vi.mocked(workflow.exportSubjectRequest).mockReturnValueOnce({ report: { state: "access" }, package: { fixture: true } } as never);
  await dsarCommand()(["export", "fixture"]);
  expect(prompt).not.toHaveBeenCalled();
  expect(workflow.exportSubjectRequest).toHaveBeenCalledExactlyOnceWith(workspace, "fixture", [], "");
});

test("malformed exclusions are refused without printing the supplied text", async () => {
  const { output } = operator();
  const excluded = "unknown-private-fixture";
  await dsarCommand()(["review", "fixture", "--exclude", "0:" + excluded]);
  expect(workflow.reviewSubjectRequest).not.toHaveBeenCalled();
  expect(JSON.parse(String(output.mock.calls[0]?.[0]))).toMatchObject({ ok: false, error: expect.stringContaining("hit number") });
  expect(JSON.stringify(output.mock.calls)).not.toContain(excluded);
});
