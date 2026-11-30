import { describe, expect, it } from "vitest";
import { createAcpConnection } from "../src/acp/acpConnection.js";

/**
 * ACP connection refusals: an unreadable frame makes the stream unusable and rejects what was waiting, a request on an
 * unusable or cancelled stream is refused before anything is written, and a failing unusable callback is only logged.
 */
function connection(over: { write?: (frame: Buffer) => void; onUnusable?: (reason: string) => void } = {}) {
  const written: string[] = [], logged: string[] = [];
  const acp = createAcpConnection({ write: over.write ?? ((frame) => { written.push(frame.toString("utf8")); }), handlers: {} as never,
    log: (message) => { logged.push(message); }, ...(over.onUnusable ? { onUnusable: over.onUnusable } : {}) });
  return { acp, written, logged };
}

describe("ACP connection refusals", () => {
  it("rejects an outstanding request when an unreadable frame arrives, then refuses new ones without writing", async () => {
    const reasons: string[] = [];
    const { acp, written } = connection({ onUnusable: (reason) => { reasons.push(reason); } });
    const pending = acp.request("session/request_permission", {});
    expect(written).toHaveLength(1);
    acp.ingest(Buffer.from("{not json\n"));
    await expect(pending).rejects.toThrow("the ACP connection became unusable");
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(/^unreadable message: /);
    await expect(acp.request("session/request_permission", {})).rejects.toThrow("the ACP connection is unusable");
    expect(written).toHaveLength(1);
    expect(() => acp.notify("session/update", {})).toThrow("ACP connection is unusable; no output was delivered.");
  });

  it("refuses a request whose signal is already aborted, without writing it", async () => {
    const { acp, written } = connection();
    const controller = new AbortController();
    controller.abort();
    await expect(acp.request("session/request_permission", {}, controller.signal)).rejects.toThrow("the request was cancelled");
    expect(written).toEqual([]);
  });

  it("rejects a request whose write fails, and latches the stream unusable", async () => {
    const { acp, logged } = connection({ write: () => { throw new Error("EPIPE"); } });
    await expect(acp.request("session/request_permission", {})).rejects.toThrow("the ACP connection became unusable");
    expect(logged).toContain("ACP output transport failed; no further messages will be accepted");
  });

  it("logs, and survives, an unusable callback that throws", () => {
    const { acp, logged } = connection({ onUnusable: () => { throw new Error("callback broke"); } });
    acp.ingest(Buffer.from("{not json\n"));
    expect(logged.at(-1)).toBe("ACP unusable callback failed");
  });
});
