import { beforeEach, expect, test, vi } from "vitest";
import { handleAddonsRoute } from "../../src/api/pluginAddons.js";
import { handleSkillsCarry } from "../../src/api/skillsCarry.js";
import type { NativeTaskApiContext } from "../../src/api/nativeTasksRouter.js";
import { callRoute } from "../helpers/routeCall.js";

const io = vi.hoisted(() => {
  const run = vi.fn(), row = { auditType: "REVIEWED", payload: { decision: "save" } };
  const plan = () => ({ row, run });
  const taking = () => ({ taken: [{ name: "notes", digest: "hash", notes: [], step: plan() }], left: [] });
  return { run, row, plan, taking, confirm: vi.fn(), audit: vi.fn(), folder: vi.fn(taking), select: vi.fn(), fetch: vi.fn(), current: vi.fn() };
});
vi.mock("../../src/plugins/nativeAddons.js", () => ({ readNativeAddons: () => [] }));
vi.mock("../../src/plugins/nativeSwitch.js", () => ({ planNativeSwitch: io.plan }));
vi.mock("../../src/skills/gitAddress.js", () => ({ readAddress: (address: string) => ({ address, folder: "default" }), fetchFrom: io.fetch }));
vi.mock("../../src/skills/pluginDesk.js", () => ({
  NOTHING: "No change", fetchRow: () => ({ auditType: "FETCH", payload: {} }), readPlugins: () => ["notes"], planPluginKeeping: io.plan,
  planPluginRemoval: io.plan, planPluginSwitch: io.plan, whatIsIn: () => ({ name: "notes" }), refuseAddonDecisions: vi.fn()
}));
vi.mock("../../src/skills/skillFetch.js", () => ({ lookAtSkills: () => ["notes"], planFolder: io.folder, planTaking: io.taking,
  refuseTaking: vi.fn(), skillCards: io.select, skillFolders: io.select }));
vi.mock("../../src/skills/skillGive.js", () => ({ packSkill: () => ({ file: "notes.zip", bytes: Buffer.from("abc"), warnings: ["Read first"], row: io.row }) }));
vi.mock("../../src/skills/skillSteps.js", () => ({ refuseBeforeDeciding: vi.fn() }));
vi.mock("../../src/studio/studioAudit.js", () => ({ writeStudioAuditEventAsync: io.audit }));

const nativeTasks = { owner: { userId: "person", username: "Ana", confirm: io.confirm }, executionAllowed: () => true } as unknown as NativeTaskApiContext;
const send = (path: string, body?: object) => callRoute((p, m, req, res, workspace) => {
  const context = { workspace, nativeTasks, revalidateAuthority: io.current };
  return path.startsWith("skills/") ? handleSkillsCarry(p, req, res, context) : handleAddonsRoute(p, m, req, res, context);
}, "workspace", body ? "POST" : "GET", "/api/v1/" + path, body);
const from = { address: "https://example.org/project", version: "v1", password: "typed" }, mark = "1".repeat(64);
const recorded = () => io.audit.mock.calls.map(([entry]) => entry.auditType);
beforeEach(() => {
  vi.clearAllMocks();
  io.current.mockReturnValue(true);
  io.fetch.mockImplementation(async (_source, _workspace, read) => read({}));
});

test("add-on decisions require confirmation and record each step before it runs", async () => {
  expect((await send("addons")).json?.data.plugins).toEqual(["notes"]);
  expect((await send("addons/look", from)).json?.data.name).toBe("notes");
  expect((await send("addons/add", { ...from, mark })).status).toBe(200);
  expect(io.confirm.mock.invocationCallOrder[0]).toBeLessThan(io.fetch.mock.invocationCallOrder[0]!);
  expect(io.audit.mock.invocationCallOrder[2]).toBeLessThan(io.run.mock.invocationCallOrder[0]!);
  expect((await send("addons/decision", { decision: "off", name: "notes", mark, password: "typed" })).status).toBe(200);
  expect((await send("addons/native/switch", { decision: "on", id: "notes", version: "v1", password: "typed" })).status).toBe(200);
  expect(recorded()).toEqual(["FETCH", "FETCH", "REVIEWED", "REVIEWED", "REVIEWED"]);
  expect(JSON.stringify(io.audit.mock.calls)).not.toContain("typed");
});

test("a failed installation inside a fetch records one failure and hides private text", async () => {
  io.run.mockImplementationOnce(() => { throw new Error("private"); });
  const failed = await send("addons/add", { ...from, mark });
  expect(failed.json).toMatchObject({ code: "ADDON_NOT_SAVED" });
  expect(failed.body).not.toContain("private");
  expect(recorded()).toEqual(["FETCH", "REVIEWED", "ADDON_DECISION_FAILED"]);
  io.current.mockReturnValue(false);
  await send("addons/decision", { decision: "remove", name: "notes", mark, password: "typed" });
  expect(io.run).toHaveBeenCalledOnce();
});

test("the typed skill folder takes priority and a failed copy is reported separately", async () => {
  expect((await send("skills/look", { ...from, folder: "docs" })).json?.data).toEqual(["notes"]);
  expect(io.select).toHaveBeenCalledWith(expect.objectContaining({ folder: "docs" }));
  expect((await send("skills/take", { ...from, folder: "", chosen: ["notes"] })).json?.data.taken).toMatchObject([{ name: "notes" }]);
  io.run.mockImplementationOnce(() => { throw new Error("disk"); });
  const answer = await send("skills/folder", { folder: "notes", files: [{ path: "SKILL.md", content: "YWJj" }], password: "typed" });
  expect(io.folder.mock.calls[0]).toContainEqual([{ path: "SKILL.md", bytes: Buffer.from("abc") }]);
  expect(answer.json?.data).toMatchObject({ taken: [], left: [{ name: "notes" }] });
});

test("a warning keeps skill bytes private until confirmed", async () => {
  const give = (sure: boolean) => send("skills/notes/file", { digest: mark, sure });
  expect((await give(false)).json?.data.content).toBeNull();
  expect(recorded()).toEqual([]);
  expect((await give(true)).json?.data.content).toBe("YWJj");
  expect(recorded()).toEqual(["REVIEWED"]);
});
