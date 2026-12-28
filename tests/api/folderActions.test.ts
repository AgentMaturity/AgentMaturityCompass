import { EventEmitter } from "node:events";
import { expect, test, vi } from "vitest";
import { handleChangesRoute } from "../../src/api/changesRouter.js";
import type { NativeTaskApiContext } from "../../src/api/nativeTasksRouter.js";
import { callRoute } from "../helpers/routeCall.js";
import { at, ownHome } from "../settings/home.js";

const ops = vi.hoisted(() => ({ chat: vi.fn(), git: vi.fn(), working: vi.fn(), confirm: vi.fn(), commit: vi.fn(), check: vi.fn(), put: vi.fn(), list: vi.fn() }));
vi.mock("../../src/auth/authApi.js", async original => ({ ...await original<object>(), usersConfigPath: () => "no-accounts", listVerifiedUsers: () => ({ users: [] }) }));
vi.mock("../../src/auth/firstPerson.js", async original => ({ ...await original<object>(), firstPerson: () => null }));
vi.mock("../../src/leases/regulatedProfile.js", async original => ({ ...await original<object>(), regulatedLeaseProfile: () => ({ regulated: false }) }));
vi.mock("../../src/fleet/paths.js", async original => ({ ...await original<object>(), resolveAgentId: () => "default" }));
vi.mock("../../src/session/sessionRewind.js", async original => ({ ...await original<object>(), pathsDeniedByPolicy: () => (_name: string, file: string) => file.endsWith("private") }));
vi.mock("../../src/session/sessionRewindChanges.js", async original => ({ ...await original<object>(), ChangesRefused: class extends Error {} }));
vi.mock("../../src/settings/settingsStore.js", async original => ({ ...await original<object>(), settingsOf: () => ({ get: () => "zed" }) }));
vi.mock("../../src/studio/chatDraft.js", async original => ({ ...await original<object>(), directChatPerson: () => true, personalChat: ops.chat }));
vi.mock("../../src/studio/chatChanges.js", async original => ({ ...await original<object>(), chatChanges: () => ({ files: [] }), forPage: (files: unknown) => files, stillWorking: ops.working,
  filesToPutBack: () => ({ files: [{ path: "notes" }] }) }));
vi.mock("../../src/studio/folderFiles.js", async original => ({ ...await original<object>(), folderList: (_w: string, _path: string, hidden: boolean, changed: Set<string>) => ({ hidden, changed: [...changed] }),
  folderFile: () => ({ text: "Words" }), findFiles: () => ({ matches: ["notes"] }) }));
vi.mock("../../src/studio/folderChecks.js", async original => ({ ...await original<object>(), runCheck: ops.check, folderChecks: () => ["lint"],
  addChecks: (_w: string, chat: () => unknown, _input: unknown, _owner: unknown, valid: () => boolean) => ({ chat: chat(), valid: valid() }) }));
vi.mock("../../src/studio/putFilesBack.js", async original => ({ ...await original<object>(), busy: new Set(), putBackList: ops.list, putFilesBack: ops.put }));
vi.mock("../../src/toolhub/commitChange.js", async original => ({ ...await original<object>(), commitPlan: () => ({ files: ["notes"] }), commitChange: ops.commit }));
vi.mock("../../src/toolhub/fencedGit.js", async original => ({ ...await original<object>(), GitRefused: class extends Error {} }));
vi.mock("../../src/toolhub/gitChanges.js", async original => ({ ...await original<object>(), openGitChanges: ops.git }));
vi.mock("../../src/toolhub/personChecks.js", async original => ({ ...await original<object>(), CheckRefused: class extends Error {} }));
vi.mock("../../src/toolhub/openInEditor.js", async original => ({ ...await original<object>(), OpenRefused: class extends Error {}, openInEditor: vi.fn() }));
vi.mock("../../src/toolhub/personCommit.js", async original => ({ ...await original<object>(), LONGEST_MESSAGE: 100, NO_COMMIT: "Nothing committed." }));
vi.mock("../../src/toolhub/pullRequestDraft.js", async original => ({ ...await original<object>(), pullRequestDraft: () => ({ title: "Notes" }) }));
ownHome();
const chat = "a".repeat(64), found = { tools: "workspace", sessionId: "s" };
const send = (path: string, body?: object) => callRoute((p, m, req, res, workspace) => {
  const events = new EventEmitter();
  Object.assign(res, { once: events.once.bind(events), off: events.off.bind(events) });
  return handleChangesRoute(p, m, req, res, { workspace, revalidateAuthority: () => true, nativeTasks: {
    owner: { userId: "me", confirm: ops.confirm }, admissionActor: { thisComputer: true }, executionAllowed: () => true
  } as unknown as NativeTaskApiContext });
}, at.project, body ? "POST" : "GET", "/api/v1/changes" + path, body);
const read = (path: string) => send(path + "?chat=" + chat);
test("folder actions check chat ownership, hide closed files and mark changes in the file list", async () => {
  ops.chat.mockReturnValueOnce(null).mockReturnValueOnce({ tools: "none" }).mockReturnValue(found);
  expect((await read("")).status).toBe(404);
  expect((await read("/files")).status).toBe(409);
  expect((await send("?chat=" + chat + "&chat=" + chat)).status).toBe(400);
  expect((await read("")).json?.data.git).toBe(false);
  expect((await send("/files?chat=" + chat + "&hidden=1")).json?.data).toEqual({ changed: ["notes"], hidden: true, folderCopy: null });
  expect((await send("/files?chat=" + chat + "&find=n")).json?.data.matches).toEqual(["notes"]);
  expect((await send("/files/text?chat=" + chat + "&path=notes")).json?.data.text).toBe("Words");
  ops.git.mockImplementationOnce(async (_workspace, { closed }) => ({ files: ["notes", "private"].filter(name => !closed(name)) }));
  expect((await read("/git")).json?.data.files).toEqual(["notes"]);
  ops.git.mockRejectedValueOnce(new Error("private"));
  expect((await read("/git")).json).toMatchObject({ code: "CHANGES_NO_GIT" });
  expect((await read("/pull-request")).json?.data.title).toBe("Notes");
});

test("a commit checks again after confirmation and releases the folder even when work has started", async () => {
  ops.chat.mockReturnValue(found);
  expect((await read("/commit")).json?.data.files).toEqual(["notes"]);
  ops.commit.mockImplementation(async (_place, _input, _owner, ready) => ({ ready: await ready() }));
  const wish = { chat, password: "typed", files: [{ path: "notes", mark: "1".repeat(32) }], message: "Save" };
  ops.working.mockReturnValueOnce(false).mockReturnValueOnce(true);
  expect((await send("/commit", wish)).json).toMatchObject({ code: "CHANGES_WORKING" });
  expect(ops.confirm).toHaveBeenCalledOnce();
  expect((await send("/commit", wish)).json?.data.ready).toBe(true);
});

test("restore and check requests are bound to this chat and its reviewed files", async () => {
  ops.chat.mockReturnValue(found);
  const files = [{ path: "notes" }], stays = [{ path: "private" }];
  ops.list.mockReturnValue({ files, stays });
  ops.put.mockImplementation((_workspace, now, _input, _owner, valid) => ({ chat: now(), valid: valid(), files }));
  expect((await read("/put-back")).json?.data).toEqual({ files, stays });
  expect((await send("/put-back", { chat, password: "typed", files: ["notes"], head: chat })).json?.data).toEqual({ chat: found, valid: true, files });
  expect((await read("/checks")).json?.data).toEqual(["lint"]);
  expect((await send("/checks/add", { chat, password: "typed", ids: ["lint"], mark: chat })).json?.data.chat).toEqual(found);
  ops.check.mockResolvedValue({ passed: true });
  expect((await send("/checks", { chat, check: "lint", rules: chat })).json?.data.passed).toBe(true);
  expect(ops.check.mock.calls[0]?.[2]).toEqual({ chat, check: "lint", rules: chat });
});

test("Put back shows names from the copy and restores only the paths of that copy", async () => {
  const top = ".agents/copies/garden";
  ops.chat.mockReturnValue({ ...found, folderCopy: "garden" });
  ops.list.mockReturnValue({ files: [{ path: top + "/notes" }], stays: [{ path: top + "/locked" }] });
  ops.put.mockImplementation((_workspace, _now, input) => ({ files: input.files.map((path: string) => ({ path })) }));
  expect((await read("/put-back")).json?.data).toEqual({ files: [{ path: "notes" }], stays: [{ path: "locked" }] });
  const response = await send("/put-back", { chat, password: "typed", files: ["notes"], head: chat });
  expect(ops.put.mock.lastCall?.[2].files).toEqual([top + "/notes"]);
  expect(response.json?.data).toEqual({ files: [{ path: "notes" }] });
});

test("a copy leaves checks and pull requests in the folder", async () => {
  ops.chat.mockReturnValue({ ...found, folderCopy: "garden" });
  for (const path of ["/checks", "/pull-request"]) expect(await read(path)).toMatchObject({ status: 409, json: { code: "CHANGES_IN_COPY" } });
  expect(await send("/checks", { chat, check: "lint", rules: chat })).toMatchObject({ status: 409, json: { code: "CHANGES_IN_COPY" } });
  expect(await send("/checks/add", { chat, password: "typed", ids: ["lint"], mark: chat })).toMatchObject({ status: 409, json: { code: "CHANGES_IN_COPY" } });
});
