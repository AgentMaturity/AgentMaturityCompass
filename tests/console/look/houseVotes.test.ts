import { afterEach, expect, test, vi } from "vitest";
import { apiGet, apiNativeRequest } from "../../../src/console/assets/api.js";
import { start } from "../../../src/console/assets/look/frame.js";
import "../../../src/console/assets/houseRules.js";

vi.mock("../../../src/console/assets/look/frame.js", async original => ({ ...await original<object>(), start: vi.fn() }));
vi.mock("../../../src/console/assets/api.js", async original => ({ ...await original<object>(), apiGet: vi.fn(), apiNativeRequest: vi.fn() }));
const load = vi.hoisted(() => vi.fn());
vi.mock("../../../src/console/assets/houseRules/acts.js", async original => ({ ...await original<object>(), load }));

const me = { userId: "owner", roles: ["OWNER"], issuedTs: 1 };
const list = (status: string, yes = 0) => ({ waiting: { approvalRequestId: "request", status, yes, needed: 2 } });
const tick = (ms = 30_000) => vi.advanceTimersByTimeAsync(ms);

function page(status = "PENDING") {
  vi.useFakeTimers();
  const doc = Object.assign(new EventTarget(), { hidden: false, querySelector: vi.fn().mockReturnValue(null) });
  const main = { querySelectorAll: vi.fn().mockReturnValue([]) };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", new EventTarget());
  const account = vi.mocked(apiGet).mockResolvedValue(me), read = vi.mocked(apiNativeRequest);
  const { mount } = vi.mocked(start).mock.calls[0]![0] as { mount: (main: object, api: object) => (() => void) | undefined };
  const state = { allowedAis: status ? list(status) : null, busy: false, signedOut: false };
  let leave: (() => void) | undefined;
  const api = { me, state, toast: vi.fn(), draw: vi.fn((patch: object) => {
    leave?.();
    Object.assign(state, patch);
    leave = mount(main, api);
  }) };
  leave = mount(main, api);
  const visible = (hidden: boolean) => {
    doc.hidden = hidden;
    doc.dispatchEvent(new Event("visibilitychange"));
  };
  return { ...api, read, account, doc, main, visible, close: () => leave?.() };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.mocked(apiGet).mockReset(); vi.mocked(apiNativeRequest).mockReset(); load.mockReset(); });

test("House rules reads pending votes every 30 seconds and on return, then stops at the required number", async () => {
  const p = page();
  p.read.mockResolvedValueOnce(list("PENDING", 1)).mockResolvedValueOnce(list("QUORUM_MET", 2));
  await tick(29_999);
  expect(p.account).not.toHaveBeenCalled();
  await tick(1);
  expect(p.read).toHaveBeenCalledExactlyOnceWith("/api/v1/policy/allowed-ais");
  expect(p.draw).toHaveBeenCalledExactlyOnceWith({ allowedAis: list("PENDING", 1) });
  p.visible(true);
  await tick();
  expect(p.account).toHaveBeenCalledTimes(1);
  p.visible(false);
  await tick(0);
  expect(p.state.allowedAis).toEqual(list("QUORUM_MET", 2));
  await tick(60_000);
  expect(p.account).toHaveBeenCalledTimes(2);
  expect(p.read).toHaveBeenCalledTimes(2);
  p.close();
});

test.each(["", "DENIED", "EXPIRED", "QUORUM_MET"])("no vote checks without an open request (%s)", async status => {
  const p = page(status);
  p.visible(true);
  await tick();
  p.visible(false);
  await tick(60_000);
  expect(p.account).not.toHaveBeenCalled();
  expect(p.read).not.toHaveBeenCalled();
  p.close();
});

test("after five minutes away the whole page refreshes and a matching limit still offers undo", async () => {
  const p = page();
  const undo = { key: "asks", value: 500 };
  Object.assign(p.state, { digest: "same", undo, message: "Saved." });
  let reply!: (value: object) => void;
  load.mockReturnValueOnce(new Promise(resolve => { reply = resolve; }));
  p.visible(true);
  await tick(300_000);
  expect(p.account).not.toHaveBeenCalled();
  p.visible(false);
  await tick();
  expect(load).toHaveBeenCalledExactlyOnceWith({ me });
  expect(p.account).toHaveBeenCalledOnce();
  reply({ house: {}, digest: "same", allowedAis: null });
  await tick(0);
  expect(p.draw).toHaveBeenCalledExactlyOnceWith({ house: {}, digest: "same", allowedAis: null, undo, message: "Saved." });
  expect(p.read).not.toHaveBeenCalled();
  p.close();
});

test("a form that opens while the votes arrive keeps its words, and a closed page stops checking", async () => {
  const p = page();
  p.state.busy = true;
  await tick();
  p.state.busy = false;
  p.doc.querySelector.mockReturnValue(true);
  await tick();
  expect(p.account).not.toHaveBeenCalled();
  p.doc.querySelector.mockReturnValue(null);
  p.read.mockImplementationOnce(async () => {
    p.doc.querySelector.mockReturnValue(true);
    return list("QUORUM_MET", 2);
  });
  await tick();
  expect(p.read).toHaveBeenCalledOnce();
  expect(p.draw).not.toHaveBeenCalled();
  p.doc.querySelector.mockReturnValue(null);
  p.close();
  p.visible(false);
  await tick();
  expect(p.account).toHaveBeenCalledOnce();
});

test("House rules tries again after a missed reply and checks the account before showing votes", async () => {
  const p = page();
  p.read.mockRejectedValueOnce(new Error("offline"));
  await tick();
  expect(p.draw).not.toHaveBeenCalled();
  p.account.mockResolvedValueOnce({ ...me, issuedTs: 2 });
  await tick();
  expect(p.draw).toHaveBeenCalledExactlyOnceWith({ signedOut: true });
  expect(p.read).toHaveBeenCalledOnce();
  p.close();
});

test("a missed account check delays the vote until AMC can check the owner again", async () => {
  const p = page();
  p.account.mockRejectedValueOnce(new Error("offline"));
  p.read.mockResolvedValueOnce(list("QUORUM_MET", 2));
  await tick();
  expect(p.draw).not.toHaveBeenCalled();
  expect(p.read).not.toHaveBeenCalled();
  await tick();
  expect(p.draw).toHaveBeenCalledExactlyOnceWith({ allowedAis: list("QUORUM_MET", 2) });
  p.close();
});

test("a new vote leaves an unsaved choice alone and an unchanged vote needs no redraw", async () => {
  const p = page();
  p.read.mockResolvedValueOnce(list("PENDING")).mockResolvedValueOnce(list("PENDING", 1));
  await tick();
  p.main.querySelectorAll.mockReturnValue([{ checked: true, defaultChecked: false }]);
  await tick();
  expect(p.read).toHaveBeenCalledTimes(2);
  expect(p.draw).not.toHaveBeenCalled();
  p.close();
});
