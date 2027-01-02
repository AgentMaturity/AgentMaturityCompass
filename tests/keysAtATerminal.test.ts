/**
 * A person types a command in a folder whose keys are closed. AMC asks for them, and then the command does its work. The
 * built command in a real terminal, in a folder that bare `amc` made and in one with a passphrase of the person's own.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { STUB_PROVIDER_MODEL } from "../src/agent/stubProvider.js";
import { acceptLabelsAsPerson } from "../src/eval/labelProvenance.js";
import { loadEvalSuite } from "../src/eval/suiteLoader.js";
import { ledgerDekPath } from "../src/ledger/encryption/dataKeys.js";
import { destinationRegistryPath } from "../src/residency/destinationRegistry.js";
import { legalHoldRegistryRoot } from "../src/residency/legalHoldRegistry.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { blobCurrentKeyPath } from "../src/storage/blobs/blobKeys.js";
import { sha256Hex } from "../src/utils/hash.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { initWorkspace } from "../src/workspace.js";
import { setUpFolder } from "./helpers/askFolder.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const driver = fileURLToPath(new URL("./fixtures/nativeInteractiveTasksPty.py", import.meta.url));
const suites = fileURLToPath(new URL("../examples/eval-suites", import.meta.url));
const OWN = "a-passphrase-of-this-person";
/** Only the beginning of the question: a narrow terminal breaks it in the middle of a word. */
const QUESTION = { bare: "signs with the keys of this folder", own: "signs with the vault keys" };
type Kind = keyof typeof QUESTION;
let root = "";
const folder = (kind: Kind): string => join(root, kind);

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-keys-terminal-")));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
  setUpFolder(folder("bare"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", OWN);
  initWorkspace({ workspacePath: folder("own"), trustBoundaryMode: "isolated", startingRules: true });
  vi.unstubAllEnvs();
}, 60_000);
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

/** The person's own shell: neither of the two variables for the passphrase, and no agent around it. */
const shell = (more: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ ...process.env, ...Object.fromEntries(AGENT_ENV_MARKERS.map(marker => [marker, ""])),
  AMC_VAULT_PASSPHRASE: "", AMC_VAULT_PASSPHRASE_FILE: "", AMC_VAULT_REMEMBER: "0", NO_COLOR: "1", FORCE_COLOR: "0", TERM: "dumb", ...more });

async function typed(kind: Kind, words: string, actions: { waitFor: string; send?: string }[], more?: NodeJS.ProcessEnv): Promise<{ code: number; output: string }> {
  const cwd = folder(kind), env = shell(more), child = spawn("python3", [driver], { cwd, env, stdio: "pipe", shell: false });
  let stdout = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => { stdout += text; });
  child.stdin.end(JSON.stringify({ cwd, command: [process.execPath, cli, ...words.split(" ").map(word => word.replace("{suites}", suites))], env, actions, waitSeconds: 150 }));
  await new Promise(done => child.once("close", done));
  const result = JSON.parse(stdout) as { code: number; output: string; failure: string | null };
  if (result.failure) throw new Error(`${result.failure}\n${result.output}`);
  return { code: result.code, output: result.output.replaceAll(/\s+/g, " ") };
}

test("nobody is asked without a terminal or under an agent, and nothing is opened", async () => {
  for (const words of ["badge", "legal-hold --init"]) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...words.split(" ")], { cwd: folder("bare"), encoding: "utf8", input: "y\n", env: shell() });
    expect(status).toBe(1);
    expect(`${stdout}${stderr}`).not.toContain(QUESTION.bare);
    const { code, output } = await typed("bare", words, [], { CLAUDECODE: "1" });
    expect(code).toBe(1);
    expect(output).not.toContain(QUESTION.bare);
  }
}, 120_000);

test("connect asks about the keys before offering a mode", async () => {
  const command = "connect --print-cmd", mode = "How should this agent run?";
  const back = await typed("bare", command, [{ waitFor: QUESTION.bare, send: "n\r" }]);
  expect(back.code).toBe(1);
  expect(back.output).toContain("Nothing connected.");
  expect(back.output).not.toContain(mode);
  const result = await typed("bare", command, [{ waitFor: QUESTION.bare, send: "y\r" }, { waitFor: mode, send: "\r" }]);
  expect(result.code).toBe(0);
  expect(result.output.indexOf(QUESTION.bare)).toBeLessThan(result.output.indexOf(mode));
  expect(result.output.split("? " + mode)).toHaveLength(2);
  expect(result.output).toContain("amc supervise");
}, 120_000);

test("one Ctrl+C at the passphrase stops an agent run", async () => {
  const { output, code } = await typed("own", `agent-loop run hello --provider stub --model ${STUB_PROVIDER_MODEL}`, [{ waitFor: WORDS_QUESTION, send: "\u0003" }]);
  expect(output).not.toContain(QUESTION.own);
  expect(output).not.toContain("agent-loop verify");
  expect(code).toBe(3);
}, 180_000);

function checkClosed(words: string, more?: NodeJS.ProcessEnv): void {
  const { status, stderr } = spawnSync(process.execPath, [cli, ...words.split(" ")], { cwd: folder("own"), encoding: "utf8", input: "", env: shell(more) });
  expect.soft(stderr, words).toContain("The keys of this folder are closed");
  expect.soft(stderr, words).toContain("AMC_VAULT_PASSPHRASE_FILE");
  expect.soft(stderr, words).not.toMatch(/TAMPERED|does not verify|does not match its evidence/);
  expect.soft(status, words).toBe(words.startsWith("harness") ? 3 : 1);
}

test("a folder without words has nothing to open, so only the command that signs asks", async () => {
  expect([blobCurrentKeyPath(folder("own")), ledgerDekPath(folder("own"))].filter(existsSync)).toEqual([]);
  for (const words of ["verify", "session verify", "told", "sessions list"]) expect((await typed("own", words, [])).output, words).not.toContain(WORDS_QUESTION);
  const { output } = await typed("own", `agent-loop run hello --provider stub --model ${STUB_PROVIDER_MODEL}`, [{ waitFor: WORDS_QUESTION, send: `${OWN}\r` }]);
  expect(output).toContain("agent-loop verify");
  const id = /agent-loop verify ([0-9a-f-]{36})/.exec(output)?.[1] ?? "";
  checkClosed(`harness verify ${id}`);
  const next = await typed("own", `agent-loop run again --provider stub --model ${STUB_PROVIDER_MODEL}`, [{ waitFor: WORDS_QUESTION, send: `${OWN}\r` }]);
  const second = /agent-loop verify ([0-9a-f-]{36})/.exec(next.output)?.[1] ?? "";
  checkClosed(`harness verify ${second}`);
  // A second, different file in place of a signed one must still stop the check as a mismatch.
  const paths = readNativeSessionEvents(folder("own"), id).flatMap(row => row.payload_path ? [join(folder("own"), row.payload_path)] : []);
  const last = paths[paths.length - 1]!, saved = readFileSync(last);
  try {
    writeFileSync(last, readFileSync(paths[0]!));
    for (const session of [id, second]) {
      const result = spawnSync(process.execPath, [cli, "harness", "verify", session], { cwd: folder("own"), encoding: "utf8", input: "", env: shell() });
      expect(result.stderr).toContain("does not verify");
      expect(result.status).toBe(1);
    }
  } finally { writeFileSync(last, saved); }
  expect((await typed("own", "verify", [], { AMC_NO_SIGN: "1" })).output, "unsigned mode opens no words").not.toContain(WORDS_QUESTION);
}, 180_000);

test("a command that only looks asks nothing and does its work", async () => {
  for (const [words, done] of [["trust freshness", "Trust Summary"], ["gateway verify-config", "Gateway config signature valid"]] as const) {
    const { code, output } = await typed("bare", words, []);
    expect(output, words).not.toContain(QUESTION.bare);
    expect(output, words).toContain(done);
    expect(code, words).toBe(0);
  }
}, 60_000);

test("a no signs nothing and ends the command", async () => {
  const register = legalHoldRegistryRoot(folder("bare")), files = (): unknown => existsSync(register) && readdirSync(register, { recursive: true }), before = files();
  const { code, output } = await typed("bare", "legal-hold --init", [{ waitFor: QUESTION.bare, send: "n\r" }]);
  expect(code).toBe(1);
  expect(output).toContain("Nothing changed. AMC signed nothing, because you answered no. To go on, type amc legal-hold again and answer y.");
  expect(files()).toEqual(before);
}, 120_000);

test("without an answer a measurement goes on unsigned and says so", async () => {
  const { code, output } = await typed("own", "run --score-only", [{ waitFor: QUESTION.own, send: "\r" }]);
  expect(code).toBe(0);
  expect(output).toContain("AMC measured but could not sign the result, because the keys of this folder are locked.");
}, 120_000);

test.each([
  ["badge", "bare", "maturity=no level yet"],
  ["badge", "own", "maturity=no level yet"],
  ["legal-hold --init", "own", "Legal hold registry ready"],
  ["budgets reset --agent default --accept-unknown", "bare", "Accepted: model requests"],
  ["explain AMC-1.1 --not-applicable elsewhere", "own", "is marked as not applying to default"],
  ["quickscore --auto", "bare", "Self-reported"],
  ["sandbox downloads empty", "own", "download"],
  ["run --score-only", "own", "Lifecycle artifact"],
  ["eval suite run {suites}/stub-smoke/suite.yaml", "bare", "recorded as EVAL_SUITE_RUN"]
] as const)("amc %s in a folder of the kind %s asks for the keys and then does its work", async (words, kind, done) => {
  const { output } = await typed(kind, words, [{ waitFor: QUESTION[kind], send: `${kind === "bare" ? "y" : OWN}\r` }, { waitFor: done }]);
  expect(output).not.toMatch(/Vault locked|are locked|again and answer|amc vault unlock/);
}, 120_000);

test("the keys come before the command writes a file", async () => {
  const results = join(root, "results.json"), baseline = join(root, "baseline.json"), yes = { waitFor: QUESTION.bare, send: "y\r" }, no = { waitFor: QUESTION.bare, send: "n\r" };
  await typed("bare", `eval suite run {suites}/stub-smoke/suite.yaml --out ${results}`, [yes]);
  expect((await typed("bare", `eval suite baseline ${results} --out ${baseline}`, [no])).output).toContain("To go on, type amc eval suite baseline again and answer y.");
  expect(existsSync(baseline)).toBe(false);
  expect((await typed("bare", `eval suite baseline ${results} --out ${baseline}`, [yes])).code).toBe(0);
}, 180_000);

test("a person who accepts labels types the passphrase there, so only a calibration alone asks for the keys", async () => {
  const demo = "{suites}/evaluator-demo/suite.yaml", [labels] = loadEvalSuite(demo.replace("{suites}", suites)).labelSets.values();
  const accepts = await typed("bare", `eval suite calibrate ${demo} --accept-labels ${labels!.sha256}`, [{ waitFor: "Type accept", send: "accept\r" }, { waitFor: "typed for this command", send: "wrong\r" }]);
  expect(accepts.output).toContain("does not open this workspace's vault");
  expect(accepts.output).not.toContain(QUESTION.bare);
  await acceptLabelsAsPerson(labels!, 50, folder("bare"), async () => null, { env: shell() });
  const alone = await typed("bare", `eval suite calibrate ${demo}`, [{ waitFor: QUESTION.bare, send: "n\r" }]);
  expect(alone.output).toContain("To go on, type amc eval suite calibrate again and answer y.");
}, 180_000);

test("a loop that is measured, shown and exported opens the keys each time", async () => {
  const signs = { waitFor: QUESTION.own, send: `${OWN}\r` }, files = "--suite {suites}/evolve-stub/suite.yaml --safety-suite {suites}/evolve-stub/safety.yaml --persona-file {suites}/evolve-stub/baseline-persona.txt";
  const pinned = { AMC_EXPECTED_MONITOR_FINGERPRINT: sha256Hex(readFileSync(join(folder("own"), ".amc/keys/monitor_ed25519.pub"))) }; // an export needs a signing key that a person confirmed
  for (const [words, asks, done] of [
    [`evolve run ${files} --loop-id try --generations 1 --population 1`, signs, "next: amc evolve show try"],
    ["evolve show try", { ...signs, waitFor: WORDS_QUESTION }, "signature and evidence verified"],
    ["evolve export try", signs, "Exported loop try"]
  ] as const) {
    const { code, output } = await typed("own", words, [asks], pinned);
    expect(output, words).toContain(done);
    expect(code, words).toBe(0);
    if (words === "evolve show try") {
      checkClosed(words, pinned);
      checkClosed("evolve export try", pinned);
    }
  }
  // What a reviewer sees of a proposal stands in no locked record.
  const review = await typed("own", "evolve show try --approval none", []);
  expect(review.output).not.toContain(WORDS_QUESTION);
  expect(review.output).toContain("no evolved persona of loop try was proposed in this workspace");
}, 480_000);

/** They read the words of a chat. AMC names most of them itself, on the page What changed and below an answer. */
const READERS = ["session changes", "session rewind {chat} --to-turn 0 --dry-run", "session compact {chat} --list", "session replay-request {chat}",
  `session spill-read amc-spill:v2:${"a".repeat(64)}:${"b".repeat(32)}-made-up`, "session verify", "agent-loop verify {chat}", "harness verify {chat}",
  "harness diff {chat} {chat}", "told {chat}", "verify", "verify all", "evidence verify"];
/** They also sign, so the person says yes to the keys. */
const SIGNERS = ["session recover {chat}", "session anchor {chat}"];
const WORDS_QUESTION = "Passphrase of this folder";
const LOCKED = /vault unlock|payload authentication|payloads not evaluated|TAMPERED|(?:is|are) locked|could not read|hash-chain: SKIP|harness record is not used/;

test.each(["bare", "own"] as const)("a command that reads a chat opens its words in a folder of the kind %s", async kind => {
  const answer = kind === "own" ? [{ waitFor: WORDS_QUESTION, send: `${OWN}\r` }] : [];
  const run = await typed(kind, `agent-loop run hello --provider stub --model ${STUB_PROVIDER_MODEL}`, answer);
  const chat = /agent-loop verify ([0-9a-f-]{36})/.exec(run.output)?.[1] ?? "";
  for (const words of READERS) {
    const { output } = await typed(kind, words.replaceAll("{chat}", chat), answer);
    expect(output, words).not.toMatch(LOCKED);
    expect(output.includes(WORDS_QUESTION), words).toBe(kind === "own");
  }
  for (const words of SIGNERS) {
    const { output } = await typed(kind, words.replace("{chat}", chat), [{ waitFor: QUESTION[kind], send: `${kind === "bare" ? "y" : OWN}\r` }]);
    expect(output, words).not.toMatch(LOCKED);
  }
  expect((await typed(kind, "harness diff ./one.json ./two.json", [])).output).not.toContain(WORDS_QUESTION); // two files need no keys
}, 240_000);

test("a script is not asked for the words, and AMC says that it did not read them", () => {
  const { status, stdout } = spawnSync(process.execPath, [cli, "session", "verify"], { cwd: folder("own"), encoding: "utf8", input: `${OWN}\n`, env: shell() });
  expect(status).toBe(1);
  expect(stdout).toContain("payloads not evaluated");
}, 60_000);

test("a list of places is signed after a yes, and a no writes no part of it", async () => {
  const signed = destinationRegistryPath(folder("bare")), written = join(root, "places.yaml"), region = "region: { jurisdiction: US, code: us-laptop }, transferBasis: null";
  writeFileSync(written, `schemaVersion: amc.residency-destinations/v1
profile: { path: .amc/residency/profile.yaml, storageUrl: "http://localhost/amc" }
destinations: [{ destinationId: this-laptop, match: { hosts: [localhost] }, channels: [storage], ${region} }]
rules: [{ ruleId: us-only, controlId: made-up-01, appliesTo: { dataClasses: [health], jurisdictions: [US] }, allowedJurisdictions: [US], acceptsTransferBasis: false }]
`);
  const no = await typed("bare", `residency init --file ${written}`, [{ waitFor: QUESTION.bare, send: "n\r" }]);
  expect(no.output).toContain("AMC signed nothing, because you answered no. To go on, type amc residency init again and answer y.");
  expect(existsSync(signed)).toBe(false);
  const yes = await typed("bare", `residency init --file ${written}`, [{ waitFor: QUESTION.bare, send: "y\r" }, { waitFor: "Wrote and signed" }]);
  expect(yes.code, yes.output).toBe(0);
}, 120_000);
