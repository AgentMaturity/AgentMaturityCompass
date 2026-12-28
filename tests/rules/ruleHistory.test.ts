import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { lastWeek, weekOf } from "../../src/rules/lastWeek.js";
import { listBytes, listRows, LIST_CHANGED, parseList } from "../../src/rules/listRows.js";
import type { ToolsConfig } from "../../src/toolhub/toolsSchema.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { at, ownHome } from "../settings/home.js";

const source = vi.hoisted(() => ({ calls: vi.fn(), rows: vi.fn(), close: vi.fn(), copy: vi.fn() }));
vi.mock("../../src/governor/newestSignedRow.js", () => ({ newestSignedRows: source.rows }));
vi.mock("../../src/governor/workingRules.js", () => ({ keptCopy: source.copy }));
vi.mock("../../src/toolhub/toolhubValidators.js", () => ({ toolsConfigPath: (workspace: string) => join(workspace, "tools.yaml") }));
vi.mock("../../src/session/eventPayload.js", () => ({ readEventPayload: (_workspace: string, row: unknown) => row }));
vi.mock("../../src/keys/operationalLedgerReader.js", () => ({ legacyLedgerRowKeys: vi.fn(), createOperationalEvidenceVerifier: () => () => [] }));
vi.mock("../../src/ledger/encryption/ledgerCipher.js", () => ({ evidenceWithOpenedMetadata: (_w: string, row: unknown) => row }));
vi.mock("../../src/ledger/ledger.js", () => ({ openLedger: () => ({ close: source.close, db: { prepare: () => ({ all: source.calls }) } }) }));
vi.mock("../../src/persistence/sessionStoreVerification.js", () => ({ verifyRowIntegrity: vi.fn() }));
vi.mock("../../src/trust/trustContext.js", () => ({ workspaceSelfTrust: vi.fn() }));
vi.mock("../../src/session/chatRows.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/session/chatRows.js")>(), seesTerminalChats: () => true }));
vi.mock("../../src/studio/nativeTaskDescriptors.js", () => ({ NativeTaskDescriptors: class {
  scan() { return [{ sessionId: "mine", principalId: "session:LOCAL_USER:me" }, { sessionId: "private", principalId: "someone" }]; }
} }));
vi.mock("../../src/rules/listChange.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/rules/listChange.js")>(), ListRefusal: (await import("../../src/rules/listRefusal.js")).ListRefusal }));
vi.mock("../../src/rules/commandQuestions.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/rules/commandQuestions.js")>(), questionFor: (_w: string, list: { is: string }) => list }));
vi.mock("../../src/rules/ruleControls.js", () => ({ redacted: (text: string) => text }));
vi.mock("../../src/rules/ruleWords.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/rules/ruleWords.js")>(), byName: (list: { names: string[] }) => new Map(list.names.map(name => [name, {}])), toolName: (name: string) => name }));
vi.mock("../../src/rules/toolSwitch.js", () => ({ closedByCompany: () => false }));
vi.mock("../../src/rules/tryCall.js", () => ({ lineRefuses: () => null }));
ownHome();
const event = (value: object) => {
  const bytes = Buffer.from(JSON.stringify(value));
  return { status: "ok", bytes, payload_sha256: sha256Hex(bytes) };
};

test("reverting a tool list swaps the two digests and unchanged lists leave no entry", () => {
  const previous = "a".repeat(64), working = "b".repeat(64);
  const switched = (set: unknown, digest = working) => event({ auditType: "WORKSPACE_RULES_SWITCHED", set, ownerUserId: "me", files: { "tools.yaml": { previous, working: digest } } });
  source.rows.mockReturnValue([switched("previous"), switched("working"), switched({ kind: "house" }), switched("working", previous),
    event({ auditType: LIST_CHANGED, previousDigest: previous, digest: working, ownerUserId: "me", words: ["Added read"] })]);
  expect(listRows(at.project)).toMatchObject([{ previous: working, digest: previous }, { previous, digest: working }, { words: [expect.stringContaining("house")] }, { words: ["Added read"] }]);
  source.rows.mockReturnValue([{ ...switched("working"), payload_sha256: previous }]);
  expect(() => listRows(at.project)).toThrow(/signed row/);
  writeFileSync(join(at.project, "tools.yaml"), "bad");
  expect(() => parseList(listBytes(at.project, sha256Hex(Buffer.from("bad"))))).toThrow();
  source.copy.mockReturnValue(Buffer.from("old"));
  expect(listBytes(at.project, previous).toString()).toBe("old");
});

test("a rule preview counts terminal calls without displaying them and excludes whole damaged chats", async () => {
  const call = (session_id: string, toolName: string, command: string) => ({ ...event({ command }), session_id, meta_json: JSON.stringify({ toolName }) });
  source.calls.mockReturnValue([call("mine", "bash", "  pwd  "), call("terminal", "read", "private"), call("lost", "read", "lost"),
    { session_id: "lost", status: "pruned" }, { session_id: "bad", status: "missing" }]);
  const before = { names: ["read", "bash"], is: "asks" } as unknown as ToolsConfig;
  const after = { names: ["bash"], is: "free" } as unknown as ToolsConfig;
  const view = await lastWeek(at.project, [before, after], "me", "reviewed");
  expect(view.shown).toMatchObject([{ text: "pwd", was: "asks", would: "free" }]);
  expect(view.words.join(" ")).toMatch(/terminal.*no words.*does not check out/);
  expect(weekOf("me", "reviewed")).toEqual({ calls: 2, refused: 1, free: 1 });
  expect(weekOf("other", "reviewed")).toBeUndefined();
  expect((await lastWeek(at.project, [after, before], "me", "reverse")).words.join(" ")).toContain("asked before 1");
  source.calls.mockReturnValue([{ session_id: "mine", status: "missing", reason: "payload-key-unavailable" }]);
  await expect(lastWeek(at.project, [before, after], "me", "locked")).rejects.toThrow(/vault is locked/);
  expect(source.close).toHaveBeenCalledTimes(3);
});
