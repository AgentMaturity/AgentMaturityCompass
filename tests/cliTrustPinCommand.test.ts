import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `amc trust pin-monitor` and the pin offered at the end of `amc init`: what the operator is told, what is passed to the
 * pin, and that a failed pin is reported and sets a failing exit code (the pin itself is tested in its own module).
 */
const pin = vi.hoisted(() => ({
  status: vi.fn(() => ({ fingerprint: "ab".repeat(32), source: ".amc/keys/monitor.pub", how: "not pinned", pinned: false })),
  pinMonitorKey: vi.fn(),
  prompt: vi.fn()
}));

vi.mock("../src/trust/monitorPin.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/trust/monitorPin.js")>()),
  monitorPinStatus: pin.status,
  pinMonitorKey: pin.pinMonitorKey
}));
vi.mock("inquirer", () => ({ default: { prompt: pin.prompt } }));

const { offerMonitorPin, registerTrustPinCommand } = await import("../src/cli-trust-pin-command.js");
const { PIN_MONITOR_VOUCHING } = await import("../src/trust/monitorPin.js");
const { promptPassphrase } = await import("../src/vault/vaultCli.js");

const pinned = { fingerprint: "cd".repeat(32), listPath: "/home/trust/list.json", listId: "list-1", sequence: 3, alreadyPinned: false, createdRootKey: null };
let out: string[];
let err: string[];

beforeEach(() => {
  out = []; err = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { out.push(args.join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { err.push(args.join(" ")); });
  pin.pinMonitorKey.mockReset();
  pin.prompt.mockReset();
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
    expect(out).toEqual([`Monitor key fingerprint: ${"ab".repeat(32)}`, "Read from: .amc/keys/monitor.pub", "Status: not pinned"]);
    expect(pin.status).toHaveBeenCalledWith(process.cwd());
    expect(pin.pinMonitorKey).not.toHaveBeenCalled();
  });

  it("states what pinning vouches for, pins with the typed passphrase, and says where and when to renew", async () => {
    pin.pinMonitorKey.mockResolvedValue(pinned);
    await run();
    expect(pin.pinMonitorKey).toHaveBeenCalledWith(process.cwd(), { io: { ask: promptPassphrase } });
    expect(out).toContain(PIN_MONITOR_VOUCHING);
    expect(out).toContain(`Pinned ${"cd".repeat(32)} for ledger-row in /home/trust/list.json (list list-1, sequence 3).`);
    expect(out.at(-1)).toBe("Rerun this command before the list expires (one year); every session start on this machine stops while it is expired.");
    expect(process.exitCode).toBeUndefined();
  });

  it("passes a named root key and an owner sign-in, and reports a re-sign and a newly created root key", async () => {
    pin.pinMonitorKey.mockResolvedValue({ ...pinned, alreadyPinned: true, sequence: 4, createdRootKey: "/home/trust/root.key" });
    await run("--root-key", "/keys/root.key", "--session-token-file", "/tmp/session.token");
    expect(pin.pinMonitorKey).toHaveBeenCalledWith(process.cwd(), { rootKeyPath: "/keys/root.key", io: { ask: promptPassphrase, sessionTokenFile: "/tmp/session.token" } });
    expect(out).toContain("Already pinned; the AMC home trust list was re-signed (sequence 4), renewing its expiry.");
    expect(out.some((line) => line.startsWith("Created a trust-list root key at /home/trust/root.key and pinned it in trust-roots.json."))).toBe(true);
  });

  it("reports a refused pin and sets a failing exit code", async () => {
    pin.pinMonitorKey.mockRejectedValue(new Error("the vault passphrase was not accepted"));
    await run();
    expect(err).toEqual(["the vault passphrase was not accepted"]);
    expect(process.exitCode).toBe(1);
    pin.pinMonitorKey.mockRejectedValue("plain refusal");
    await run();
    expect(err.at(-1)).toBe("plain refusal");
  });
});

describe("offerMonitorPin at the end of amc init", () => {
  const line = "Verified artefacts (audit packets, binders, proofs, bundles, certificates) need this workspace's monitor key pinned once: run amc trust pin-monitor at a terminal.";

  it("prints the one command to run when nobody can answer a prompt", async () => {
    await offerMonitorPin("/ws", false);
    expect(out).toEqual([line]);
    expect(pin.prompt).not.toHaveBeenCalled();
  });

  it("prints the command when the operator declines", async () => {
    pin.prompt.mockResolvedValue({ pin: false });
    await offerMonitorPin("/ws", true);
    expect(pin.prompt.mock.calls[0]![0][0].message).toContain(`(${"ab".repeat(8)}…)`);
    expect(out).toEqual([line]);
    expect(pin.pinMonitorKey).not.toHaveBeenCalled();
  });

  it("pins with a passphrase typed at its own prompt, never the one init exported", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "exported-by-init");
    pin.prompt.mockResolvedValue({ pin: true });
    pin.pinMonitorKey.mockImplementation(async () => {
      expect(process.env.AMC_VAULT_PASSPHRASE).toBeUndefined();
      return { ...pinned, createdRootKey: "/home/trust/root.key" };
    });
    try {
      await offerMonitorPin("/ws", true);
    } finally { vi.unstubAllEnvs(); }
    expect(pin.pinMonitorKey).toHaveBeenCalledWith("/ws", { io: { ask: promptPassphrase } });
    expect(out).toEqual([PIN_MONITOR_VOUCHING, `Pinned ${"cd".repeat(32)} for ledger-row in /home/trust/list.json.`,
      "Created a trust-list root key at /home/trust/root.key; keep a copy offline."]);
  });

  it("says nothing about a root key when the pin used an existing one", async () => {
    pin.prompt.mockResolvedValue({ pin: true });
    pin.pinMonitorKey.mockResolvedValue(pinned);
    await offerMonitorPin("/ws", true);
    expect(out).toEqual([PIN_MONITOR_VOUCHING, `Pinned ${"cd".repeat(32)} for ledger-row in /home/trust/list.json.`]);
  });

  it("says the pin was not made and still prints the command when the pin fails", async () => {
    pin.prompt.mockResolvedValue({ pin: true });
    pin.pinMonitorKey.mockRejectedValueOnce(new Error("no terminal")).mockRejectedValueOnce("refused");
    await offerMonitorPin("/ws", true);
    await offerMonitorPin("/ws", true);
    expect(err).toEqual(["Not pinned: no terminal", "Not pinned: refused"]);
    expect(out.filter((entry) => entry === line)).toHaveLength(2);
  });
});
