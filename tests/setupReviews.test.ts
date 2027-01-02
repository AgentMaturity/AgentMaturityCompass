import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { beforeEach, expect, test, vi } from "vitest";
import { listOtherPrograms, planProgram, planProgramRemoval } from "../src/agent/otherPrograms.js";
import { listSetups, planSetup, planSetupRemoval, type SetupOffer } from "../src/presets/presetForm.js";
import { initPresets, presetChoices, resolvePreset, savePresets, type AgentPreset } from "../src/presets/agentPresets.js";

const io = vi.hoisted(() => ({ hosts: vi.fn(), bytes: vi.fn(), publish: vi.fn(), pin: vi.fn(), verify: vi.fn() }));
vi.mock("../src/studio/localOwner.js", () => ({
  changedMeanwhile: (code: string) => new Error(code),
  StepRefusal: class extends Error {
    constructor(_: number, _code: string, message: string) {
      super(message);
    }
  }
}));
vi.mock("../src/mode/mode.js", () => ({ assertOwnerMode: vi.fn() }));
vi.mock("../src/agent/stubProvider.js", () => ({ STUB_PROVIDER_ID: "stub", STUB_PROVIDER_MODEL: "stub" }));
vi.mock("../src/skills/skillSteps.js", () => ({ keyLineIn: () => null }));
vi.mock("../src/agent/compaction/promptPressure.js", async () => ({ compactionPolicySchema: (await import("zod")).z.never() }));
vi.mock("../src/settings/chatSettings.js", () => ({ chatChoices: vi.fn() }));
vi.mock("../src/settings/settingsStore.js", () => ({ settingsFrom: () => ({}), SettingsError: class extends Error {} }));
vi.mock("../src/studio/chatSetup.js", () => ({
  MANAGED_SETUP: /^(a4-|evolve-)/,
  chatSetup: (preset: AgentPreset) =>
    preset.toolMode === "code"
      ? null
      : { name: preset.id, provider: preset.providerId, model: preset.model, words: preset.persona, tools: preset.tools, settings: {} }
}));
vi.mock("../src/org/orgSigner.js", () => ({ signSerializedPayloadWithAuditor: () => ({}) }));
vi.mock("../src/org/orgSignatureBytes.js", () => ({ verifyAuditorSignatureBytes: io.verify }));
vi.mock("../src/org/preparedOrgPairs.js", () => ({
  captureOrgPairs: vi.fn(),
  orgPairBytes: io.bytes,
  assertOrgPairsCurrent: vi.fn(),
  OrgPairsPublicationError: class extends Error {},
  prepareOrgPairsAsync: (
    _: string,
    [file]: [{ path: string; bytes: Buffer }],
    options: { assertInputsCurrent: () => void; beforePublish: () => void }
  ) => ({
    publish() {
      options.assertInputsCurrent();
      options.beforePublish();
      writeFileSync(file.path, file.bytes);
      writeFileSync(file.path + ".sig", "fixture");
    }
  })
}));
vi.mock("../src/acp/client/acpDelegateClient.js", () => ({ delegateRefusal: () => null }));
vi.mock("../src/acp/client/hostsConfig.js", () => ({
  hostsConfigPath: (root: string) => join(root, ".amc", "hosts.yaml"),
  loadVerifiedHosts: io.hosts,
  parseHosts: (bytes: Buffer) => YAML.parse(bytes.toString()),
  publishHosts: io.publish,
  pinLabel: () => "verified",
  delegateLaunch: (entry: unknown) => entry
}));
vi.mock("../src/governor/yesOutcomes.js", () => ({
  rulesInForce: () => ({ tools: { tools: { allowedTools: [{ name: "acp_delegate" }] } } }),
  kindOutcomes: () => [{ sentence: "Ask first" }]
}));
vi.mock("../src/mcp/mcpExecutablePin.js", () => ({ reviewMcpExecutable: io.pin, McpExecutableRefused: class extends Error {} }));
const offer: SetupOffer = {
  tools: { ready: true, names: ["read"], digest: "a".repeat(64) },
  connected: () => true,
  usesFolder: () => true,
  chatAi: (ai) => ai
};
const form = {
  name: "Reader",
  provider: "openai",
  model: "small",
  about: "",
  words: "Read slowly",
  folder: true,
  tools: ["read"],
  asking: "plan",
  steps: 3,
  effort: "high",
  helpers: null,
  replaces: null
} as const;
const program = { name: "reader", place: process.execPath, words: ["--version"], minutes: 2, folder: null, replaces: false };
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(process.env.AMC_HOME!, "review-"));
  vi.resetAllMocks();
  io.verify.mockReturnValue({ valid: true });
  io.bytes.mockReturnValue(null);
  io.pin.mockReturnValue({ kind: "files", executable: { path: program.place, sha256: "reviewed" } });
});
test("a reviewed setup hides its instructions from others and keeps typed choices", async () => {
  initPresets(root);
  const first = listSetups(root, true);
  const change = planSetup(root, form, first.seen, offer);
  expect(YAML.parse(change.text)).toMatchObject({ toolNames: ["read"], toolsDigest: offer.tools.digest, approveTools: "WRITE_HIGH" });
  expect(listSetups(root, true)).toEqual(first);
  const actor = vi.fn();
  await change.sign(actor);
  expect(actor).toHaveBeenCalled();
  const saved = listSetups(root, true);
  expect(saved.setups[0]?.words).toBe("Read slowly");
  expect(listSetups(root, false).setups[0]).not.toHaveProperty("words");
  expect(resolvePreset(root, "Reader", first.seen)).toMatchObject({ ok: false, reason: expect.stringContaining("changed") });
  const result = resolvePreset(root, "Reader", saved.seen);
  if (!result.ok) throw new Error(result.reason);
  expect(presetChoices({}, result.preset)).toEqual({ approvalMode: "plan", approveTools: undefined, effort: "high" });
  expect(presetChoices({ thinking: "off", approvalMode: "untrusted" }, result.preset)).toEqual({});
  expect(() => planSetup(root, { ...form, name: "reader" }, saved.seen, offer)).toThrow("already");
  await planSetup(
    root,
    { ...form, replaces: "Reader", tools: null, helpers: { atOnce: 2, minutes: 5, may: "read" } },
    saved.seen,
    offer
  ).sign(actor);
  expect(() => planSetupRemoval(root, "Reader", saved.seen)).toThrow("CHANGED");
  await planSetupRemoval(root, "Reader", listSetups(root, true).seen).sign(actor);
  expect(listSetups(root, true).setups).toEqual([]);
});
test("unavailable tools, hidden signs and managed names cannot enter a setup", () => {
  expect(() => planSetup(root, { ...form, name: "a4-built" }, "", offer)).toThrow("another name");
  expect(() => planSetup(root, { ...form, words: "a\u200bb" }, "", offer)).toThrow("nobody can see");
  expect(() => planSetup(root, { ...form, folder: false }, "", offer)).toThrow("need the folder");
  expect(() => planSetup(root, { ...form, tools: [] }, "", offer)).toThrow("at least one");
  expect(() => planSetup(root, { ...form, tools: ["write"] }, "", offer)).toThrow("write");
  expect(() => planSetup(root, form, "", { ...offer, connected: () => false })).toThrow("not connected");
  expect(() => planSetup(root, form, "", { ...offer, usesFolder: () => false })).toThrow("cannot use a folder");
});
test("terminal presets stay separate and invalid entries never replace them", () => {
  const one = { id: "cli", description: "Code", providerId: "openai", model: "small", toolMode: "code" };
  savePresets(root, [one]);
  expect(() => savePresets(root, [{ ...one, model: 3 }])).toThrow("model");
  expect(() => savePresets(root, [{ ...one, fallbacks: [{ providerId: "openai", model: "other" }] }])).toThrow("fallbacks");
  expect(listSetups(root, true).terminal).toEqual(["cli"]);
  expect(resolvePreset(root, "missing")).toMatchObject({ ok: false, reason: expect.stringContaining("workspace has: cli") });
  io.verify.mockReturnValue({ valid: false });
  expect(listSetups(root, true).damaged).toContain("signature");
  expect(() => planSetup(root, form, "", offer)).toThrow("signed list");
});
test("the program review pins the executable and removing it only edits the list", async () => {
  const step = planProgram(root, program, "");
  expect(step.program).toBe("reviewed");
  expect(io.publish).not.toHaveBeenCalled();
  await expect(
    step.sign(() => {
      throw new Error("owner left");
    })
  ).rejects.toThrow("could not sign");
  expect(io.publish).not.toHaveBeenCalled();
  await step.sign(vi.fn());
  const bytes = io.publish.mock.calls[0]![1] as Buffer;
  io.bytes.mockReturnValue(bytes);
  io.hosts.mockReturnValue({ ok: true, config: YAML.parse(bytes.toString()) });
  const list = listOtherPrograms(root);
  expect(list).toMatchObject({ seen: step.fingerprint, offered: true, programs: [{ minutes: 2, problem: null }] });
  io.pin.mockReturnValue({ kind: "files", executable: { path: program.place, sha256: "changed" } });
  expect(listOtherPrograms(root).programs[0]?.problem).toContain("changed");
  expect(() => planProgram(root, program, list.seen)).toThrow("already");
  expect(() => planProgramRemoval(root, "reader", "")).toThrow("CHANGED");
  const remove = planProgramRemoval(root, "reader", list.seen);
  expect(remove.text).toBe("");
  await remove.sign(vi.fn());
  expect(YAML.parse(io.publish.mock.calls[1]![1].toString()).hosts.delegates).toEqual([]);
});
test("a program needs a valid name and an absolute path to a file", () => {
  expect(() => planProgram(root, { ...program, name: "Bad Name" }, "")).toThrow("small letters");
  expect(() => planProgram(root, { ...program, place: "reader" }, "")).toThrow("full place");
  expect(() => planProgram(root, { ...program, place: root }, "")).toThrow("no program");
  expect(() => planProgram(root, { ...program, replaces: true }, "")).toThrow("CHANGED");
});

test("approval, tool and helper settings reject inconsistent combinations before saving", () => {
  const base = { id: "reader", description: "review", providerId: "openai", model: "small" };
  for (const extra of [
    { approvalMode: "plan" },
    { toolNames: ["read"] },
    { delegate: { enabled: false, stopConditions: ["timeout-ms:0"] } }
  ]) {
    expect(() => savePresets(root, [{ ...base, ...extra }])).toThrow("not valid");
  }
  expect(resolvePreset(root, "reader")).toMatchObject({ ok: false, reason: expect.stringContaining("no presets") });
  savePresets(root, [base]);
  io.verify.mockImplementationOnce(() => {
    throw new Error("unreadable signature");
  });
  expect(resolvePreset(root, "reader")).toMatchObject({ ok: false, reason: expect.stringContaining("unreadable signature") });
});
