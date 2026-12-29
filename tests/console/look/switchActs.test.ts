import { afterEach, expect, test, vi } from "vitest";
import { changeList, startSwitch, switchActs } from "../../../src/console/assets/make/switchBox.js";

const { read, send, show, shut } = vi.hoisted(() => ({ read: vi.fn(), send: vi.fn(), show: vi.fn(), shut: vi.fn() }));
vi.mock("../../../src/console/assets/api.js", () => ({ apiNativeRequest: read }));
vi.mock("../../../src/console/assets/a4Send.js", () => ({ send, uuid: () => crypto.randomUUID(), guarded: (f: () => unknown) => f() }));
vi.mock("../../../src/console/assets/look/boxes.js", () => ({ show, shut, bookmark: () => undefined }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

/** A tab of a browser with an open box. It keeps the answers until the tab closes. */
function tab() {
  const session = new Map<string, string>(), reload = vi.fn();
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => session.get(key) ?? null, setItem: (key: string, data: string) => session.set(key, data),
    removeItem: (key: string) => session.delete(key) });
  const panel: { isConnected: boolean; parentElement: object; querySelectorAll: () => []; oninput?: (event: object) => void } =
    { isConnected: true, parentElement: {}, querySelectorAll: () => [] };
  vi.stubGlobal("document", { querySelector: (key: string) => key.startsWith("#pop") ? panel : { click: reload } });
  return { session, reload, panel };
}

test("one confirmation compares the paper, signs the matching settings and pins the new head and list", async () => {
  const { session, reload } = tab();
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

test("answers about an AI come back while it stands at the address they were given for, and not after a move", () => {
  const { panel } = tab(), ai = { provider: "openai", name: "OpenAI", onThisComputer: false };
  const opened = (address?: string) => {
    const moved = address !== undefined, addressBefore = "api.openai.com";
    changeList({ state: { me: { userId: "alice" }, allowedAis: { canChange: true, place: "US", registrySha256: "a".repeat(64),
      ais: [{ ...ai, place: "US", basisKind: null, ...(moved && { addressChange: "OpenAI has a different address." }) }],
      choices: [{ ...ai, ...(moved && { address, addressBefore }) }] } } }, vi.fn());
    return String(show.mock.calls.at(-1)![0]);
  };
  const answer = (reference: string) => {
    switchActs["switch-pick"]("openai:where:another", undefined);
    panel.oninput!({ target: { dataset: { switchField: "openai:reference" }, value: reference } });
  };
  opened();
  answer("Contract A");
  expect(opened()).toContain('value="Contract A"');
  expect(opened("one.example.org")).not.toContain("Contract A");
  answer("Contract B");
  expect(opened("one.example.org")).toContain('value="Contract B"');
  const next = opened("two.example.org/bonn");
  expect(next).toContain("OpenAI at two.example.org/bonn instead of api.openai.com");
  expect(next).not.toContain("Contract");
});

test("a save names the addresses on the paper, and after a refusal the box opens with the list as it stands now", async () => {
  const { panel } = tab(), openai = { provider: "openai", name: "OpenAI", onThisComputer: false }, saved = vi.fn();
  const list = (address: string) => ({ canChange: true, place: "US", registrySha256: "a".repeat(64), practice: false,
    ais: [{ ...openai, place: "US", basisKind: null, address }], choices: [{ ...openai, address }, { provider: "ollama", name: "Ollama", onThisComputer: true }] });
  const api = { state: { me: { userId: "alice", nativeCsrfToken: "proof" }, allowedAis: list("ai.example.org/bonn") }, draw: (patch: object) => { api.state = { ...api.state, ...patch }; } };
  const shown = () => String(show.mock.calls.at(-1)![0]);
  const save = async () => { await switchActs["switch-next"](); await switchActs["switch-next"](); };
  read.mockRejectedValueOnce(Object.assign(new Error("It changed while you were reading. Open it again."), { code: "AI_LIST_CHANGED" }))
    .mockResolvedValueOnce(list("ai.example.org/halle")).mockResolvedValueOnce({ registrySha256: "b".repeat(64) });
  changeList(api, saved);
  (panel as { onchange?: (event: object) => void }).onchange!({ target: { dataset: { switchCheck: "ollama" }, checked: true } });
  await save();
  const ais = [{ provider: "openai", jurisdiction: "US" }, { provider: "ollama", jurisdiction: "US" }];
  expect(read.mock.calls[0]).toEqual(["/api/v1/policy/allowed-ais", { method: "POST", nativeCsrfToken: "proof", body: {
    expectedRegistrySha256: "a".repeat(64), ais, addresses: { openai: "ai.example.org/bonn" }, clientRequestId: expect.any(String) } }]);
  expect(shown()).toContain("It changed while you were reading. Open it again.");
  expect(saved).not.toHaveBeenCalled();
  changeList(api, saved);
  expect(shown()).toContain("OpenAI at ai.example.org/halle");
  await save();
  expect(read.mock.calls.at(-1)![1].body).toMatchObject({ addresses: { openai: "ai.example.org/halle" } });
  expect(saved).toHaveBeenCalledOnce();
  // Also when the list cannot be read a second time, the owner reads why nothing was saved.
  read.mockRejectedValueOnce(Object.assign(new Error("It changed while you were reading. Open it again."), { code: "AI_LIST_CHANGED" }))
    .mockRejectedValueOnce(new Error("AMC does not answer."));
  changeList(api, saved);
  await save();
  expect(shown()).toContain("It changed while you were reading. Open it again.");
  expect(shown()).not.toContain("AMC does not answer.");
  expect(saved).toHaveBeenCalledOnce();
});
