import { settingsAt } from "../../src/evidence/settingsAt.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
/** The settings that count for everybody in a workspace: they stand in its signed files, and only an owner changes them. */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { beforeEach, describe, expect, test, vi } from "vitest";

const disk = vi.hoisted(() => ({ failsAt: "" }));
// Only the last step of one file fails, as it does on a full or broken disk. Everything else is real.
vi.mock("node:fs", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, renameSync: (from: string, to: string) => { if (to === disk.failsAt) throw new Error("the disk stopped"); actual.renameSync(from, to); } };
});
vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());

import { writeRuntimeFirewallPolicy } from "../../src/runtime/firewall.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { setMode } from "../../src/mode/mode.js";
import * as audit from "../../src/ops/audit.js";
import { loadOpsPolicy, opsPolicyPath, opsPolicySigPath, signOpsPolicy, verifyOpsPolicySignature } from "../../src/ops/policy.js";
import { changeKept, KEEPERS, keptSetting, keptView, type KeptChange } from "../../src/settings/keptSettings.js";
import { isSettingId } from "../../src/settings/register.js";
import { SettingsError } from "../../src/settings/settingsStore.js";
import { settingIdShape, SETTING_GROUPS, type SettingValue } from "../../src/settings/settingTypes.js";
import { lockVault } from "../../src/vault/vault.js";
import { installLayer } from "../helpers/managedLayer.js";
import { trustFolderForTest } from "../helpers/trustFolder.js";
import { at } from "./home.js";
import { ownWorkspace } from "./workspace.js";

ownWorkspace();
beforeEach(() => { disk.failsAt = ""; });

const KEPT = KEEPERS.flatMap(({ file, settings }) => Object.entries(settings).map(([id, setting]) => ({ id, setting, file })));
const OPS = ".amc/ops-policy.yaml";
const FILTER = ".amc/firewall/policy.json";
const noFilter = "There is no .amc/firewall/policy.json here yet, so AMC works with what it came with. An owner makes it with: amc firewall enable";
const seenOf = (file = OPS): string | null => keptView(at.project).files.find(one => one.file === file)!.seen;
const valueOf = (id: string): readonly [unknown, string] => { const { value, from } = keptView(at.project).settings.find(one => one.id === id)!; return [value, from]; };
const change = (values: KeptChange["values"], more: Partial<KeptChange> = {}): Promise<void> =>
  changeKept({ workspace: at.project, ownerId: "owner-1", checkOwner: () => undefined, values, seen: seenOf(), ...more });
/** What AMC answers instead of changing something. */
async function refused(work: Promise<void>): Promise<[string, number, string]> {
  const error = await work.then(() => undefined, (problem: unknown) => problem);
  expect(error).toBeInstanceOf(SettingsError);
  const { code, statusCode, message } = error as SettingsError;
  return [code, statusCode, message];
}
const bytes = (): string => readFileSync(opsPolicyPath(at.project), "utf8") + readFileSync(opsPolicySigPath(at.project), "utf8");
function notes(): Record<string, unknown>[] {
  const ledger = openLedger(at.project);
  try {
    return ledger.getAllEvents().map(event => ({ meta: JSON.parse(event.meta_json) as Record<string, unknown>, said: event.payload_inline }))
      .filter(({ meta }) => String(meta.auditType).startsWith("SETTINGS_")).map(({ meta, said }) => ({ severity: meta.severity, ...JSON.parse(said!) as Record<string, unknown> }));
  } finally { ledger.close(); }
}

/** For each setting: a value that is stricter, and one that is less strict. */
const DIRECTION: Readonly<Record<string, { readonly strict: SettingValue; readonly loose: SettingValue; readonly confirm?: "both" | "neither" }>> = {
  "privacy.only-ais": { strict: true, loose: false },
  "ai.highest-thinking": { strict: "low", loose: "high" },
  "ai.fast-way": { strict: false, loose: true },
  "start.for-everybody": { strict: {}, loose: { "look.theme": "dark" }, confirm: "neither" },
  "records.words-days": { strict: 90, loose: 7 },
  "records.archive-days": { strict: 30, loose: 3, confirm: "both" },
  "records.checks-days": { strict: 90, loose: 3 },
  "filter.warn-from": { strict: 10, loose: 25 },
  "filter.refuse-from": { strict: 40, loose: 80 },
  "filter.injection": { strict: true, loose: false },
  "filter.keys": { strict: true, loose: false },
  "filter.destroy": { strict: true, loose: false },
  "filter.personal": { strict: true, loose: false },
  "filter.long": { strict: true, loose: false },
  "ai.addresses": { strict: {}, loose: { anthropic: "https://ai.example.org FIRM_AI_API_KEY" }, confirm: "both" },
  "ai.agent-keys": { strict: {}, loose: { "shop/anthropic": "AGENT_SHOP_ANTHROPIC_API_KEY https://api.anthropic.com" }, confirm: "both" },
  "web.open-pages": { strict: false, loose: true },
  "web.most-searches": { strict: 2, loose: 4 },
  "web.search": { strict: "", loose: "https://search.example.org" },
  "web.results": { strict: 2, loose: 8, confirm: "neither" },
  "web.wait": { strict: 5, loose: 30, confirm: "neither" },
  "web.closed-sites": { strict: ["example.org"], loose: [] },
  "records.copy-warning": { strict: 3, loose: 30 },
  "records.copy-locked": { strict: true, loose: false },
  "records.log-days": { strict: 90, loose: 2 },
  "records.log-size": { strict: 500, loose: 5 },
  "rules.private-chats": { strict: false, loose: true }
};

describe("every setting of a signed file", () => {
  test("has a name of its own, a group, and words", () => {
    for (const { id, setting } of KEPT) {
      expect(settingIdShape.safeParse(id).success, id).toBe(true);
      expect(isSettingId(id), `${id} is also a personal setting`).toBe(false);
      expect(Object.hasOwn(SETTING_GROUPS, setting.group), id).toBe(true);
      expect([setting.title, setting.help].every(words => words.length > 3), id).toBe(true);
    }
    expect(new Set(KEPT.map(({ id }) => id)).size).toBe(KEPT.length);
  });

  test("AMC shows what the file of a new workspace holds, and without the file the same values", () => {
    const fresh = keptView(at.project);
    expect(fresh.files.map(({ seen, problem }) => [typeof seen, problem])).toEqual(KEEPERS.map(({ file }) => file === FILTER ? ["object", noFilter] : ["string", null]));
    for (const { id, setting } of KEPT) expect(valueOf(id), id).toEqual([setting.control.default, "default"]);
    for (const path of [opsPolicyPath(at.project), opsPolicySigPath(at.project)]) rmSync(path);
    const without = keptView(at.project);
    expect(without.settings).toEqual(fresh.settings);
    expect(without.files.find(({ file }) => file === OPS)).toEqual({ file: OPS, seen: null,
      problem: "There is no .amc/ops-policy.yaml here yet, so AMC works with what it came with. An owner makes it with: amc ops init" });
  });

  for (const { file } of KEEPERS) describe(file, () => {
    const rows = KEPT.filter(one => one.file === file);
    const write = (id: string, value: SettingValue, confirmed = false) => change({ [id]: value }, { seen: seenOf(file), confirmed });
    beforeEach(() => {
      if (file === FILTER) writeRuntimeFirewallPolicy({ workspace: at.project, mode: "warn" });
      if (file === ".amc/ais.yaml") trustFolderForTest(at.project);
    });

    test("the file takes every choice and the ends of each range", async () => {
      for (const { id, setting: { control } } of rows) {
        const ends = control.kind === "number" ? [control.min, control.max] : control.kind === "choice" ? Object.keys(control.values)
          : control.kind === "switch" ? [false, true] : [DIRECTION[id]!.loose, DIRECTION[id]!.strict];
        // The first risk level may not exceed the second.
        if (id === "filter.warn-from") await write("filter.refuse-from", 100, true);
        for (const value of ends) {
          await write(id, value, true);
          expect(valueOf(id)[0], id).toEqual(value);
          expect(seenOf(file), id).toBeTypeOf("string");
        }
        if (id === "filter.warn-from") await write(id, 1, true);
      }
      if (file === OPS) expect(verifyOpsPolicySignature(at.project).valid).toBe(true);
    }, 60_000);

    test("the owner confirms each change that makes a rule less strict or moves a question or a bill", async () => {
      expect(Object.keys(DIRECTION).sort()).toEqual(KEPT.map(({ id }) => id).sort());
      for (const { id } of rows) {
        const { strict, loose, confirm } = DIRECTION[id]!;
        await write(id, strict, true);
        for (const [value, needsYes] of [[loose, confirm !== "neither"], [strict, confirm === "both"]] as const) {
          if (needsYes) {
            const before = file === OPS ? bytes() : seenOf(file);
            const [code, status, words] = await refused(write(id, value));
            expect([code, status], id).toEqual(["WEAKER_NEEDS_YES", 409]);
            expect(words, id).toContain(`This makes AMC less strict. ${keptSetting(id)!.title}: from `);
            expect(file === OPS ? bytes() : seenOf(file), id).toBe(before);
          }
          await write(id, value, needsYes);
          expect(valueOf(id)[0], id).toEqual(value);
        }
      }
    }, 60_000);
  });
});

describe("a change", () => {
  test("is signed, keeps the owner's own words in the file, and counts for AMC", async () => {
    const path = opsPolicyPath(at.project);
    await change({ "records.copy-warning": 3 });
    writeFileSync(path, readFileSync(path, "utf8").replace("    maxBackupAgeDaysWarning: 3\n", "    # Our auditor asked for this.\n    maxBackupAgeDaysWarning: 3 # days\n"));
    signOpsPolicy(at.project);
    const before = readFileSync(path, "utf8");
    expect(before).toContain("# Our auditor asked for this.\n");
    await change({ "records.copy-warning": 5, "records.log-days": 60 }, { confirmed: true });
    expect(readFileSync(path, "utf8")).toBe(before.replace("maxBackupAgeDaysWarning: 3 # days", "maxBackupAgeDaysWarning: 5 # days").replace("rotateLogsDays: 14", "rotateLogsDays: 60"));
    expect(verifyOpsPolicySignature(at.project).valid).toBe(true);
    expect(loadOpsPolicy(at.project).opsPolicy).toMatchObject({ backups: { maxBackupAgeDaysWarning: 5 }, maintenance: { rotateLogsDays: 60 } });
    expect([valueOf("records.copy-warning"), valueOf("records.log-days")]).toEqual([[5, "workspace"], [60, "workspace"]]);
    await change({ "records.copy-warning": null, "records.log-days": null }, { confirmed: true });
    expect([valueOf("records.copy-warning"), valueOf("records.log-days")]).toEqual([[7, "default"], [14, "default"]]);
  });

  test("leaves a signed note that says who changed what, from which file", async () => {
    const seen = seenOf();
    await change({ "records.copy-warning": 3 }, { seen });
    await change({ "records.copy-warning": 9, "records.log-size": 80 }, { ownerId: null, confirmed: true });
    expect(notes()).toMatchObject([
      { auditType: "SETTINGS_CHANGED", severity: "MEDIUM", ownerUserId: "owner-1", through: "browser", file: OPS, previousDigest: seen, changes: [{ id: "records.copy-warning", from: 7, to: 3, weaker: false }] },
      { auditType: "SETTINGS_CHANGED", severity: "HIGH", ownerUserId: null, through: "terminal",
        changes: [{ id: "records.copy-warning", from: 3, to: 9, weaker: true }, { id: "records.log-size", from: 50, to: 80, weaker: false }] }
    ]);
  });

  test("to what counts already does nothing", async () => {
    const before = bytes();
    await change({ "records.copy-warning": 7, "records.copy-locked": null });
    expect([bytes(), notes()]).toEqual([before, []]);
  });
});

describe("nothing changes, and AMC says why", () => {
  test.each<[string, () => Promise<void>, [string, number, string]]>([
    ["a name that no workspace knows", () => change({ "records.colour": 3 }), ["SETTING_UNKNOWN", 404, "This workspace has no setting records.colour."]],
    ["a personal setting", () => change({ "look.theme": "dark" }), ["SETTING_UNKNOWN", 404, "This workspace has no setting look.theme."]],
    ["a value that the setting does not take", () => change({ "records.copy-warning": 0 }), ["VALUE_REFUSED", 400, 'AMC cannot use this value for "When a copy is too old". It can be a number from 1 to 365.']],
    ["no setting at all", () => change({}), ["INPUT_INVALID", 400, "Change the settings of one file at a time."]],
    ["somebody was faster", () => change({ "records.copy-warning": 3 }, { seen: "0".repeat(64) }), ["SETTINGS_CHANGED", 409, "Somebody changed these settings while you read them. Look at them again."]],
    ["an AI started AMC", () => { vi.stubEnv("CLAUDECODE", "1"); return change({ "records.copy-warning": 3 }); },
      ["AGENT_PROCESS", 403, "An AI started this AMC, so AMC does not change the settings of the workspace. Start AMC yourself and try again."]],
    ["AMC works for an agent here", () => { setMode(at.project, "agent"); return change({ "records.copy-warning": 3 }); },
      ["AGENT_PROCESS", 403, "An AI started this AMC, so AMC does not change the settings of the workspace. Start AMC yourself and try again."]],
    ["AMC does not sign here", () => { vi.stubEnv("AMC_NO_SIGN", "1"); return change({ "records.copy-warning": 3 }); }, ["NO_SIGNING", 409, "AMC runs without signing here, so it changes no setting of the workspace."]],
    ["the key store is locked", () => { lockVault(at.project); vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined); return change({ "records.copy-warning": 3 }); },
      ["VAULT_LOCKED", 423, "The key store of AMC is locked, so AMC cannot sign the change. Unlock it, then try again."]],
    ["the organisation asks for a longer time", () => { installLayer({ retention: { minimumDays: { logs: 400 } } }); return change({ "records.log-days": 30 }); },
      ["NOT_SAVED", 409, expect.stringMatching(/^These settings do not meet a rule about how long records stay: .*maintenance\.rotateLogsDays 30 days undercuts the 400-day logs minimum of managed-floor:acme-eng#7 .*\. Nothing changed\.$/) as unknown as string]]
  ])("%s", async (_why, work, answer) => {
    const before = bytes();
    expect(await refused(work())).toEqual(answer);
    vi.stubEnv("AMC_NO_SIGN", "0"); vi.stubEnv("AMC_VAULT_PASSPHRASE", "settings-fixture");
    expect([bytes(), notes()]).toEqual([before, []]);
  });

  test("the file was changed after somebody signed it", async () => {
    const files = keptView(at.project).files;
    const path = opsPolicyPath(at.project), seen = seenOf();
    writeFileSync(path, readFileSync(path, "utf8").replace("maxBackupAgeDaysWarning: 7", "maxBackupAgeDaysWarning: 300"));
    const before = bytes(), words = "AMC cannot check the signature of .amc/ops-policy.yaml, so it changes nothing there. Run amc verify all to see what is wrong.";
    expect(keptView(at.project).files).toEqual(files.map(row => row.file === OPS ? { file: OPS, seen: null, problem: words } : row));
    expect(valueOf("records.copy-warning")).toEqual([7, "default"]);
    expect(await refused(change({ "records.copy-warning": 3 }, { seen }))).toEqual(["NOT_CHECKED", 409, words]);
    expect([bytes(), notes()]).toEqual([before, []]);
  });

  test("there is no file yet: AMC makes none", async () => {
    for (const path of [opsPolicyPath(at.project), opsPolicySigPath(at.project)]) rmSync(path);
    expect(await refused(change({ "records.copy-warning": 3 }))).toEqual(["NO_FILE", 409, "There is no .amc/ops-policy.yaml here yet, so AMC works with what it came with. An owner makes it with: amc ops init"]);
    expect(existsSync(opsPolicyPath(at.project))).toBe(false);
  });

  test("the owner signed out while AMC was signing", async () => {
    let asked = 0;
    const before = bytes();
    const work = change({ "records.copy-warning": 3 }, { checkOwner: () => { asked += 1; if (asked > 1) throw new Error("gone"); } });
    expect(await refused(work)).toEqual(["NOT_SAVED", 409, "AMC could not save this. Nothing changed."]);
    expect([bytes(), notes()]).toEqual([before, []]);
  });

  test("the signed note cannot be written", async () => {
    const before = bytes();
    vi.spyOn(audit, "appendOpsAuditEvent").mockImplementationOnce(() => { throw new Error("/secret/place is full"); });
    expect(await refused(change({ "records.copy-warning": 3 }))).toEqual(["NOT_SAVED", 409, "AMC could not save this. Nothing changed."]);
    expect([bytes(), notes()]).toEqual([before, []]);
  });

  test.each([["signature", opsPolicySigPath], ["file", opsPolicyPath]] as const)("the disk stops at the %s: the settings before still count, and a second note says so", async (_which, path) => {
    const before = bytes();
    disk.failsAt = path(at.project);
    expect(await refused(change({ "records.copy-warning": 3 }))).toEqual(["NOT_SAVED", 409, "AMC could not save this. Nothing changed."]);
    disk.failsAt = "";
    expect(bytes()).toBe(before);
    expect(verifyOpsPolicySignature(at.project).valid).toBe(true);
    expect(notes()).toMatchObject([{ auditType: "SETTINGS_CHANGED", severity: "MEDIUM" }, { auditType: "SETTINGS_NOT_CHANGED", severity: "HIGH", file: OPS, ids: ["records.copy-warning"] }]);
    await change({ "records.copy-warning": 3 });
    expect(valueOf("records.copy-warning")).toEqual([3, "workspace"]);
  });
});

test("the signed history gives the setting before the first later change", async () => {
  pinWorkspaceMonitor(at.project);
  const key = "records.copy-warning";
  const before = valueOf(key)[0];
  await change({ [key]: 4 });
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 2 * 86_400_000);
  try { await change({ [key]: 3 }); } finally { clock.mockRestore(); }
  const day = new Date(now).toLocaleDateString("sv-SE");
  expect(before).not.toBe(4);
  expect(settingsAt(at.project, day, new Set(["OWNER"])).settings).toContainEqual(
    expect.objectContaining({ id: key, value: 4, known: true }));
});
