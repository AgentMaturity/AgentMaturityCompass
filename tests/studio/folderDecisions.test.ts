import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import * as switches from "../../src/prompt/context/instructionSwitches.js";
import { handleFoldersRoute } from "../../src/api/foldersRouter.js";
import { handleInstructionsRoute } from "../../src/api/instructionsRouter.js";
import type { NativeTaskApiContext } from "../../src/api/nativeTasksRouter.js";
import { addChecks, folderChecks, runCheck } from "../../src/studio/folderChecks.js";
import { saveInstruction, saveSwitch } from "../../src/studio/instructionSave.js";
import type { NativeTaskDescriptor } from "../../src/studio/nativeTaskDescriptors.js";
import { callRoute } from "../helpers/routeCall.js";
import { at, ownHome, PERSON } from "../settings/home.js";

const mock = vi.hoisted(() => ({ audit: vi.fn(), direct: vi.fn(), pin: vi.fn(), status: vi.fn(), confirm: vi.fn(), journal: vi.fn(),
  suggest: vi.fn(), write: vi.fn(), run: vi.fn(), working: vi.fn(), trust: vi.fn(), end: vi.fn(), start: vi.fn() }));
vi.mock("../../src/studio/studioAudit.js", () => ({ writeStudioAuditEventAsync: mock.audit }));
vi.mock("../../src/studio/chatDraft.js", () => ({ directChatPerson: mock.direct }));
vi.mock("../../src/studio/folderTrust.js", () => ({ folderCard: () => ({ asks: false }), folderList: () => [], trustThisFolder: mock.trust, endFolderTrust: mock.end, NOTHING: "No change." }));
vi.mock("../../src/studio/folderStart.js", () => ({ startFolder: mock.start, NOT_STARTED: "No change." }));
vi.mock("../../src/trust/monitorPin.js", () => ({ pinMonitorKey: mock.pin, monitorPinStatus: mock.status }));
vi.mock("../../src/studio/chatChanges.js", () => ({ stillWorking: mock.working }));
vi.mock("../../src/studio/putFilesBack.js", () => ({ busy: new Set() }));
vi.mock("../../src/toolhub/personChecks.js", () => ({ personChecks: () => ({ checks: [], problem: null, rules: "signed" }), runPersonCheck: mock.run }));
vi.mock("../../src/toolhub/checkSuggestions.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/toolhub/checkSuggestions.js")>(), suggestChecks: mock.suggest, writeSuggestedChecks: mock.write }));
vi.mock("../../src/ops/audit.js", () => ({ appendOpsAuditEvent: mock.journal }));
vi.mock("../../src/session/sessionRewindApply.js", () => ({ rewindActor: () => ({ user: "Ana" }) }));

ownHome();
const owner = { userId: PERSON, username: "Ana", confirm: mock.confirm };
const fingerprint = "a".repeat(64), key = { fingerprint, password: "fixture" };
beforeEach(() => {
  vi.clearAllMocks();
  mock.direct.mockReturnValue(true);
  mock.status.mockReturnValue({ fingerprint, pinned: false, admission: "not-pinned" });
});
const send = (path: string, method = "GET", body?: object, current = true) => callRoute((p, m, req, res, workspace) =>
  (path.startsWith("folders") ? handleFoldersRoute : handleInstructionsRoute)(p, m, req, res,
    { workspace, nativeTasks: { owner, executionAllowed: () => true } as unknown as NativeTaskApiContext, revalidateAuthority: () => current }),
at.project, method, "/api/v1/" + path, body);

test("folder actions need a direct visit and clear submitted passwords", async () => {
  mock.direct.mockReturnValueOnce(false);
  expect((await send("folders/key")).status).toBe(403);
  expect((await send("folders/here")).json?.data).toEqual({ asks: false });
  expect((await send("folders")).json?.data).toEqual([]);
  for (const [path, action] of [["trust", mock.trust], ["end", mock.end], ["start", mock.start]] as const) {
    action.mockResolvedValueOnce({ saved: true });
    const input = path === "trust" ? { digest: fingerprint } : { id: "a".repeat(16) };
    expect((await send("folders/" + path, "POST", { ...input, password: "typed" })).status).toBe(200);
    expect(action.mock.calls[0]?.[1]).toMatchObject({ password: "" });
  }
});

test("confirmation checks the displayed key again after the password and reports failed writes", async () => {
  expect((await send("folders/key")).json?.data).toMatchObject({ state: "open", fingerprint });
  mock.status.mockReturnValueOnce({ fingerprint, admission: "not-pinned" }).mockReturnValueOnce({ fingerprint: "another", admission: "not-pinned" });
  expect((await send("folders/key", "POST", key)).json).toMatchObject({ code: "FOLDER_MOVED" });
  expect((await send("folders/key", "POST", key, false)).body).toBe("");
  expect(mock.pin).not.toHaveBeenCalled();
  mock.pin.mockRejectedValueOnce(new Error("disk"));
  expect((await send("folders/key", "POST", key)).json).toMatchObject({ code: "FOLDER_KEY_REFUSED" });
  expect(mock.audit.mock.calls.at(-1)?.[0]).toMatchObject({ auditType: "MONITOR_KEY_NOT_CONFIRMED" });
  mock.pin.mockImplementationOnce(() => {
    mock.status.mockReturnValue({ pinned: true, fingerprint });
    return { createdRootKey: null };
  });
  expect((await send("folders/key", "POST", key)).json?.data).toEqual({ state: "confirmed", fingerprint, words: null, renewWith: null });
  expect(JSON.stringify(mock.audit.mock.calls)).not.toContain("fixture");
});

test("instruction edits check the file the owner saw, record a switch and preserve local lines", async () => {
  const name = "AGENTS.md", path = "instructions/file";
  expect((await send("instructions")).json?.data.first).toContain(name);
  expect((await send(path)).status).toBe(400);
  expect((await send(path, "PUT", { name, text: "Run checks.", sha256: null })).status).toBe(200);
  expect((await send(path + "?name=" + name)).body).toContain("Run checks.");
  expect((await send(path, "PUT", { name, text: "Wait.", sha256: null })).status).toBe(409);
  expect(readFileSync(join(at.project, name), "utf8")).toContain("Run checks.");
  expect((await send("instructions/lines", "POST", { text: "Explain errors." })).body).toContain("Explain errors.");
  const publish = vi.spyOn(switches, "switchInstructionFile").mockImplementation(() => undefined);
  expect((await send("instructions/counts", "PUT", { name, counts: false })).status).toBe(200);
  expect(publish).toHaveBeenCalledWith(at.project, name, false);
  expect(mock.audit.mock.calls.at(-1)?.[0].auditType).toBe("INSTRUCTION_FILE_SWITCHED");
});

test("unchanged instructions are silent and failed writes leave a second audit entry", async () => {
  const run = vi.fn(), who = { by: "terminal" } as const;
  await saveInstruction(at.project, { name: "AGENTS.md", before: "same", after: "same", run }, who);
  expect(run).not.toHaveBeenCalled();
  run.mockImplementation(() => { throw new Error("moved"); });
  await expect(saveSwitch(at.project, { name: "parent", sha256: fingerprint, counts: true, changes: true, run }, who)).rejects.toThrow("moved");
  expect(mock.audit.mock.calls.map(([row]) => row.auditType)).toEqual(["INSTRUCTION_FILE_SWITCHED", "INSTRUCTION_FILE_NOT_SWITCHED"]);
});

test("only reviewed checks with a successful preflight are saved for a quiet chat", async () => {
  const chat = () => ({ sessionId: "chat" }) as NativeTaskDescriptor;
  const testCheck = { id: "test", command: "npm test", shownScript: "vitest", shownPre: "prepare", source: "package", preflight: { ok: true } };
  mock.suggest.mockReturnValue({ suggestions: [testCheck, { id: "build" }] });
  const shown = folderChecks(at.project), choice = { mark: shown.mark, ids: ["test"], password: "fixture" };
  expect(shown.found).toEqual([{ id: "test", command: "npm test", from: "package", script: "prepare && vitest" }]);
  const add = () => addChecks(at.project, chat, choice, owner, () => true);
  mock.working.mockReturnValueOnce(true);
  await expect(add()).rejects.toMatchObject({ code: "CHANGES_WORKING" });
  mock.suggest.mockReturnValueOnce({ suggestions: [] });
  await expect(add()).rejects.toMatchObject({ code: "CHANGES_MOVED" });
  expect(mock.write).not.toHaveBeenCalled();
  await add();
  expect(mock.write).toHaveBeenCalledWith(at.project, [testCheck]);
  expect(mock.journal.mock.calls[0]?.[0].payload.checks).toEqual(["test"]);
  mock.run.mockResolvedValueOnce({ status: "passed" });
  await expect(runCheck(at.project, chat(), { check: "test", rules: "signed" }, owner, new AbortController().signal)).resolves.toEqual({ status: "passed" });
  expect(mock.run.mock.calls[0]?.[1]).toEqual({ id: "test", rules: "signed" });
});
