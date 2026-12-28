import { existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** UX-01: a folder bare `amc` set up moves to the `init --coding` setup in place, by a person, keeping keys and records. */
const faults = vi.hoisted(() => ({ afterFirewall: false, firewallRace: "", legacyStart: false, malformedLegacy: false, approvalPolicy: false, afterSigned: false, adoptedRow: false, afterVaultCommit: false, afterTerminal: "" }));
vi.mock("../src/approvals/approvalPolicyEngine.js", async (original) => {
  const real = await original<typeof import("../src/approvals/approvalPolicyEngine.js")>();
  return { ...real, createFirstApprovalPolicySync: (...args: Parameters<typeof real.createFirstApprovalPolicySync>) => {
    if (faults.approvalPolicy) { faults.approvalPolicy = false; throw new Error("injected crash while writing the approval policy"); }
    const ready = real.createFirstApprovalPolicySync(...args);
    if (faults.afterSigned) { faults.afterSigned = false; throw new Error("injected crash after signing"); }
    return ready;
  } };
});
vi.mock("../src/runtime/firewall.js", async (original) => {
  const real = await original<typeof import("../src/runtime/firewall.js")>();
  return { ...real, writeRuntimeFirewallPolicy: (...args: Parameters<typeof real.writeRuntimeFirewallPolicy>) => {
    const { workspace } = args[0];
    if (faults.firewallRace === "before") real.writeRuntimeFirewallPolicy({ workspace, mode: "block" });
    if (faults.firewallRace === "before-same") real.writeRuntimeFirewallPolicy({ workspace, mode: "warn" });
    const result = real.writeRuntimeFirewallPolicy(...args);
    if (faults.firewallRace === "after") real.writeRuntimeFirewallPolicy({ workspace, mode: "warn" });
    if (faults.afterFirewall) { faults.afterFirewall = false; throw new Error("injected crash after firewall commit"); }
    return result;
  } };
});
vi.mock("../src/ops/audit.js", async (original) => {
  const real = await original<typeof import("../src/ops/audit.js")>();
  return { ...real, appendOpsAuditEvent: (params: Parameters<typeof real.appendOpsAuditEvent>[0]) => {
    if (faults.adoptedRow && params.auditType === "WORKSPACE_CODING_SETUP_ADOPTED") { faults.adoptedRow = false; throw new Error("injected crash before the adopted row"); }
    if (faults.legacyStart && params.auditType === "WORKSPACE_CODING_SETUP_STARTED") {
      const old = { ...params.payload };
      if (faults.malformedLegacy) delete old.expectedApproval;
      delete old.vault;
      delete old.journalVersion;
      params = { ...params, payload: old };
      faults.legacyStart = false;
    }
    const receipt = real.appendOpsAuditEvent(params);
    if (faults.afterTerminal === params.auditType) { faults.afterTerminal = ""; throw new Error("injected crash after terminal record"); }
    return receipt;
  } };
});

vi.mock("../src/vault/passphraseStore.js", async (original) => {
  const real = await original<typeof import("../src/vault/passphraseStore.js")>();
  return { ...real, forgetVaultPassphrase: (...args: Parameters<typeof real.forgetVaultPassphrase>) => {
    if (faults.afterVaultCommit) { faults.afterVaultCommit = false; throw new Error("injected crash after vault commit"); }
    return real.forgetVaultPassphrase(...args);
  } };
});

import { boundKeyset, commitKeyset, keysetAnchoring, keysetRecoveryDir } from "../src/keys/keyset.js";
import { runStarterKit } from "../src/setup/starterKit.js";
import { vaultEnvelopeKeyIds } from "../src/vault/vault.js";
import { breakRowSignatures } from "./helpers/checkpointWorkspace.js";
import { defaultApprovalPolicy, initApprovalPolicy, loadVerifiedApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { listVerifiedUsers, usersConfigPath } from "../src/auth/authApi.js";
import { ensureInstantVaultMode } from "../src/cli/instantVaultMode.js";
import { defaultActionPolicy, initActionPolicy, loadActionPolicy } from "../src/governor/actionPolicyStore.js";
import { openLedger } from "../src/ledger/ledger.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { appendOpsAuditEvent } from "../src/ops/audit.js";
import { inspectRuntimeFirewallPolicy, loadRuntimeFirewallPolicy, writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { assertPersonAdopts, codingAdoptionBlockers, CODING_MOVE_PHRASE, hasCodingSetup, prepareCodingAdoption, readTypedLine, type CodingAdoptionIo } from "../src/setup/codingAdoption.js";
import { codingMoveInterrupted } from "../src/setup/codingMove.js";
import { startingToolsConfig, withWorkingYes } from "../src/setup/startingRules.js";
import { refuseForceOverCommittedKeys, runStarterInit } from "../src/setup/starterProfiles.js";
import { initToolsConfig, signToolsConfig, toolsConfigPath } from "../src/toolhub/toolhubValidators.js";
import { sha256Hex } from "../src/utils/hash.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { localVaultPassphrasePath } from "../src/vault/localPassphrase.js";
import { lockVault, vaultOpensWith } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

const OWNER = { username: "folder-owner", password: "folder-owner-password" };
const NEW_PASSPHRASE = "my own vault passphrase";
const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
const dirs: string[] = [];
const temp = (prefix: string): string => { const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix))); dirs.push(dir); return dir; };

/** The answers a person types; `phrase` is what they type at the confirmation. */
function typed(over: { phrase?: string | null; secret?: string; username?: string } = {}): CodingAdoptionIo & { lines: string[] } {
  const lines: string[] = [];
  return { lines, log: (line) => lines.push(line),
    line: async (prompt) => prompt.startsWith("Owner username") ? (over.username ?? OWNER.username) : over.phrase === undefined ? CODING_MOVE_PHRASE : over.phrase,
    secret: async () => over.secret ?? NEW_PASSPHRASE,
    newSecret: async (message) => (message.startsWith("Studio password") ? OWNER.password : NEW_PASSPHRASE) };
}

beforeEach(() => {
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, "");
  vi.stubEnv("AMC_NO_SIGN", "");
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
  vi.stubEnv("AMC_HOME", temp("amc-adopt-home-"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(temp("amc-adopt-ckpt-"), "checkpoints"));
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  faults.afterFirewall = false; faults.legacyStart = false;
  faults.firewallRace = ""; faults.malformedLegacy = false;
  faults.approvalPolicy = false; faults.afterSigned = false; faults.adoptedRow = false; faults.afterTerminal = ""; faults.afterVaultCommit = false;
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  if (tty) Object.defineProperty(process.stdin, "isTTY", tty); else delete (process.stdin as { isTTY?: boolean }).isTTY;
  for (const dir of dirs.splice(0)) { try { lockVault(dir); } catch { /* not a workspace */ } rmSync(dir, { recursive: true, force: true }); }
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** What bare `amc` makes: a vault sealed with a generated passphrase kept in .amc/local-vault-passphrase, and a record. */
function breakStartSignature(dir: string, startedEventId: string): void {
  const ledger = openLedger(dir);
  try { breakRowSignatures(dir, ledger.getEventById(startedEventId)!.session_id); }
  finally { ledger.close(); }
}

function menuWorkspace(): string {
  const dir = temp("amc-adopt-");
  ensureInstantVaultMode(dir);
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  appendOpsAuditEvent({ workspace: dir, auditType: "MENU_RECORD_BEFORE_ADOPTION", payload: { note: "an earlier record" } });
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
  return dir;
}

function audits(dir: string, passphrase?: string): Array<{ auditType: string; payload: Record<string, unknown> | null }> {
  if (passphrase !== undefined) vi.stubEnv("AMC_VAULT_PASSPHRASE", passphrase);
  const ledger = openLedger(dir);
  try {
    return ledger.getAllEvents().map((event) => {
      const auditType = (JSON.parse(event.meta_json) as { auditType?: string }).auditType ?? "";
      const read = passphrase === undefined ? null : readEventPayload(dir, event);
      return { auditType, payload: read?.status === "ok" && auditType.startsWith("WORKSPACE_") ? JSON.parse(read.bytes.toString("utf8")) : null };
    });
  } finally { ledger.close(); }
}
const types = (dir: string): string[] => audits(dir).map((row) => row.auditType);
const fileDigest = (path: string): string | null => (existsSync(path) ? sha256Hex(readFileSync(path)) : null);

describe("moving a menu workspace to the coding setup (UX-01)", () => {
  it("a menu workspace has nothing in the way, also after amc up wrote the default approval policy; changed or unreadable ones are named", () => {
    const dir = menuWorkspace();
    expect(codingAdoptionBlockers(dir)).toEqual([]);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", readFileSync(localVaultPassphrasePath(dir), "utf8").trim());
    initApprovalPolicy(dir);
    expect(codingAdoptionBlockers(dir)).toEqual([]);
    const changed = defaultApprovalPolicy();
    initApprovalPolicy(dir, { ...changed, approvalPolicy: { ...changed.approvalPolicy, actionClasses: { ...changed.approvalPolicy.actionClasses,
      WRITE_LOW: { ...changed.approvalPolicy.actionClasses.WRITE_LOW!, requiredApprovals: 2 } } } });
    expect(codingAdoptionBlockers(dir)).toEqual(["its approval policy was changed (.amc/approval-policy.yaml)"]);
    writeFileSync(join(dir, ".amc", "approval-policy.yaml"), "approvalPolicy: {version: 1, junk: true}\n");
    expect(codingAdoptionBlockers(dir)).toEqual(["its approval policy cannot be read (.amc/approval-policy.yaml)"]);
  });

  it("a workspace that has the starting rules moves too, and is not taken for a coding setup before that", async () => {
    const dir = menuWorkspace(), rules = () => loadActionPolicy(dir).actions.find((rule) => rule.actionClass === "WRITE_LOW")?.executeOnApproval;
    vi.stubEnv("AMC_VAULT_PASSPHRASE", readFileSync(localVaultPassphrasePath(dir), "utf8").trim());
    initToolsConfig(dir, startingToolsConfig());
    initActionPolicy(dir, withWorkingYes(defaultActionPolicy()));
    writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" });
    expect(rules()).toBe(true);
    expect(codingAdoptionBlockers(dir)).toEqual([]);
    const today = readFileSync(join(dir, ".amc", "tools.yaml"));
    writeFileSync(join(dir, ".amc", "tools.yaml"), readFileSync("tests/fixtures/default-tool-lists/2026-12-23.yaml"));
    signToolsConfig(dir);
    expect(codingAdoptionBlockers(dir), "the list that AMC wrote before it searched text").toEqual([]);
    writeFileSync(join(dir, ".amc", "tools.yaml"), today);
    signToolsConfig(dir);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
    expect((await runStarterInit(dir, "coding", false, [], typed()))?.readiness.ready).toBe(true);
    expect(hasCodingSetup(dir)).toBe(true);
    // An owner account, signed rules and a yes that works are what a new workspace has after "amc up". The shell is the difference.
    vi.stubEnv("AMC_VAULT_PASSPHRASE", NEW_PASSPHRASE);
    initToolsConfig(dir, startingToolsConfig());
    expect(hasCodingSetup(dir)).toBe(false);
    initToolsConfig(dir, { tools: { ...startingToolsConfig().tools, denyByDefault: false } });
    expect(codingAdoptionBlockers(dir)).toContain("its tool list was changed (.amc/tools.yaml)");
  });

  it("keeps the first person through an interrupted move, undo and setup", async () => {
    const dir = menuWorkspace();
    const { ensureFirstPerson } = await import("../src/auth/firstPerson.js");
    vi.stubEnv("AMC_VAULT_PASSPHRASE", readFileSync(join(dir, ".amc/local-vault-passphrase"), "utf8").trim());
    await ensureFirstPerson(dir);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
    const id = listVerifiedUsers(dir).users[0]!.userId;
    faults.approvalPolicy = true;
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("injected crash");
    expect(listVerifiedUsers(dir).users[0]!.userId).toBe(id);
    await runStarterInit(dir, "coding", false, [], typed());
    expect(listVerifiedUsers(dir).users[0]).toMatchObject({userId:id, username:"this-computer"});
    await runStarterInit(dir, "coding", false, [], typed());
    expect(listVerifiedUsers(dir).users[0]).toMatchObject({userId:id, username:OWNER.username});
    expect(verifyLedgerIntegrity(dir).ok).toBe(true);
  }, 120000);

  it("keeps the keys, the earlier records and a verifying chain, and records who moved it, at a terminal, and what was written", async () => {
    const dir = menuWorkspace();
    const monitor = readFileSync(join(dir, ".amc", "keys", "monitor_ed25519.pub"), "utf8");
    const report = await runStarterInit(dir, "coding", false, [], typed());
    expect(report?.readiness.ready).toBe(true);
    expect(readFileSync(join(dir, ".amc", "keys", "monitor_ed25519.pub"), "utf8"), "same monitor key").toBe(monitor);
    const rules = loadActionPolicy(dir).actions.filter((rule) => rule.actionClass === "WRITE_LOW" || rule.actionClass === "WRITE_HIGH");
    expect(rules.map((rule) => rule.executeOnApproval)).toEqual([true, true]);
    expect(existsSync(localVaultPassphrasePath(dir)), "the generated passphrase is gone").toBe(false);
    expect(vaultOpensWith(dir, NEW_PASSPHRASE), "the person's own passphrase opens the vault").toBe(true);
    expect(existsSync(join(dir, ".amc", "coding-move")), "no copies left").toBe(false);
    const rows = audits(dir, NEW_PASSPHRASE);
    expect(rows.map((row) => row.auditType)).toEqual(expect.arrayContaining(["MENU_RECORD_BEFORE_ADOPTION", "WORKSPACE_CODING_SETUP_STARTED", "WORKSPACE_CODING_SETUP_ADOPTED"]));
    const adopted = rows.find((row) => row.auditType === "WORKSPACE_CODING_SETUP_ADOPTED")!.payload!;
    expect(adopted).toMatchObject({ atTerminal: true, osAccount: expect.any(String), owner: OWNER.username });
    expect((adopted.written as Record<string, string | null>)["users.yaml"]).toBe(fileDigest(usersConfigPath(dir)));
    expect((adopted.written as Record<string, string | null>)["action-policy.yaml"]).toBe(fileDigest(join(dir, ".amc", "action-policy.yaml")));
    expect(verifyLedgerIntegrity(dir).ok).toBe(true);
  });

  it("takes every secret typed at the terminal, never from the environment or *_FILE variables", async () => {
    const dir = menuWorkspace();
    const planted = join(temp("amc-adopt-planted-"), "owner");
    writeFileSync(planted, "planted-owner-password", { mode: 0o600 });
    vi.stubEnv("AMC_BOOTSTRAP_OWNER_USERNAME", "planted-owner");
    vi.stubEnv("AMC_BOOTSTRAP_OWNER_PASSWORD", "planted-owner-password");
    vi.stubEnv("AMC_BOOTSTRAP_OWNER_PASSWORD_FILE", planted);
    await runStarterInit(dir, "coding", false, [], typed());
    expect(listVerifiedUsers(dir).users.map((user) => user.username)).toEqual([OWNER.username]);
  });

  it("refuses when AMC recognises an agent or signing is off, and nothing changes", async () => {
    const dir = menuWorkspace();
    vi.stubEnv("CLAUDECODE", "1");
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("this shell carries the agent marker CLAUDECODE");
    vi.stubEnv("CLAUDECODE", "");
    expect(() => assertPersonAdopts(dir, {}, { isTTY: false })).toThrow("stdin is not a terminal");
    vi.stubEnv("AMC_NO_SIGN", "1");
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("AMC_NO_SIGN=1 turns signing off");
    expect(existsSync(usersConfigPath(dir))).toBe(false);
    expect(existsSync(localVaultPassphrasePath(dir))).toBe(true);
    expect(types(dir)).not.toContain("WORKSPACE_CODING_SETUP_STARTED");
  });

  it.each([["y"], [""], ["yes"], ["move"], [null]])("typing %j instead of the phrase writes nothing", async (answer) => {
    const dir = menuWorkspace();
    const tools = fileDigest(toolsConfigPath(dir));
    expect(await runStarterInit(dir, "coding", false, [], typed({ phrase: answer }))).toBeNull();
    expect(existsSync(usersConfigPath(dir))).toBe(false);
    expect(fileDigest(toolsConfigPath(dir))).toBe(tools);
    expect(types(dir)).not.toContain("WORKSPACE_CODING_SETUP_STARTED");
  });

  it("the confirmation is read from the terminal as typed: an empty line or the end of input is no, only the phrase is yes", async () => {
    const answer = async (input: string | null) => {
      const stream = new PassThrough();
      const reading = readTypedLine("> ", stream, new PassThrough());
      if (input === null) stream.end(); else stream.write(input);
      return reading;
    };
    expect(await answer("\n")).toBe("");
    expect(await answer(null)).toBeNull();
    expect(await answer(`${CODING_MOVE_PHRASE}\n`)).toBe(CODING_MOVE_PHRASE);
    const dir = menuWorkspace();
    const stream = new PassThrough();
    const io = { ...typed(), line: (prompt: string) => prompt.startsWith("To move") ? readTypedLine(prompt, stream, new PassThrough()) : typed().line(prompt) };
    const running = runStarterInit(dir, "coding", false, [], io);
    stream.write("\n");
    expect(await running, "Enter alone").toBeNull();
    expect(existsSync(usersConfigPath(dir))).toBe(false);
  });

  it("says a moved folder already has the coding setup", async () => {
    const dir = menuWorkspace();
    await runStarterInit(dir, "coding", false, [], typed());
    const again = typed();
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
    expect(await runStarterInit(dir, "coding", false, [], again)).toBeNull();
    expect(again.lines.at(-1)).toBe("This folder already has the coding setup. To chat with an AI here, type: amc chat");
  });

  it("keeps a firewall policy the folder already had", async () => {
    const dir = menuWorkspace();
    vi.stubEnv("AMC_VAULT_PASSPHRASE", readFileSync(localVaultPassphrasePath(dir), "utf8").trim());
    writeRuntimeFirewallPolicy({ workspace: dir, mode: "block" });
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
    expect((await runStarterInit(dir, "coding", false, [], typed()))?.firewallMode).toBe("block");
    expect(loadRuntimeFirewallPolicy(dir)?.mode).toBe("block");
  });

  it("with the person's own passphrase: it is typed; a wrong one is refused before anything is written", async () => {
    const dir = temp("amc-adopt-own-");
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "the person's own passphrase");
    initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
    lockVault(dir);
    const tools = readFileSync(toolsConfigPath(dir), "utf8");
    // Left in the environment on purpose: the move never takes it from there.
    await expect(runStarterInit(dir, "coding", false, [], typed({ secret: "a wrong passphrase" }))).rejects.toThrow("That passphrase does not open this folder's vault. Nothing was changed.");
    expect(readFileSync(toolsConfigPath(dir), "utf8")).toBe(tools);
    expect((await runStarterInit(dir, "coding", false, [], typed({ secret: "the person's own passphrase" })))?.readiness.ready).toBe(true);
  });

  it("refuses a copy whose keys another computer created", () => {
    const dir = menuWorkspace();
    vi.stubEnv("AMC_HOME", temp("amc-adopt-other-machine-"));
    expect(codingAdoptionBlockers(dir)).toEqual(["this computer did not create its keys (a copy or a clone)"]);
  });
});

describe("the questions before a move (prepareCodingAdoption)", () => {
  /** A person whose new secrets go through the prompt's own check, as inquirer's validate does; a refused entry is typed again as `retry`. */
  function checked(answers: { vault?: [string, string]; studio?: [string, string]; refused?: string[] } = {}): CodingAdoptionIo {
    const refused = answers.refused ?? [];
    return { ...typed(), newSecret: async (message, problem) => {
      const [first, second] = message.startsWith("Studio password") ? answers.studio ?? [OWNER.password, OWNER.password] : answers.vault ?? [NEW_PASSPHRASE, NEW_PASSPHRASE];
      for (const attempt of ["short", first]) { const why = problem(attempt); if (why !== null) refused.push(`${message}: ${why}`); }
      return first === second ? first : null;
    } };
  }

  it("asks for a new vault passphrase of at least 8 characters and an owner password the password policy accepts", async () => {
    const dir = menuWorkspace();
    const refused: string[] = [];
    const adoption = await prepareCodingAdoption(dir, ["example.org"], checked({ refused }));
    expect(adoption).toMatchObject({ passphrase: { next: NEW_PASSPHRASE }, owner: OWNER });
    expect(refused[0]).toBe("New vault passphrase: At least 8 characters");
    expect(refused[1]).toMatch(/^Studio password for folder-owner: /);
    expect(refused).toHaveLength(2);
  });

  it("stops, writing nothing, when two entries differ or the owner password is refused", async () => {
    const dir = menuWorkspace();
    const tools = readFileSync(toolsConfigPath(dir), "utf8");
    await expect(prepareCodingAdoption(dir, [], checked({ vault: [NEW_PASSPHRASE, "something else"] }))).rejects.toThrow("New vault passphrase: the two entries differ. Nothing was changed.");
    await expect(prepareCodingAdoption(dir, [], checked({ studio: [OWNER.password, "other"] }))).rejects.toThrow("Studio password: the two entries differ. Nothing was changed.");
    await expect(prepareCodingAdoption(dir, [], checked({ studio: ["folder-owner", "folder-owner"] }))).rejects.toThrow(/^The owner's Studio password is refused: .+\. Nothing was changed\.$/);
    expect(readFileSync(toolsConfigPath(dir), "utf8")).toBe(tools);
  });

  it("says the person stopped at the prompt when a prompt is closed", async () => {
    const dir = menuWorkspace();
    const closed = Object.assign(new Error("User force closed the prompt"), { name: "ExitPromptError" });
    await expect(prepareCodingAdoption(dir, [], { ...typed(), newSecret: async () => { throw closed; } })).rejects.toThrow("Stopped at the prompt. Nothing was changed.");
  });

  it("names every file in the way and refuses before asking anything", async () => {
    const dir = menuWorkspace();
    writeFileSync(usersConfigPath(dir), "users: []\n");
    const io = typed();
    await expect(prepareCodingAdoption(dir, [], io)).rejects.toThrow("This folder cannot move to the coding setup in place: it already has accounts (.amc/users.yaml). Nothing was changed. "
      + "Use a new folder for the coding setup, or keep this one as it is.");
    expect(io.lines).toEqual([]);
    expect(codingAdoptionBlockers(temp("amc-adopt-empty-"))).toEqual(["its .amc folder is not a complete AMC workspace"]);
  });

  it("refuses a workspace whose settings use another profile, or cannot be read", () => {
    const dir = menuWorkspace();
    const config = join(dir, ".amc", "amc.config.yaml");
    const original = readFileSync(config, "utf8");
    writeFileSync(config, original.replace(/^(\s*profile:\s*).*$/m, "$1prod"));
    expect(codingAdoptionBlockers(dir)).toEqual(["its settings use another profile (.amc/amc.config.yaml)"]);
    writeFileSync(config, "{ not yaml: [\n");
    expect(codingAdoptionBlockers(dir)).toEqual(["its settings cannot be read (.amc/amc.config.yaml)"]);
  });

  it("at a terminal, each secret is a masked prompt checked as typed, and a new one is asked twice", async () => {
    const asked: Array<{ message: string; mask: string; validate?: (value: string) => string | true }> = [];
    const answers = ["first", "first", "one", "two", "plain"];
    vi.resetModules();
    vi.doMock("inquirer", () => ({ default: { prompt: async ([question]: Array<(typeof asked)[number]>) => { asked.push(question!); return { value: answers.shift() }; } } }));
    try {
      const { terminalAdoptionIo } = await import("../src/setup/codingAdoption.js");
      expect(await terminalAdoptionIo.newSecret("New vault passphrase", (v) => v.length >= 8 ? null : "At least 8 characters")).toBe("first");
      expect(await terminalAdoptionIo.newSecret("New vault passphrase", () => null)).toBeNull();
      expect(await terminalAdoptionIo.secret("This folder's vault passphrase")).toBe("plain");
      expect(asked.map((question) => question.message)).toEqual(["New vault passphrase", "New vault passphrase (again)", "New vault passphrase", "New vault passphrase (again)", "This folder's vault passphrase"]);
      expect(asked.every((question) => question.mask === "*")).toBe(true);
      expect(asked[0]!.validate!("short")).toBe("At least 8 characters");
      expect(asked[0]!.validate!("long enough")).toBe(true);
      expect(asked[1]!.validate).toBeUndefined();
      terminalAdoptionIo.log("a line for the person");
      expect(console.log).toHaveBeenCalledWith("a line for the person");
    } finally { vi.doUnmock("inquirer"); vi.resetModules(); }
  });
});

describe("a move that stops half way (review MEDIUM-2)", () => {
  it("does not override an operator pin with the local setup key", async () => {
    const dir = menuWorkspace();
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "0".repeat(64));
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow();
    expect(codingMoveInterrupted(dir)).toBe(false);
    expect(existsSync(usersConfigPath(dir))).toBe(false);
    expect(types(dir)).not.toContain("WORKSPACE_CODING_SETUP_STARTED");
  });

  it("keeps the existing signed default two-person command rule and explains it before confirmation", async () => {
    const dir = menuWorkspace();
    vi.stubEnv("AMC_VAULT_PASSPHRASE", readFileSync(localVaultPassphrasePath(dir), "utf8").trim());
    const { path, sigPath } = initApprovalPolicy(dir);
    const before = [fileDigest(path), fileDigest(sigPath)];
    const setUp = typed();
    const prompt = setUp.line;
    const report = await runStarterInit(dir, "coding", false, [], { ...setUp, line: async (question) => {
      if (question.includes(CODING_MOVE_PHRASE)) expect(setUp.lines.join(" ")).toContain("two different people");
      return prompt(question);
    } });
    expect(report?.readiness.ready).toBe(true);
    expect([fileDigest(path), fileDigest(sigPath)]).toEqual(before);
    expect(loadVerifiedApprovalPolicy(dir).policy?.approvalPolicy.actionClasses.WRITE_HIGH).toMatchObject({
      requiredApprovals: 2, requireDistinctUsers: true });
    expect(verifyLedgerIntegrity(dir).ok).toBe(true);
  });

  it("stops before changing tools or accounts if the default rule has lost its signature or its files", async () => {
    const dir = menuWorkspace();
    vi.stubEnv("AMC_VAULT_PASSPHRASE", readFileSync(localVaultPassphrasePath(dir), "utf8").trim());
    const { path, sigPath } = initApprovalPolicy(dir);
    const tools = join(dir, ".amc", "tools.yaml"), original = fileDigest(tools);
    rmSync(sigPath);
    for (const step of ["unsigned", "both missing"]) {
      if (step === "both missing") rmSync(path);
      await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow(/approval policy/i);
      expect(fileDigest(tools)).toBe(original);
      expect(existsSync(usersConfigPath(dir))).toBe(false);
      expect(types(dir)).not.toContain("WORKSPACE_CODING_SETUP_STARTED");
    }
  });

  it("finishes an interrupted signed approval once, keeping that rule and the same owner", async () => {
    const dir = menuWorkspace();
    faults.afterSigned = true;
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("after signing");
    const policy = join(dir, ".amc", "approval-policy.yaml");
    const paths = [policy, policy + ".sig", usersConfigPath(dir), usersConfigPath(dir) + ".sig"];
    const signed = paths.map(fileDigest);
    expect(signed.every(Boolean)).toBe(true);
    await runStarterInit(dir, "coding", false, [], typed({ phrase: "stop" }));
    expect(codingMoveInterrupted(dir)).toBe(true);
    expect(paths.map(fileDigest)).toEqual(signed);
    await runStarterInit(dir, "coding", false, [], typed());
    expect(paths.map(fileDigest)).toEqual(signed);
    expect(vaultOpensWith(dir, NEW_PASSPHRASE)).toBe(true);
    expect(existsSync(localVaultPassphrasePath(dir))).toBe(false);
    expect(codingMoveInterrupted(dir)).toBe(false);
    expect(types(dir).filter(t => t === "WORKSPACE_CODING_SETUP_ADOPTED")).toHaveLength(1);
    expect(types(dir)).not.toContain("WORKSPACE_CODING_SETUP_PUT_BACK");
    expect(verifyLedgerIntegrity(dir).ok).toBe(true);
  });

  it.each(["manifest", "users", "rules", "copy-link", "ledger", "replayed"])("holds changed recovery input (%s) before restoring any file", async change => {
    const dir = menuWorkspace();
    faults.approvalPolicy = true;
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("injected crash");
    const manifest = join(dir, ".amc", "coding-move", "manifest.json");
    const body = JSON.parse(readFileSync(manifest, "utf8"));
    const paths = [manifest, usersConfigPath(dir), join(dir, ".amc", "action-policy.yaml"), join(dir, ".amc", "tools.yaml")];
    if (change === "manifest") writeFileSync(manifest, JSON.stringify({ ...body, passphraseChange: false }));
    if (change === "users") writeFileSync(usersConfigPath(dir), "new account file");
    if (change === "rules") writeFileSync(paths[2]!, "new rule file");
    if (change === "copy-link") {
      const saved = join(dir, ".amc", "coding-move", "tools.yaml");
      renameSync(saved, saved + ".kept");
      symlinkSync(saved + ".kept", saved);
    }
    if (change === "replayed") appendOpsAuditEvent({ workspace: dir, auditType: "WORKSPACE_CODING_SETUP_PUT_BACK",
      payload: { startedEventId: body.startedEventId, atTerminal: true } });
    if (change === "ledger") {
      breakStartSignature(dir, body.startedEventId);
    }
    const held = paths.map(fileDigest);
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow();
    expect(paths.map(fileDigest)).toEqual(held);
    expect(codingMoveInterrupted(dir)).toBe(true);
  });

  it.each(["policy", "owner", "missing-rule", "changed-during-prompt"])("keeps a signed setup on hold after drift (%s)", async change => {
    const dir = menuWorkspace();
    faults.afterSigned = true;
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("after signing");
    const policy = join(dir, ".amc", "approval-policy.yaml");
    const users = usersConfigPath(dir);
    if (change === "policy") writeFileSync(policy + ".sig", "{}");
    if (change === "owner") writeFileSync(users, "another account");
    if (change === "missing-rule") { rmSync(policy); rmSync(policy + ".sig"); }
    const pending = typed(), paths = [policy, policy + ".sig", users, localVaultPassphrasePath(dir)];
    let saved = paths.map(fileDigest);
    await expect(runStarterInit(dir, "coding", false, [], { ...pending, newSecret: async () => {
      if (change === "changed-during-prompt") { writeFileSync(users, "later edit"); saved = paths.map(fileDigest); }
      return NEW_PASSPHRASE;
    } })).rejects.toThrow();
    expect(paths.map(fileDigest)).toEqual(saved);
    expect(codingMoveInterrupted(dir)).toBe(true);
    expect(types(dir)).not.toContain("WORKSPACE_CODING_SETUP_ADOPTED");
    expect(types(dir)).not.toContain("WORKSPACE_CODING_SETUP_PUT_BACK");
  });

  it.each(["users.yaml.sig", "tools.yaml.sig", "action-policy.yaml.sig", "amc.config.yaml.sig"])("keeps an unverified input (%s) out of the move", async name => {
    const dir = menuWorkspace(), held = join(dir, ".amc", name);
    writeFileSync(held, "damaged");
    const before = fileDigest(held), prompt = typed();
    await expect(runStarterInit(dir, "coding", false, [], prompt)).rejects.toThrow(/cannot move/);
    expect(prompt.lines).toEqual([]);
    expect(fileDigest(held)).toBe(before);
    expect(types(dir)).not.toContain("WORKSPACE_CODING_SETUP_STARTED");
  });

  it("a failed account or rule check cannot report that setup is already complete", async () => {
    const dir = menuWorkspace();
    await runStarterInit(dir, "coding", false, [], typed());
    const rules = join(dir, ".amc", "approval-policy.yaml.sig");
    writeFileSync(rules, "{}");
    const check = typed({ secret: NEW_PASSPHRASE });
    await expect(runStarterInit(dir, "coding", false, [], check)).rejects.toThrow(/approval policy/i);
    expect(check.lines.join(" ")).not.toContain("already has the coding setup");
  });

  it.each(["ADOPTED", "PUT_BACK"])("finishes cleanup after the terminal record %s without writing it twice", async terminal => {
    const dir = menuWorkspace(), type = "WORKSPACE_CODING_SETUP_" + terminal;
    if (terminal === "PUT_BACK") {
      faults.approvalPolicy = true;
      await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("injected crash");
    }
    faults.afterTerminal = type;
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("after terminal record");
    const files = [usersConfigPath(dir), join(dir, ".amc", "approval-policy.yaml"), toolsConfigPath(dir), localVaultPassphrasePath(dir)];
    const committed = files.map(fileDigest);
    expect(codingMoveInterrupted(dir)).toBe(true);
    expect(types(dir).filter(t => t === type)).toHaveLength(1);
    // Cleanup may have already retired the first copy.
    rmSync(join(dir, ".amc", "coding-move", "tools.yaml"));
    const recovered = typed();
    await runStarterInit(dir, "coding", false, [], recovered);
    expect(files.map(fileDigest)).toEqual(committed);
    expect(codingMoveInterrupted(dir)).toBe(false);
    expect(types(dir).filter(t => t === type)).toHaveLength(1);
    expect(verifyLedgerIntegrity(dir).ok).toBe(true);
  });

  it("keeps copies after a terminal record if a signed target has since changed", async () => {
    const dir = menuWorkspace();
    faults.afterTerminal = "WORKSPACE_CODING_SETUP_ADOPTED";
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("after terminal record");
    const tools = toolsConfigPath(dir);
    writeFileSync(tools, "later changes");
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow();
    expect(readFileSync(tools, "utf8")).toBe("later changes");
    expect(codingMoveInterrupted(dir)).toBe(true);
  });

  it.each(["before", "before-same", "after"])("holds a concurrent firewall write %s the initial policy commit", async when => {
    const dir = menuWorkspace();
    faults.firewallRace = when;
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow(/firewall|signed started record/i);
    faults.firewallRace = "";
    const expected = { integrity: "trusted", policy: { mode: when === "before" ? "block" : "warn" }, revision: when === "after" ? 2 : 1 };
    expect(inspectRuntimeFirewallPolicy(dir)).toMatchObject(expected);
    expect(existsSync(usersConfigPath(dir))).toBe(false);
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow(/setup files changed|signing history/i);
    expect(inspectRuntimeFirewallPolicy(dir)).toMatchObject(expected);
    expect(codingMoveInterrupted(dir)).toBe(true);
    expect(types(dir)).not.toContain("WORKSPACE_CODING_SETUP_ADOPTED");
  });

  it.each(["unchanged", "newer-policy"])("recovers a first firewall commit only at its original revision (%s)", async state => {
    const dir = menuWorkspace();
    const tools = toolsConfigPath(dir), original = fileDigest(tools);
    expect(loadRuntimeFirewallPolicy(dir)).toBeNull();
    faults.afterFirewall = true;
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("after firewall commit");
    expect(loadRuntimeFirewallPolicy(dir)?.mode).toBe("warn");
    expect(codingMoveInterrupted(dir)).toBe(true);
    if (state === "newer-policy") {
      writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" });
      await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow();
      expect(codingMoveInterrupted(dir)).toBe(true);
      expect(types(dir)).not.toContain("WORKSPACE_CODING_SETUP_PUT_BACK");
      return;
    }
    const published = loadRuntimeFirewallPolicy(dir);
    await runStarterInit(dir, "coding", false, [], typed());
    expect(fileDigest(tools)).toBe(original);
    expect(loadRuntimeFirewallPolicy(dir)).toEqual(published);
    expect(codingMoveInterrupted(dir)).toBe(false);
    expect(types(dir)).toContain("WORKSPACE_CODING_SETUP_PUT_BACK");
    await runStarterInit(dir, "coding", false, [], typed());
    expect(loadRuntimeFirewallPolicy(dir)).toEqual(published);
    expect(types(dir)).toContain("WORKSPACE_CODING_SETUP_ADOPTED");
  });

  it.each(["signature", "manifest", "shape"])("withholds legacy recovery instructions for an invalid %s", async (change) => {
    const dir = menuWorkspace();
    faults.legacyStart = true;
    faults.malformedLegacy = change === "shape";
    faults.approvalPolicy = true;
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("injected crash");
    const manifest = join(dir, ".amc", "coding-move", "manifest.json");
    const body = JSON.parse(readFileSync(manifest, "utf8"));
    if (change === "signature") breakStartSignature(dir, body.startedEventId);
    if (change === "manifest") writeFileSync(manifest, JSON.stringify({ ...body, passphraseChange: !body.passphraseChange }));
    const before = fileDigest(toolsConfigPath(dir));
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow(/latest signed started record/);
    expect(fileDigest(toolsConfigPath(dir))).toBe(before);
    expect(codingMoveInterrupted(dir)).toBe(true);
  });

  it("explains how to recover a signed legacy move without its vault identity", async () => {
    const dir = menuWorkspace();
    faults.legacyStart = true;
    faults.approvalPolicy = true;
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("injected crash");
    const before = fileDigest(toolsConfigPath(dir));
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow(/earlier version.*saved copies.*verified backup/i);
    expect(fileDigest(toolsConfigPath(dir))).toBe(before);
    expect(codingMoveInterrupted(dir)).toBe(true);
  });

  it("holds a vault generation renewed with the same keys during a recovery prompt", async () => {
    const dir = menuWorkspace();
    faults.afterSigned = true;
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("after signing");
    const before = boundKeyset(dir)!;
    const previous = fileDigest(localVaultPassphrasePath(dir));
    let renewed = false;
    await expect(runStarterInit(dir, "coding", false, [], { ...typed(), newSecret: async () => {
      if (!renewed) {
        commitKeyset(dir, { keys: before.keys, writes: [], expectedGeneration: before.generation });
        renewed = true;
      }
      return NEW_PASSPHRASE;
    } })).rejects.toThrow(/vault|signing history/i);
    expect(renewed).toBe(true);
    expect(keysetAnchoring(dir).generation).toBe(before.generation + 1);
    expect(fileDigest(localVaultPassphrasePath(dir))).toEqual(previous);
    expect(vaultOpensWith(dir, NEW_PASSPHRASE)).toBe(false);
    expect(codingMoveInterrupted(dir)).toBe(true);
    expect(types(dir)).not.toContain("WORKSPACE_CODING_SETUP_ADOPTED");
  });

  it("resumes after the new vault committed while the previous local passphrase file remains", async () => {
    const dir = menuWorkspace(), local = localVaultPassphrasePath(dir);
    const old = readFileSync(local, "utf8").trim();
    faults.afterVaultCommit = true;
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("after vault commit");
    expect(codingMoveInterrupted(dir)).toBe(true);
    expect(readFileSync(local, "utf8").trim()).toBe(old);
    expect(vaultOpensWith(dir, NEW_PASSPHRASE)).toBe(true);
    expect(vaultOpensWith(dir, old)).toBe(false);
    const generation = keysetAnchoring(dir).generation!;
    const saved = join(keysetRecoveryDir(dir, generation), "vault.amcvault");
    const canOpen = (secret: string) => vaultEnvelopeKeyIds(readFileSync(saved, "utf8"), secret) !== null;
    expect(canOpen(old)).toBe(true);
    await expect(runStarterInit(dir, "coding", false, [], typed({ secret: "a different password" }))).rejects.toThrow();
    expect(existsSync(local)).toBe(true);
    let asked = false;
    await runStarterInit(dir, "coding", false, [], { ...typed(),
      secret: async () => { asked = true; return NEW_PASSPHRASE; },
      newSecret: async () => { throw new Error("must not change the password twice"); } });
    expect(asked).toBe(true);
    expect(keysetAnchoring(dir).generation).toBe(generation);
    expect(canOpen(old)).toBe(false);
    expect(canOpen(NEW_PASSPHRASE)).toBe(true);
    expect(existsSync(local)).toBe(false);
    expect(codingMoveInterrupted(dir)).toBe(false);
    expect(types(dir).filter(t => t === "WORKSPACE_CODING_SETUP_ADOPTED")).toHaveLength(1);
    expect(verifyLedgerIntegrity(dir).ok).toBe(true);
  });

  it.each(["firewall", "backup"])("refuses a new %s while the recovery question is open", async what => {
    const dir = menuWorkspace();
    faults.afterSigned = true;
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("after signing");
    const saved = join(dir, ".amc", "coding-move", "tools.yaml");
    const local = fileDigest(localVaultPassphrasePath(dir));
    await expect(runStarterInit(dir, "coding", false, [], { ...typed(), newSecret: async () => {
      if (what === "firewall") writeRuntimeFirewallPolicy({ workspace: dir, mode: "block" });
      else writeFileSync(saved, "updated copy");
      return NEW_PASSPHRASE;
    } })).rejects.toThrow();
    expect(fileDigest(localVaultPassphrasePath(dir))).toEqual(local);
    expect(codingMoveInterrupted(dir)).toBe(true);
    expect(types(dir)).not.toContain("WORKSPACE_CODING_SETUP_ADOPTED");
    if (what === "firewall") expect(loadRuntimeFirewallPolicy(dir)?.mode).toBe("block");
    else expect(readFileSync(saved, "utf8")).toBe("updated copy");
  });

  it("does not write starter files on a paused signed setup", async () => {
    const dir = menuWorkspace();
    faults.afterSigned = true;
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("after signing");
    await runStarterInit(dir, "coding", false, [], typed({ phrase: "stop" }));
    expect(() => runStarterKit(dir, () => {})).toThrow(/finish|incomplete/i);
    expect(existsSync(join(dir, "AGENTS.md"))).toBe(false);
  });

  it("is found, and the earlier files are put back from the copies the signed started row names; then the move can run again", async () => {
    const dir = menuWorkspace();
    const files = ["tools.yaml", "tools.yaml.sig", "action-policy.yaml", "action-policy.yaml.sig", "amc.config.yaml", "amc.config.yaml.sig"].map((name) => join(dir, ".amc", name));
    const before = files.map(fileDigest);
    faults.approvalPolicy = true;
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("injected crash");
    expect(codingMoveInterrupted(dir)).toBe(true);
    expect(existsSync(usersConfigPath(dir)), "half written").toBe(true);
    const recovery = typed();
    expect(await runStarterInit(dir, "coding", false, [], recovery)).toBeNull();
    expect(recovery.lines.join("\n")).toContain("did not finish");
    expect(recovery.lines.join("\n")).toContain("The earlier files are back");
    expect(files.map(fileDigest)).toEqual(before);
    expect(existsSync(usersConfigPath(dir))).toBe(false);
    expect(codingMoveInterrupted(dir)).toBe(false);
    expect(types(dir)).toContain("WORKSPACE_CODING_SETUP_PUT_BACK");
    expect(codingAdoptionBlockers(dir)).toEqual([]);
    expect((await runStarterInit(dir, "coding", false, [], typed()))?.readiness.ready).toBe(true);
    expect(verifyLedgerIntegrity(dir).ok).toBe(true);
  });

  it("after the passphrase change (the last write), it is recorded as finished", async () => {
    const dir = menuWorkspace();
    faults.adoptedRow = true;
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("injected crash before the adopted row");
    expect(codingMoveInterrupted(dir)).toBe(true);
    const recovery = typed({ secret: NEW_PASSPHRASE });
    await runStarterInit(dir, "coding", false, [], recovery);
    expect(recovery.lines.join("\n")).toContain("now recorded as finished");
    expect(codingMoveInterrupted(dir)).toBe(false);
    expect(types(dir)).toContain("WORKSPACE_CODING_SETUP_ADOPTED");
  });

  it("a copy that does not match the signed started row is not put back", async () => {
    const dir = menuWorkspace();
    faults.approvalPolicy = true;
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("injected crash");
    writeFileSync(join(dir, ".amc", "coding-move", "tools.yaml"), "tools: planted\n");
    await expect(runStarterInit(dir, "coding", false, [], typed())).rejects.toThrow("does not match the signed started record");
  });
});

describe("--force where this machine committed the folder's keys (UX-29)", () => {
  it("is refused before anything is deleted, because AMC would then refuse to set the folder up again", async () => {
    const dir = menuWorkspace();
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "an operator passphrase");
    vi.stubEnv("AMC_BOOTSTRAP_OWNER_USERNAME", OWNER.username);
    vi.stubEnv("AMC_BOOTSTRAP_OWNER_PASSWORD", OWNER.password);
    await expect(runStarterInit(dir, "coding", true)).rejects.toThrow("Nothing was deleted.");
    expect(existsSync(join(dir, ".amc", "keys", "monitor_ed25519.pub"))).toBe(true);
    expect(types(dir)).toContain("MENU_RECORD_BEFORE_ADOPTION");
    expect(() => refuseForceOverCommittedKeys(temp("amc-no-workspace-")), "a folder without .amc has nothing to protect").not.toThrow();
  });
});
