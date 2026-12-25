import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { expect, test, vi } from "vitest";
import { OrgSseHub } from "../../src/org/orgSse.js";

function connection() {
  const response = new ServerResponse(new IncomingMessage(new Socket()));
  const write = vi.spyOn(response, "write");
  return { response, write };
}

test("a revoked or unreadable session ends before the next organisation event", () => {
  const hub = new OrgSseHub();
  const revoked = connection(), broken = connection(), member = connection();
  hub.addClient(revoked.response, () => false);
  hub.addClient(broken.response, () => { throw new Error("session unavailable"); });
  hub.addClient(member.response, () => true);
  const payload = hub.emit({ type: "USERS_CHANGED", nodeIds: ["team"], ts: 10, version: 1 });
  for (const client of [revoked, broken]) {
    expect(client.response.writableEnded).toBe(true);
    expect(client.write.mock.calls.map(([line]) => line)).toEqual(["retry: 15000\n", ": connected\n\n"]);
  }
  expect(member.write.mock.calls.slice(-3).map(([line]) => line)).toEqual([
    "id: " + payload.summaryHash + "\n", "event: USERS_CHANGED\n", "data: " + JSON.stringify(payload) + "\n\n",
  ]);
  expect(hub.size()).toBe(1);
  member.response.emit("close");
  expect(hub.size()).toBe(0);
});

test("a broken stream cannot interrupt delivery or shutdown for other clients", () => {
  const hub = new OrgSseHub();
  const broken = connection(), healthy = connection();
  hub.addClient(broken.response);
  hub.addClient(healthy.response);
  broken.write.mockImplementationOnce(() => { throw new Error("socket closed"); });
  hub.emit({ type: "ORG_RUN_CREATED", nodeIds: [], ts: 11, version: 1 });
  expect(healthy.write).toHaveBeenCalledWith("event: ORG_RUN_CREATED\n");
  expect(hub.size()).toBe(1);
  hub.close();
  expect(healthy.response.writableEnded).toBe(true);
  expect(hub.size()).toBe(0);
});
