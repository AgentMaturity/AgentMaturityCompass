import { mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { registerCopyCommands, restoredButOpen } from "../src/cli-copy-commands.js";
import { COPY_NOT_READ } from "../src/ops/backup/backupLimits.js";
import { ArchiveTimeout } from "../src/security/safeTarArchive.js";
import { registerSkillCarryCommands } from "../src/cli-skills-carry.js";
import { registerSettingsSetsCommands } from "../src/cli-settings-sets-commands.js";
import { UNANSWERED, unanswered } from "./helpers/terminalAnswers.js";
const io = vi.hoisted(() => ({
  open: vi.fn(),
  vault: vi.fn(),
  list: vi.fn(),
  read: vi.fn(),
  foreign: vi.fn(),
  go: vi.fn(),
  folder: vi.fn(),
  make: vi.fn(),
  manifest: vi.fn(),
  restore: vi.fn(),
  ask: vi.fn(),
  audit: vi.fn(),
  fetch: vi.fn(),
  look: vi.fn(),
  plan: vi.fn(),
  apply: vi.fn(),
  last: vi.fn(),
  change: vi.fn(),
  lines: vi.fn(),
  allow: vi.fn(),
  keep: vi.fn(),
  forget: vi.fn(),
  password: vi.fn(),
  renewable: vi.fn(),
  newer: vi.fn(),
  renew: vi.fn()
}));
vi.mock("../src/cli/ask/askRun.js", () => ({ openKey: io.open }));
vi.mock("../src/cli/ask/askWords.js", () => ({ AskRefusal: class extends Error {} }));
vi.mock("../src/cli/copyPassword.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/cli/copyPassword.js")>(),
  nobodyToAsk: () => false,
  copyPassword: vi.fn(),
  newCopyPassword: io.password
}));
vi.mock("../src/ops/backup/copyDesk.js", () => ({ copyFolder: io.folder, listCopies: io.list, newPlace: () => "new", openCopy: io.foreign, readBack: io.read }));
vi.mock("../src/ops/backup/backupEngine.js", () => ({
  createBackupAsync: io.make,
  printBackup: io.manifest,
  restoreBackup: io.restore,
  backupReplacementTrust: () => ({ explicitPins: [{ keyId: "ours" }] })
}));
vi.mock("../src/trust/trustContext.js", () => ({ loadTrustContext: (value: unknown) => value }));
vi.mock("../src/vault/vault.js", () => ({ vaultExists: io.vault }));
vi.mock("../src/vault/operatorContext.js", () => ({ interactiveOperator: () => ({ ok: false }) }));
vi.mock("inquirer", () => ({ default: { prompt: async () => ({ go: io.go() === true }) } }));
vi.mock("../src/credentials/credentialsPaths.js", () => ({ resolveAmcHome: () => process.env.AMC_HOME }));
vi.mock("../src/ops/audit.js", () => ({ appendOpsAuditEvent: io.audit }));
vi.mock("../src/skills/gitAddress.js", () => ({ readAddress: () => ({ host: "example.org", url: "fixture", commit: "" }) }));
vi.mock("../src/skills/pluginDesk.js", () => ({ fetchRow: () => ({ auditType: "fetch", payload: {} }) }));
vi.mock("../src/skills/pluginGitFetch.js", () => ({ withFetchedPlugin: io.fetch }));
vi.mock("../src/skills/skillFetch.js", () => ({
  lookAtSkills: io.look,
  planTaking: io.plan,
  refuseTaking: vi.fn(),
  skillCards: () => [],
  skillFolders: vi.fn()
}));
vi.mock("../src/skills/skillNewer.js", () => ({
  skillsFromAddresses: io.renewable,
  skillToRenew: (_folder: string, name: string, version = "") => ({ entry: { card: { name } }, source: { host: "example.org", url: "fixture", commit: version }, pick: [] }),
  lookAtNewer: io.newer,
  planNewer: io.renew
}));
vi.mock("../src/skills/skillGive.js", () => ({
  packSkill: () => ({ file: "sample.zip", bytes: Buffer.from("sample"), warnings: ["inspect"], row: { auditType: "save", payload: {} } })
}));
vi.mock("../src/skills/skillSteps.js", () => ({ refuseBeforeDeciding: vi.fn() }));
vi.mock("../src/settings/keptSettings.js", () => ({ keptView: () => ({ start: null }) }));
vi.mock("../src/settings/profiles.js", () => ({
  keepSet: io.keep,
  forgetSet: io.forget,
  settingsSets: () => [{ id: "quiet", title: "Quiet", about: "Less", values: { volume: 1 } }]
}));
vi.mock("../src/settings/register.js", () => ({
  isSettingId: (id: string) => id !== "unknown",
  settingAt: (id: string) => ({ title: id, control: { default: 0 }, ...(id === "paid" ? { careful: "Costs", asks: "Sure?" } : {}) })
}));
vi.mock("../src/settings/settingsStore.js", () => ({
  changeSettings: io.change,
  lastChange: io.last,
  settingsOf: () => ({ get: () => 0 }),
  startsWith: () => ({}),
  settingsPath: () => join(process.env.AMC_HOME!, "unwritten"),
  SettingsError: class extends Error {
    constructor(_: string, _status: number, message: string) {
      super(message);
    }
  }
}));
vi.mock("../src/settings/startSettings.js", () => ({ USUAL_HERE: { id: "usual" } }));
vi.mock("../src/settings/settingTypes.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/settings/settingTypes.js")>(), inWords: (_: unknown, value: number) => String(value)
}));
vi.mock("../src/settings/handEdit.js", () => ({ settingsText: vi.fn(), settingsFromText: vi.fn() }));
vi.mock("../src/setup/nativeChatEditor.js", () => ({ editWords: vi.fn() }));
vi.mock("../src/settings/otherPrograms.js", () => ({
  PROGRAM_FILES: {},
  readAnySettings: () => ({
    title: "Choices",
    values: { volume: 2, paid: 1, unknown: 1 },
    lines: [{ text: "Notes" }],
    left: [{ what: "old", why: "unused" }]
  })
}));
vi.mock("../src/settings/transfer.js", () => ({ bringLines: io.lines, MOST_FILE_CHARACTERS: 100, settingsFile: () => "sample\n" }));
vi.mock("../src/you/aboutYouPerson.js", () => ({ assertAboutYouAllowed: io.allow }));
let root: string;
const exit = process.exitCode;
beforeEach(() => {
  vi.clearAllMocks();
  root = mkdtempSync(join(process.env.AMC_HOME!, "transfer-"));
  mkdirSync(join(root, ".amc"));
  vi.spyOn(process, "cwd").mockReturnValue(root);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  io.folder.mockReturnValue(root);
  io.vault.mockReturnValue(true);
  io.ask.mockResolvedValue(null);
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = exit;
});
async function run(...args: string[]): Promise<string> {
  const cmd = new Command();
  registerCopyCommands(cmd.command("backup"));
  registerSkillCarryCommands(cmd.command("skills"), io.ask, (error) => {
    throw error;
  });
  let result = "";
  registerSettingsSetsCommands(cmd.command("settings"), {
    answer: async (work) => {
      result = await work("me", { workspace: root });
    },
    row: () => "current"
  });
  const log = vi.mocked(console.log).mockClear(),
    err = vi.mocked(console.error).mockClear();
  await cmd.parseAsync(args, { from: "user" });
  return [...log.mock.calls, ...err.mock.calls, result].flat().join("\n");
}

test("backup list names only this workspace's copies and automatic creation reads its copy back", async () => {
  io.list.mockReturnValueOnce([]).mockReturnValue([{ file: "work", madeTs: 0, bytes: 1000000 }]);
  expect(await run("backup", "list")).toContain("no copy");
  expect(await run("backup", "list")).toContain("1.0 MB  work");
  expect(JSON.parse(await run("backup", "list", "--json"))).toMatchObject({ folder: root });
  io.vault.mockReturnValueOnce(false);
  expect(await run("backup", "create")).toContain("not set up");
  io.make.mockResolvedValue({ outFile: "new", backupId: "id" });
  io.read.mockReturnValue({ whole: true, current: false, madeTs: 0, files: 4 });
  expect(await run("backup", "create")).toMatch(/compared all 4 files[\s\S]*reading only/);
  expect(await run("backup", "create", "--out", "other")).toContain("compared all 4 files");
  expect(io.read).toHaveBeenCalledTimes(2);
  io.read.mockReturnValueOnce({ whole: false, wrongPassword: false });
  expect(await run("backup", "create", "--out", "incomplete")).not.toContain("Backup created");
});

test("a copy that fails names its own next step, and only a fault without one gets the general advice", async () => {
  const mismatch = "The two entries do not match, so nothing was created. Run the command again.";
  const faults: readonly (readonly [Error, string])[] = [
    [unanswered(), UNANSWERED],
    [new Error(mismatch), mismatch],
    [new Error("AMC_BACKUP_PASSPHRASE_FILE (or AMC_BACKUP_PASSPHRASE) is required for encrypted backups"),
      "Nobody can type a password here. Write it into a private file and name that file in AMC_BACKUP_PASSPHRASE_FILE."],
    [new ArchiveTimeout(61), "The archive tool timed out after 61 seconds. Try again when the computer is less busy."],
    [new Error("backup source disappeared while preparing"),
      "backup source disappeared while preparing. Check the folder and passwords, then try again with a new file outside this folder."]
  ];
  for (const [fault, said] of faults) {
    process.exitCode = 0;
    io.password.mockRejectedValueOnce(fault);
    expect((await run("backup", "create")).trim()).toBe(said);
    expect(process.exitCode).toBe(1);
  }
  expect(io.make).not.toHaveBeenCalled();
});

test("backup open requires a new directory and passes foreign key trust for reading only", async () => {
  const file = join(root, "archive.amcbackup");
  expect(await run("backup", "open", file)).toContain("no file");
  writeFileSync(file, "dummy");
  io.manifest
    .mockImplementationOnce(() => {
      throw new Error();
    })
    .mockReturnValue({ workspace: { pathHint: "other" }, signing: { auditorFingerprint: "fixture" } });
  expect(await run("backup", "open", file)).toContain("damaged");
  const notNow = () => { throw Object.assign(new Error("private place"), { code: "EACCES" }); };
  io.manifest.mockImplementationOnce(notNow);
  expect((await run("backup", "open", file)).trim()).toBe(COPY_NOT_READ);
  expect(await run("backup", "open", file, "--pubkey", file, "--to", root)).toContain("writes over nothing");
  expect(io.restore).not.toHaveBeenCalled();
  io.restore.mockResolvedValue({
    restoredTo: "output",
    report: { trusted: false },
    ledger: { ok: false, status: "failed", errors: ["Session c missing seal", "other"], locked: 3, checkedBefore: true }
  });
  expect(await run("backup", "open", "archive.amcbackup", "--pubkey", file))
    .toMatch(/whose key.*[\s\S]*stay locked[\s\S]*AMC checked them when it made the copy\.[\s\S]*RESTORE_WARNING/);
  expect(io.restore).toHaveBeenCalledWith(
    expect.objectContaining({
      readingOnly: true,
      toDir: join(root, "archive-files"),
      trust: { pubkey: { path: file, purposes: ["artifact-seal"] } }
    })
  );
  expect(process.exitCode).toBe(1);
  process.exitCode = 0;
  io.restore.mockResolvedValue({
    restoredTo: "output",
    report: { trusted: true },
    ledger: { ok: false, status: "monitor-key-not-pinned", errors: [] }
  });
  expect(await run("backup", "open", file, "--pubkey", file)).toMatch(/records fit together.*key inside the copy[\s\S]*amc trust pin-monitor/);
  expect(process.exitCode).toBe(0);
  io.restore.mockResolvedValue({
    restoredTo: "output", report: { trusted: true }, warnings: ["transparency: invalid signature"],
    ledger: { ok: false, status: "monitor-key-not-pinned", errors: [] }
  });
  expect(await run("backup", "open", file, "--pubkey", file)).toContain("RESTORE_WARNING");
  expect(process.exitCode).toBe(1);
  io.manifest.mockReturnValue({ workspace: { pathHint: realpathSync(root) }, signing: { auditorFingerprint: "ours" } });
  io.read.mockReturnValue({ whole: false, wrongPassword: true });
  expect(await run("backup", "try", file)).toContain("not the password");
  io.read.mockImplementationOnce(notNow);
  expect((await run("backup", "try", file)).trim()).toBe(COPY_NOT_READ);
  io.read.mockImplementationOnce(() => { throw new ArchiveTimeout(61); });
  expect((await run("backup", "try", file)).trim()).toBe("The archive tool timed out after 61 seconds. Try again when the computer is less busy.");
});

test("a restore whose key nobody confirmed names a step that leaves earlier records as they are", () => {
  const restored = { restoredTo: "/back", ledger: { status: "monitor-key-not-pinned" } };
  expect(restoredButOpen({ ...restored, warnings: [] })).toContain("go to /back and type: amc trust pin-monitor");
  const earlier = restoredButOpen({ ...restored, warnings: ["INFO: The records keep their earlier format. The signed copy itself is the record."] });
  expect(earlier).toContain("Set AMC_EXPECTED_MONITOR_FINGERPRINT");
  expect(earlier).not.toContain("pin-monitor");
});

test("backup try asks before it reads the copy of another folder, and calls it damaged only when it is", async () => {
  const file = join(root, "archive.amcbackup"), here = realpathSync(root);
  writeFileSync(file, "dummy");
  const terminal = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  const onATerminal = (value: boolean) => Object.defineProperty(process.stdin, "isTTY", { value, configurable: true });
  try {
    // The second one is from a folder that somebody set up again in the same place: its keys are others.
    for (const pathHint of ["other", here]) {
      io.manifest.mockReturnValue({ workspace: { pathHint }, signing: { auditorFingerprint: "theirs" } });
      onATerminal(false);
      expect((await run("backup", "try", file)).trim()).toBe("Another workspace signed this copy. Check it with its public key: amc backup verify <copy> --pubkey <file>");
      onATerminal(true);
      expect(await run("backup", "try", file)).toMatch(/signed this copy, with the key theirs\.[\s\S]*AMC took nothing out of the copy\.\n$/);
      expect(io.foreign).not.toHaveBeenCalled();
      io.go.mockReturnValueOnce(true);
      io.foreign.mockReturnValueOnce({ whole: true, current: false, madeTs: 0, files: 4 });
      const said = await run("backup", "try", file);
      expect(said).toMatch(/is whole\.\nAMC opened it and compared all 4 files\.\nAMC could not check whose key signed the copy\.\n$/);
      expect(said).not.toMatch(/damaged|older than the rules/);
      expect(io.foreign).toHaveBeenCalledWith(expect.objectContaining({ workspace: root, backupFile: file, trust: { allowUnpinned: true } }));
      io.go.mockReturnValueOnce(true);
      io.foreign.mockReturnValueOnce({ whole: false, wrongPassword: false });
      expect(await run("backup", "try", file)).toContain("AMC cannot read this copy back: it is damaged.");
      io.foreign.mockClear();
    }
    expect(io.read).not.toHaveBeenCalled();
  } finally {
    if (terminal) Object.defineProperty(process.stdin, "isTTY", terminal); else delete (process.stdin as { isTTY?: boolean }).isTTY;
  }
});

test.each([
  [{ ok: false, status: "failed", errors: ["Session c missing seal"], locked: 0, checkedBefore: true }, 0, ["The records in it fit together."]],
  [{ ok: true, status: "verified", errors: [], locked: 2, checkedBefore: false }, 0,
    ["AMC could not check the 2 texts that stay locked.", "The other records in it fit together."]],
  [{ ok: false, status: "monitor-key-not-pinned", errors: [], locked: 1, checkedBefore: false }, 0,
    ["AMC could not check the text that stays locked.", "The other records fit together. AMC checked them with the key inside the copy."]],
  [{ ok: false, status: "failed", errors: ["Event a payload authentication failed"], locked: 1, checkedBefore: true }, 1,
    ["AMC checked them when it made the copy.", "Some records in the copy do not fit together. What AMC found is in .amc/RESTORE_WARNING.txt in that folder."]]
])("backup open says which texts nobody checked and never that those fit together (%#)", async (ledger, code, lines) => {
  const file = join(root, "archive.amcbackup");
  writeFileSync(file, "dummy");
  io.manifest.mockReturnValue({ workspace: { pathHint: "other" }, signing: { auditorFingerprint: "fixture" } });
  io.restore.mockResolvedValue({ restoredTo: "output", report: { trusted: true }, warnings: [], ledger });
  const said = (await run("backup", "open", file, "--pubkey", file)).split("\n");
  expect(said).toEqual(expect.arrayContaining(lines));
  expect(said.filter(line => /fit together/.test(line))).toHaveLength(1);
  expect(process.exitCode ?? 0).toBe(code);
});

test("skill previews require a separate decision for taking only the chosen files", async () => {
  io.fetch.mockImplementation((_: unknown, _home: string, _folder: string, read: (f: unknown) => unknown) => read({}));
  const skill = { name: "one", folder: "one", why: null, about: "text" };
  const version = "a".repeat(40);
  io.look.mockReturnValue({
    version, date: "2026-12-22T08:30:00.000Z",
    skills: [skill, { ...skill, name: "two", folder: "two" }, { ...skill, name: "bad", why: "invalid" }],
    more: 1
  });
  io.ask.mockResolvedValueOnce("blocked");
  await expect(run("skills", "get", "source")).rejects.toThrow("blocked");
  expect(io.fetch).not.toHaveBeenCalled();
  const preview = await run("skills", "get", "source");
  expect(preview).toContain(`Version ${version}, made on 2026-12-22`);
  expect(preview).toContain("Say which ones");
  await expect(run("skills", "get", "source", "bad")).rejects.toThrow("Nothing was changed");
  io.look.mockReturnValueOnce({ version, date: "", skills: [], more: 0 });
  await expect(run("skills", "get", "source")).rejects.toThrow("There is nothing in it that AMC can take.");
  expect(io.plan).not.toHaveBeenCalled();
  io.plan.mockReturnValueOnce({ taken: [], left: [{ name: "one", why: "Already here." }] });
  await expect(run("skills", "get", "source", "one")).rejects.toThrow("one stays there. Already here.");
  expect(io.apply).not.toHaveBeenCalled();
  io.plan.mockReturnValue({
    taken: [{ name: "one", notes: [], step: { row: { auditType: "take", payload: {} }, run: io.apply } }],
    left: []
  });
  expect(await run("skills", "get", "source", "one", "--path", "sub")).toContain("skills review one");
  expect(io.plan).toHaveBeenCalledWith({}, expect.objectContaining({ folder: "sub", commit: version }), ["one"], root);
  expect(io.ask.mock.calls.at(-1)?.[1]).toBe("take");
  expect(io.audit).toHaveBeenLastCalledWith(expect.objectContaining({ auditType: "take", payload: { by: "terminal", username: null } }));
  expect(io.apply).toHaveBeenCalledOnce();
});

test("a newer skill shows what is different and comes only after a second yes", async () => {
  io.fetch.mockImplementation((_: unknown, _home: string, _folder: string, read: (f: unknown) => unknown) => read({}));
  io.renewable.mockReturnValueOnce([]).mockReturnValue(["gone", "one", "same"]);
  await expect(run("skills", "update")).rejects.toThrow("Take one with: amc skills get");
  io.ask.mockResolvedValueOnce("blocked");
  await expect(run("skills", "update")).rejects.toThrow("blocked");
  expect(io.fetch).not.toHaveBeenCalled();
  const version = "b".repeat(40), newer = { version, date: "2026-12-22T08:30:00.000Z", digest: "seen", text: "--- here\n+++ there\n-old\n+new", notes: ["It holds a program."],
    changed: [{ path: "SKILL.md", how: "changed" }, { path: "more.md", how: "new" }, { path: "old.md", how: "gone" }] };
  io.newer.mockImplementation(({ entry }: { entry: { card: { name: string } } }) => {
    if (entry.card.name === "gone") throw new Error("The address has no such skill any more.");
    return entry.card.name === "same" ? { ...newer, digest: null } : newer;
  });
  io.renew.mockReturnValue({ step: { row: { auditType: "renew", payload: {} }, run: io.apply } });
  io.ask.mockResolvedValueOnce(null).mockResolvedValueOnce("blocked");
  await expect(run("skills", "update", "one")).rejects.toThrow("blocked");
  expect(io.renew).not.toHaveBeenCalled();
  const said = await run("skills", "update", "one");
  for (const part of ["one: version bbbbbbbbbbbb, made on 2026-12-22", "changed  SKILL.md", "new      more.md", "gone     old.md", "-old\n", "+new\n", "It holds a program.", "waits for your reading"]) expect(said).toContain(part);
  expect(io.ask.mock.calls.slice(-2).map(call => call[1])).toEqual(["look", "take"]);
  expect(io.renew).toHaveBeenCalledWith(expect.objectContaining({ source: expect.objectContaining({ commit: version }) }), {}, "seen");
  expect(io.audit).toHaveBeenLastCalledWith(expect.objectContaining({ auditType: "renew", payload: { by: "terminal", username: null } }));
  // One skill that cannot be renewed does not hold up the others.
  io.renew.mockImplementationOnce(() => { throw new Error("Other files came the second time."); });
  await expect(run("skills", "update")).rejects.toThrow("gone: The address has no such skill any more.\none: Other files came the second time.");
  expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("same: you have the newest version.");
  expect(io.apply).toHaveBeenCalledOnce();
});

test("saved skills and settings stay private and never replace earlier files", async () => {
  expect(await run("skills", "save", "one")).toContain("Look at these places");
  expect(statSync(join(root, "sample.zip")).mode & 0o777).toBe(0o600);
  await expect(run("skills", "save", "one")).rejects.toThrow("already");
  const file = join(root, "settings.json");
  await run("settings", "export", file);
  await expect(run("settings", "export", file)).rejects.toThrow("already");
  expect(readFileSync(file, "utf8")).toBe("sample\n");
  expect(await run("settings", "path")).toContain("not there yet");
});

test("import leaves careful settings behind and takes personal lines only by request", async () => {
  const path = join(root, "settings");
  writeFileSync(path, "sample");
  expect(await run("settings", "import", path, "--yes")).toMatch(/Stays behind: paid[\s\S]*--about-me/);
  expect(io.lines).toHaveBeenCalledWith("me", [], { workspace: root });
  expect(io.allow).not.toHaveBeenCalled();
  await run("settings", "import", path, "--yes", "--about-me");
  expect(io.allow).toHaveBeenCalledWith(root);
  expect(io.lines).toHaveBeenLastCalledWith("me", [{ text: "Notes" }], { workspace: root });
  expect(io.change).toHaveBeenLastCalledWith("me", { volume: 2 }, { workspace: root });
  writeFileSync(path, "x".repeat(101));
  await expect(run("settings", "import", path)).rejects.toThrow("too large");
});

test("personal sets, preview and undo leave sensitive choices for an explicit yes", async () => {
  expect(await run("settings", "sets")).toContain("quiet");
  await run("settings", "sets", "--keep", "Mine");
  expect(io.keep).toHaveBeenCalledWith("me", "Mine", { workspace: root });
  await run("settings", "sets", "--remove", "Mine");
  expect(io.forget).toHaveBeenCalledOnce();
  await expect(run("settings", "use", "bad")).rejects.toThrow("no set");
  expect(await run("settings", "use", "Quiet")).toContain("Nothing changed");
  expect(io.change).not.toHaveBeenCalled();
  expect(await run("settings", "use", "quiet", "--yes")).toContain("settings undo");
  io.last.mockReturnValue({ paid: 1 });
  await expect(run("settings", "undo")).rejects.toThrow("undo --yes");
  expect(await run("settings", "undo", "--yes")).toContain("current");
  expect(io.change).toHaveBeenLastCalledWith("me", { paid: 1 }, { workspace: root });
});
