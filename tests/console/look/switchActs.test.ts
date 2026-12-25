import { afterEach, expect, test, vi } from "vitest";
import { startSwitch, switchActs } from "../../../src/console/assets/make/switchBox.js";

const { read, send, show, shut } = vi.hoisted(() => ({ read: vi.fn(), send: vi.fn(), show: vi.fn(), shut: vi.fn() }));
vi.mock("../../../src/console/assets/api.js", () => ({ apiNativeRequest: read }));
vi.mock("../../../src/console/assets/a4Send.js", () => ({ send, uuid: () => crypto.randomUUID(), guarded: (f: () => unknown) => f() }));
vi.mock("../../../src/console/assets/look/boxes.js", () => ({ show, shut, bookmark: () => undefined }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

test("one confirmation compares the paper, signs the matching settings and pins the new head and list", async () => {
  const session = new Map<string, string>(), reload = vi.fn();
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => session.get(key), setItem: (key: string, data: string) => session.set(key, data),
    removeItem: (key: string) => session.delete(key) });
  const panel = { isConnected: true, parentElement: {}, querySelectorAll: () => [] };
  vi.stubGlobal("document", { querySelector: (key: string) => key.startsWith("#pop") ? panel : { click: reload } });
  const gates = { completion: { gateId: "gate" } }, project = { projectId: "agent", revisionNo: 3, headSeq: 9, destinationRegistry: "missing" };
  const ctx = { me: { userId: "alice" }, project, readiness: { gates }, stageRevision: { spec: { profile: { jurisdictions: { value: ["US"] } } } } };
  const registrySha256 = "a".repeat(64), reviewDigest = "b".repeat(64);
  const first = { state: "none", choices: [{ provider: "ollama", name: "Ollama", onThisComputer: true, project: true }] };
  read.mockResolvedValueOnce(first).mockResolvedValueOnce(first).mockResolvedValueOnce({ ...project, headSeq: 10, gates, planStorage: { registrySha256 } });
  const review = { action: "prepare", jurisdiction: "US", allowOfflineProbe: true, allowDeviceExample: false, reviewDigest };
  send.mockResolvedValueOnce({ ...review, ais: [] }).mockResolvedValueOnce({ ...review,
    ais: [{ provider: "ollama", jurisdiction: "US", basisKind: null }] }).mockResolvedValueOnce({ registrySha256, headSeq: 10 });
  await startSwitch(ctx, true, () => true);
  expect(read).toHaveBeenCalledWith("/api/v1/policy/allowed-ais?project=agent");
  await switchActs["switch-next"]();
  switchActs["switch-pick"]("place:US", undefined);
  await switchActs["switch-next"]();
  await startSwitch(ctx, true, () => true);
  expect(String(show.mock.calls.at(-1)![0])).toContain("Which AIs may agents ask here?");
  await switchActs["switch-next"]();
  await switchActs["switch-next"]();
  expect(send).toHaveBeenCalledTimes(1);
  expect(String(show.mock.calls.at(-1)![0])).toContain("It changed while you were reading");
  expect(shut).not.toHaveBeenCalled();
  await switchActs["switch-next"]();
  expect(send.mock.calls.slice(1).map(([post]) => post.body)).toMatchObject([
    { action: "inspect", expectedHeadSeq: 9, ais: [{ provider: "ollama", jurisdiction: "US" }] },
    { action: "prepare", confirmLocalStorage: true, reviewDigest, expectedHeadSeq: 9 },
    { gateId: "gate", expectedRegistrySha256: registrySha256, expectedHeadSeq: 10 }
  ]);
  expect(new Set(send.mock.calls.map(([post]) => post.body.clientRequestId)).size).toBe(4);
  expect(shut).toHaveBeenCalledOnce();
  expect(reload).toHaveBeenCalledOnce();
  expect(session.size).toBe(0);
});
