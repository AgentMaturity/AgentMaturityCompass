import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNANSWERED, unanswered } from "./helpers/terminalAnswers.js";

/**
 * `amc trust pin-monitor` and the pin offered at the end of `amc init`: what the operator is told, what is passed to the
 * pin, and that a failed pin is reported and sets a failing exit code (the pin itself is tested in its own module).
 */
const pin = vi.hoisted(() => ({
  person: vi.fn(() => false),
  status: vi.fn(() => ({  fingerprint: "ab".repeat(32), source: ".amc/keys/monitor.pub", how: "not pinned (not-pinned)", pinned: false,
    admission: "not-pinned" as string | null, detail: "key ab is not pinned for ledger-row" as string | null } as { fingerprint: string; source: string; how: string; pinned: boolean; admission: string | null; detail: string | null; ended?: string; atEnd?: string })),
  pinMonitorKey: vi.fn(),
  prompt: vi.fn()
}));

vi.mock("../src/trust/monitorPin.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/trust/monitorPin.js")>()),
  canConfirmLocalPin: () => false,
  monitorPinStatus: pin.status,
  pinMonitorKey: pin.pinMonitorKey
}));
vi.mock("../src/transparency/configWitness.js", async original => ({ ...await original<object>(), workspaceIsNew: () => false }));
vi.mock("../src/vault/operatorContext.js", async original => ({ ...await original<object>(), interactiveOperator: () => ({ ok: pin.person() }) }));
vi.mock("../src/vault/vaultCli.js", async original => ({ ...await original<object>(), promptPassphrase: vi.fn() }));
vi.mock("inquirer", () => ({ default: { prompt: pin.prompt } }));

const { offerMonitorPin, pinPromptAllowed, registerTrustPinCommand } = await import("../src/cli-trust-pin-command.js");
const { MONITOR_PIN_CHECK_LIST } = await import("../src/trust/monitorPin.js");
const { monitorPinStep } = await import("../src/ledger/ledgerIssuanceVerdict.js");
const { promptPassphrase } = await import("../src/vault/vaultCli.js");

const fingerprint = "ab".repeat(32);
const confirmed = "Confirmed. This computer accepts the key of this folder until 5 April 2030. Type amc trust pin-monitor again before that day.";
const later = "Nothing was confirmed. You can do it later: amc trust pin-monitor";
const backup = ["Copy this file to a safe place away from this computer:", "  /home/trust/root.key",
  "You need it to confirm the key again. Whoever has it can change what this computer trusts."];
const pinned = { fingerprint, expiresAt: "2030-04-05T12:00:00.000Z", listPath: "/home/trust/list.json", listId: "list-1", sequence: 3, alreadyPinned: false, createdRootKey: null };
let out: string[];
let err: string[];

beforeEach(() => {
  out = []; err = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { out.push(args.join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { err.push(args.join(" ")); });
  pin.pinMonitorKey.mockReset();
  pin.prompt.mockReset();
  pin.status.mockClear();
  pin.person.mockReturnValue(false);
  vi.mocked(promptPassphrase).mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

async function run(...args: string[]): Promise<void> {
  const program = new Command().exitOverride();
  registerTrustPinCommand(program.command("trust"));
  await program.parseAsync(["trust", "pin-monitor", ...args], { from: "user" });
}

describe("amc trust pin-monitor", () => {
  it("with --status only shows the fingerprint, its source and whether it is pinned", async () => {
    await run("--status");
    expect(out).toEqual([`Monitor key fingerprint: ${"ab".repeat(32)}`, "Read from: .amc/keys/monitor.pub", "Status: not pinned (not-pinned)"]);
    expect(pin.status).toHaveBeenCalledWith(process.cwd());
    expect(pin.pinMonitorKey).not.toHaveBeenCalled();
  });

  it("states what pinning vouches for, pins with the typed passphrase, and says where and when to renew", async () => {
    pin.pinMonitorKey.mockResolvedValue(pinned);
    pin.person.mockReturnValue(true);
    pin.prompt.mockResolvedValue({ answer: " YES " });
    await run();
    expect(pin.pinMonitorKey).toHaveBeenCalledWith(process.cwd(), { shown: fingerprint, io: { ask: expect.any(Function) } });
    await pin.pinMonitorKey.mock.calls[0]![1].io.ask();
    expect(promptPassphrase).toHaveBeenCalledWith("Passphrase of this folder:");
    expect(out).toContain("AMC signs every record of this folder with one key. This long number is its fingerprint:");
    expect(out.map(word => word.trim())).toContain(fingerprint);
    expect(out.slice(-2)).toEqual([confirmed, "To check your newest chat, type: amc session check"]);
    expect(process.exitCode).toBeUndefined();
  });

  it("passes a named root key and an owner sign-in, and reports a re-sign and a newly created root key", async () => {
    pin.pinMonitorKey.mockResolvedValue({ ...pinned, alreadyPinned: true, sequence: 4, createdRootKey: "/home/trust/root.key" });
    await run("--root-key", "/keys/root.key", "--session-token-file", "/tmp/session.token");
    expect(pin.pinMonitorKey).toHaveBeenCalledWith(process.cwd(), { shown: fingerprint, rootKeyPath: "/keys/root.key", io: { ask: expect.any(Function), sessionTokenFile: "/tmp/session.token" } });
    expect(out).toEqual([`Monitor key fingerprint: ${fingerprint}`, "Read from: .amc/keys/monitor.pub", "Status: not pinned (not-pinned)",
      confirmed, ...backup, "To check your newest chat, type: amc session check"]);
  });

  it("reports a refused pin and sets a failing exit code", async () => {
    pin.pinMonitorKey.mockRejectedValue(new Error("the vault passphrase was not accepted"));
    await run();
    expect(err).toEqual(["the vault passphrase was not accepted"]);
    expect(process.exitCode).toBe(1);
    pin.pinMonitorKey.mockRejectedValue("plain refusal");
    await run();
    expect(err.at(-1)).toBe("plain refusal");
    pin.pinMonitorKey.mockRejectedValue(unanswered());
    await run();
    expect(err.at(-1)).toBe(UNANSWERED);
  });

  it("without a terminal, the refusal names the unattended route and the fingerprint to compare", async () => {
    const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
    pin.pinMonitorKey.mockRejectedValue(new Error("amc trust pin-monitor must be run at an interactive terminal. Refused because stdin is not a terminal."));
    try {
      await run();
    } finally {
      if (tty) Object.defineProperty(process.stdin, "isTTY", tty); else delete (process.stdin as { isTTY?: boolean }).isTTY;
    }
    expect(err).toEqual(["amc trust pin-monitor must be run at an interactive terminal. Refused because stdin is not a terminal."]);
    expect(out.at(-1)).toBe(monitorPinStep("ab".repeat(32)));
    expect(out.at(-1)).toContain("AMC_EXPECTED_MONITOR_FINGERPRINT");
    expect(out.at(-1)).toContain("ab".repeat(32));
    expect(process.exitCode).toBe(1);
  });

  it("without a terminal, a key the trust list refuses is reported without the unattended route", async () => {
    const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
    pin.status.mockReturnValueOnce({ fingerprint: "ab".repeat(32), source: ".amc/keys/monitor.pub", how: "not pinned (revoked)", pinned: false,
      admission: "revoked", detail: "trust list amc-home revoked this key" });
    pin.pinMonitorKey.mockRejectedValue(new Error("amc trust pin-monitor must be run at an interactive terminal. Refused because stdin is not a terminal."));
    try {
      await run();
    } finally {
      if (tty) Object.defineProperty(process.stdin, "isTTY", tty); else delete (process.stdin as { isTTY?: boolean }).isTTY;
    }
    expect(out).toContain("Status: not pinned (revoked)");
    expect(out.some((line) => line.includes("AMC_EXPECTED_MONITOR_FINGERPRINT"))).toBe(false);
    expect(process.exitCode).toBe(1);
  });

  it("without a terminal, a ledger that does not verify is reported without the unattended route", async () => {
    const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
    pin.pinMonitorKey.mockRejectedValue(new Error("the evidence ledger does not verify under this monitor key, so it is not pinned: row 1"));
    try {
      await run();
    } finally {
      if (tty) Object.defineProperty(process.stdin, "isTTY", tty); else delete (process.stdin as { isTTY?: boolean }).isTTY;
    }
    expect(err).toEqual(["the evidence ledger does not verify under this monitor key, so it is not pinned: row 1"]);
    expect(out.some((line) => line.includes("AMC_EXPECTED_MONITOR_FINGERPRINT"))).toBe(false);
    expect(process.exitCode).toBe(1);
  });
});

describe("pinPromptAllowed: the one rule for when amc init and amc up ask about the pin", () => {
  it("asks only a person at a terminal who typed the vault passphrase in this command", () => {
    const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    try {
      Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
      expect(pinPromptAllowed(true)).toBe(true);
      expect(pinPromptAllowed(false)).toBe(false);
      Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
      expect(pinPromptAllowed(true)).toBe(false);
    } finally {
      if (tty) Object.defineProperty(process.stdin, "isTTY", tty); else delete (process.stdin as { isTTY?: boolean }).isTTY;
    }
  });
});

describe("offerMonitorPin at the end of amc init and amc up", () => {
  const line = "Verified artefacts (audit packets, binders, proofs, bundles, certificates) need this workspace's monitor key pinned once. "
    + monitorPinStep("ab".repeat(32));

  it("prints both routes and the fingerprint when nobody can answer a prompt", async () => {
    await offerMonitorPin("/ws", false);
    expect(out).toEqual([line]);
    expect(line).toContain("amc trust pin-monitor");
    expect(line).toContain("AMC_EXPECTED_MONITOR_FINGERPRINT");
    expect(pin.prompt).not.toHaveBeenCalled();
  });

  it("does nothing and prints nothing when the workspace is already pinned", async () => {
    pin.status.mockReturnValueOnce({ fingerprint: "ab".repeat(32), source: ".amc/keys/monitor.pub", how: "pinned (operator)", pinned: true, admission: "admitted", detail: null })
      .mockReturnValueOnce({ fingerprint: "ab".repeat(32), source: ".amc/keys/monitor.pub", how: "pinned (operator)", pinned: true, admission: "admitted", detail: null });
    await offerMonitorPin("/ws", true);
    await offerMonitorPin("/ws", false);
    expect(out).toEqual([]);
    expect(pin.prompt).not.toHaveBeenCalled();
    expect(pin.pinMonitorKey).not.toHaveBeenCalled();
  });

  it("still prints both routes, without a fingerprint, when the key cannot be read, and never throws", async () => {
    pin.status.mockImplementationOnce(() => { throw new Error("no monitor key"); });
    await offerMonitorPin("/ws", true);
    expect(out).toEqual(["Verified artefacts (audit packets, binders, proofs, bundles, certificates) need this workspace's monitor key pinned once. "
      + monitorPinStep(null)]);
    expect(pin.prompt).not.toHaveBeenCalled();
  });

  it("names a trust list that cannot be loaded, in red, and neither offers nor prints the pin step", async () => {
    const how = "the operator trust context could not be loaded: TRUST_LIST_SIGNATURE_INVALID: the AMC home trust list does not verify";
    const unloaded = { fingerprint: "ab".repeat(32), source: ".amc/keys/monitor.pub", how, pinned: false, admission: null, detail: null };
    pin.status.mockReturnValueOnce(unloaded).mockReturnValueOnce(unloaded);
    await offerMonitorPin("/ws", true);
    await offerMonitorPin("/ws", false);
    expect(err).toEqual([`Monitor key pin not checked: ${how}`, `Monitor key pin not checked: ${how}`]);
    expect(out).toEqual([]);
    expect(pin.prompt).not.toHaveBeenCalled();
    expect(pin.pinMonitorKey).not.toHaveBeenCalled();
  });

  it.each([
    ["revoked", "trust list amc-home revoked this key at 2026-01-01T00:00:00.000Z (superseded)"],
    ["distrusted", "key ab is distrusted (key-compromise, operator): leaked"]
  ])("names a key the trust list refuses as %s, in red with the reason, and neither offers nor prints the pin step", async (admission, detail) => {
    pin.status.mockReturnValueOnce({ fingerprint: "ab".repeat(32), source: ".amc/keys/monitor.pub", how: `not pinned (${admission})`, pinned: false, admission, detail });
    pin.prompt.mockResolvedValue({ answer: "" });
    await offerMonitorPin("/ws", true);
    expect(err).toHaveLength(1);
    expect(err[0]).toContain(`Monitor key not admitted (${admission}): ${detail}`);
    expect(err[0]).toContain(MONITOR_PIN_CHECK_LIST);
    expect(out).toEqual([]);
    expect(pin.prompt).not.toHaveBeenCalled();
    expect(pin.pinMonitorKey).not.toHaveBeenCalled();
  });

  it("prints the command when the operator declines", async () => {
    pin.prompt.mockResolvedValue({ answer: "" });
    await offerMonitorPin("/ws", true);
    expect(pin.prompt).toHaveBeenCalledWith([{ type: "input", name: "answer", message: "Type yes to confirm this key on this computer. Press Enter to do it later." }]);
    expect(out.map(word => word.trim())).toContain(fingerprint);
    expect(out.at(-1)).toBe(later);
    expect(pin.pinMonitorKey).not.toHaveBeenCalled();
  });

  it("pins with a passphrase typed at its own prompt, never the one init exported", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "exported-by-init");
    pin.prompt.mockResolvedValue({ answer: "yes" });
    pin.pinMonitorKey.mockImplementation(async () => {
      expect(process.env.AMC_VAULT_PASSPHRASE).toBeUndefined();
      return { ...pinned, createdRootKey: "/home/trust/root.key" };
    });
    try {
      await offerMonitorPin("/ws", true);
    } finally { vi.unstubAllEnvs(); }
    expect(pin.pinMonitorKey).toHaveBeenCalledWith("/ws", { shown: fingerprint, io: { ask: expect.any(Function) } });
    expect(out.slice(-4)).toEqual([confirmed, ...backup]);
  });

  it("says nothing about a root key when the pin used an existing one", async () => {
    pin.prompt.mockResolvedValue({ answer: "yes" });
    pin.pinMonitorKey.mockResolvedValue(pinned);
    await offerMonitorPin("/ws", true);
    expect(out.at(-1)).toBe(confirmed);
    expect(out.join(" ")).not.toContain("Copy this file");
  });

  it("says the pin was not made and still prints the command when the pin fails", async () => {
    pin.prompt.mockResolvedValue({ answer: "yes" });
    pin.pinMonitorKey.mockRejectedValueOnce(new Error("no terminal")).mockRejectedValueOnce("refused").mockRejectedValueOnce(unanswered());
    for (let times = 0; times < 3; times++) await offerMonitorPin("/ws", true);
    expect(err).toEqual(["no terminal", "refused", UNANSWERED]);
    expect(out.filter((entry) => entry === later)).toHaveLength(3);
  });
});

it("Enter keeps a confirmed key as it stands without asking for a passphrase", async () => {
  pin.person.mockReturnValue(true);
  pin.status.mockReturnValueOnce({ ...pin.status(), pinned: true, admission: "admitted" });
  pin.prompt.mockResolvedValue({ answer: "" });
  await run();
  expect(out.at(-1)).toBe("Nothing was changed. Your earlier yes still holds.");
  expect(pin.pinMonitorKey).not.toHaveBeenCalled();
  expect(promptPassphrase).not.toHaveBeenCalled();
});

it("a key revoked before expiry is never offered for confirmation", async () => {
  pin.person.mockReturnValue(true);
  const ended = { ...pin.status(), admission: null, ended: "2026-04-05T12:00:00Z", atEnd: "revoked", detail: null };
  pin.status.mockReturnValueOnce(ended).mockReturnValueOnce(ended);
  await offerMonitorPin("/ws", true);
  expect(err).toEqual(["Your yes for the keys on this computer ended on 5 April 2026. To renew it, type: amc trust pin-monitor"]);
  await run();
  expect(err.at(-1)).toContain("This computer does not accept the key of this folder: revoked.");
  expect(pin.prompt).not.toHaveBeenCalled();
  expect(pin.pinMonitorKey).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
});
