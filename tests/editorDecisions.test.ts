import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { backgroundCommands } from "../src/acp/acpBackground.js";
import { openKeyForEditor } from "../src/acp/editorKey.js";
import { editorsNow, mayShowQuestions, takeEditorBack } from "../src/acp/editorQuestions.js";
const io = vi.hoisted(() => ({
  allow: vi.fn(),
  end: vi.fn(),
  held: vi.fn(),
  permissions: vi.fn(),
  open: vi.fn(),
  remember: vi.fn(),
  prompt: vi.fn(),
  operator: vi.fn(),
  unlock: vi.fn(),
  file: vi.fn(),
  local: vi.fn()
}));
vi.mock("inquirer", () => ({ default: { createPromptModule: () => io.prompt } }));
vi.mock("../src/approvals/approvalEligibility.js", () => ({ cliInitiator: () => "pat" }));
vi.mock("../src/approvals/editorYes.js", () => ({
  EDITOR_NAMES: { zed: "Zed" },
  editorNamed: (s: string) => (s === "zed" ? s : null),
  editorPermission: io.held,
  editorPermissions: io.permissions,
  allowEditor: io.allow,
  endEditor: io.end
}));
vi.mock("../src/cli/ask/askWords.js", () => ({ AskRefusal: class extends Error {} }));
vi.mock("../src/vault/keptFolder.js", () => ({ openKeptFolder: io.open, KEPT_FOLDER_WORDS: { unanchored: "not confirmed" } }));
vi.mock("../src/vault/nobodyHere.js", () => ({ rememberEditor: io.remember }));
vi.mock("../src/vault/vault.js", () => ({
  vaultStatus: () => ({ unlocked: false }),
  vaultExists: () => true,
  vaultOpensWith: (_: string, s: string) => s === "fixture",
  unlockVault: io.unlock
}));
vi.mock("../src/vault/localPassphrase.js", () => ({ loadLocalVaultPassphrase: io.local }));
vi.mock("../src/vault/passphraseFile.js", () => ({ vaultPassphraseFromEnv: io.file }));
vi.mock("../src/vault/operatorContext.js", () => ({ interactiveOperator: io.operator, operatorRefusalText: () => "operator required" }));
vi.mock("../src/acp/acpStartupRefusal.js", () => ({ AcpKeyLocked: class extends Error {} }));
const workspace = process.env.AMC_HOME!;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  io.held.mockReturnValue(null);
  io.operator.mockReturnValue({ ok: true });
  io.local.mockReturnValue({ loaded: false });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test("background controls bind a stop to the launching owner and a usable session", () => {
  const stop = vi.fn(() => true),
    entry = { session: { stopBackgroundCommand: stop, backgroundCommands: () => [{ id: "job" }] } } as unknown as NonNullable<
      Parameters<typeof backgroundCommands>[1]
    >;
  const owner = { steeringOwner: { surface: "acp", principalRef: "pat" } } as Parameters<typeof backgroundCommands>[2];
  expect(() => backgroundCommands({}, entry, {})).toThrow("no background");
  for (const params of [null, [], { other: true }, { stop: 1 }])
    expect(() => backgroundCommands(params, entry, owner)).toThrow("sessionId and stop");
  expect(() => backgroundCommands({ stop: "job" }, { ...entry, releasing: true }, owner)).toThrow("usable");
  expect(backgroundCommands({}, entry, owner)).toEqual({ commands: [{ id: "job" }], stopped: false });
  expect(stop).not.toHaveBeenCalled();
  expect(backgroundCommands({ stop: "job" }, entry, owner).stopped).toBe(true);
  expect(stop).toHaveBeenCalledWith("job", owner.steeringOwner);
});

test("a locked editor gives setup instructions and rechecks permission after startup", () => {
  expect(() => openKeyForEditor(workspace, "unknown")).toThrow("zed or jetbrains");
  io.open
    .mockReturnValueOnce({ opened: false, reason: "locked" })
    .mockReturnValueOnce({ opened: false, reason: "unanchored" })
    .mockReturnValue({ opened: true });
  expect(() => openKeyForEditor(workspace)).toThrow("--passphrase-file");
  expect(() => openKeyForEditor(workspace)).toThrow("not confirmed");
  expect(openKeyForEditor(workspace, "zed")).toBe("zed");
  const remembered = io.remember.mock.calls[0]?.[1] as { asks: () => boolean };
  expect(remembered.asks()).toBe(false);
  io.held.mockReturnValue({});
  expect(remembered.asks()).toBe(true);
});

test("permission requires a terminal, affirmative answer and an opening key", async () => {
  const ask = () => mayShowQuestions(workspace, "zed", "file", vi.fn());
  io.operator.mockReturnValueOnce({ ok: false });
  expect(await ask()).toBe(false);
  expect(io.prompt).not.toHaveBeenCalled();
  io.prompt.mockResolvedValueOnce({ yes: false }).mockResolvedValue({ yes: true });
  expect(await ask()).toBe(false);
  io.file.mockReturnValueOnce("bad").mockReturnValue("fixture");
  await expect(ask()).rejects.toThrow("locked");
  expect(io.allow).not.toHaveBeenCalled();
  expect(await ask()).toBe(true);
  expect(io.unlock).toHaveBeenCalledWith(workspace, "fixture");
  expect(io.allow).toHaveBeenCalledWith(workspace, "zed", "pat");
  io.held.mockReturnValue({});
  expect(await ask()).toBe(true);
  expect(io.allow).toHaveBeenCalledOnce();
});

test("taking permission back applies even when the record cannot be signed", async () => {
  const held = { editor: "zed", from: 0, givenBy: "Pat" };
  io.permissions.mockReturnValueOnce([]).mockReturnValue([held]);
  expect(editorsNow(workspace)[0]).toContain("No editor");
  expect(editorsNow(workspace)[0]).toContain("Pat allowed");
  const stop = () => takeEditorBack(workspace, "zed", undefined);
  expect(await stop()).toContain("Nothing was changed");
  io.held.mockReturnValue(held);
  io.operator.mockReturnValueOnce({ ok: false });
  await expect(stop()).rejects.toThrow("operator required");
  io.end.mockResolvedValue(false);
  expect(await stop()).toMatch(/at once.*could not sign/);
  expect(io.end).toHaveBeenCalledWith(workspace, held, "pat");
});
