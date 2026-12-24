import { randomUUID } from "node:crypto";
import { Socket as Datagram } from "node:dgram";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import type { ClinicCommand, ClinicResult } from "../../src/studio/exampleRuns.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";

const LOADED_MS = 120_000;

test("the clinic writes only the reviewed letter and seals its example after approval", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "clinic-example-")));
  const workspace = join(root, "clinic"), file = join(workspace, "letter.txt");
  const original = process.cwd(), send = process.send;
  const tcp = Socket.prototype.connect, udp = Datagram.prototype.connect, transmit = Datagram.prototype.send;
  const messages = process.listeners("message"), disconnects = process.listeners("disconnect");
  clearAgentMarkersForTest();
  vi.stubEnv("HOME", root);
  vi.stubEnv("AMC_HOME", join(root, "amc"));
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(root, "credentials.yaml"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  vi.stubEnv("AMC_NO_SIGN", undefined);
  // Drive the worker's IPC entry directly. Leave the test runner's own messages alone.
  const replies: ClinicResult[] = [];
  process.send = (message, ...args: unknown[]) => {
    if (typeof message === "object" && message && "state" in message) {
      replies.push(message as ClinicResult);
      return true;
    }
    return send ? Reflect.apply(send, process, [message, ...args]) as boolean : false;
  };
  try {
    process.chdir(root);
    await import("../../src/studio/clinicWorker.js");
    const receive = process.listeners("message").find(fn => !messages.includes(fn)) as
      ((command: ClinicCommand) => Promise<void>) | undefined;
    if (!receive) throw new Error("No clinic worker registered");
    // Vitest also uses this IPC channel. Only explicit commands belong to the clinic.
    process.off("message", receive as NodeJS.MessageListener);
    async function ask(command: ClinicCommand) {
      await receive!(command);
      expect(replies).toHaveLength(1);
      return replies.shift()!;
    }
    const reason = "The appointment time was checked.";
    expect(await ask({ action: "continue", reason })).toEqual({ state: "failed" });
    const stopped = await ask({ action: "start", id: randomUUID(), actor: { id: randomUUID(), name: "clinic-owner" } });
    expect(stopped).toMatchObject({ state: "stopped", incidentId: expect.any(String), killId: expect.any(String) });
    expect(existsSync(file)).toBe(false);
    const waiting = await ask({ action: "continue", reason });
    expect(waiting).toMatchObject({ state: "waiting", incidentId: stopped.incidentId, killId: stopped.killId,
      view: { path: "letter.txt", before: null, after: expect.stringContaining("Tuesday at 10 am") } });
    expect(waiting.taskId).not.toBe(stopped.taskId);
    const vote = { action: "decide", decision: "APPROVE_EXECUTE", reason } as const;
    expect(await ask({ ...vote, expectedRequestDigestSha256: "0".repeat(64) })).toEqual({ state: "failed" });
    expect(existsSync(file)).toBe(false);
    const sealed = await ask({ ...vote, expectedRequestDigestSha256: waiting.view!.requestDigestSha256 });
    expect(sealed).toMatchObject({ state: "sealed", approvalRequestId: waiting.approvalRequestId, checkCode: expect.any(String) });
    expect(readFileSync(file, "utf8")).toBe(waiting.view!.after);
    expect(sha256Hex(readFileSync(join(root, sealed.download!)))).toBe(sealed.sha256);
  } finally {
    Socket.prototype.connect = tcp;
    Datagram.prototype.connect = udp;
    Datagram.prototype.send = transmit;
    for (const fn of process.listeners("message")) if (!messages.includes(fn)) process.off("message", fn);
    for (const fn of process.listeners("disconnect")) if (!disconnects.includes(fn)) process.off("disconnect", fn);
    if (send) process.send = send;
    else delete process.send;
    process.chdir(original);
    lockVault(workspace);
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}, LOADED_MS);
