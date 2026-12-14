import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, openSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareAgentTokenIndex } from "../src/studio/agentTokenIndex.js";
import { agentExecuteClassCheck } from "../src/studio/agentTokenScopeGuard.js";
import { afterEach, expect, test, vi } from "vitest";
import {
  ensureAgentToken, findAgentByToken, issueAgentToken, readAgentToken, studioAgentTokenMetaPath, studioAgentTokenPath
} from "../src/studio/studioState.js";

vi.mock("node:fs", async (load) => {
  const fs = await load<typeof import("node:fs")>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync), openSync: vi.fn(fs.openSync), readdirSync: vi.fn(fs.readdirSync) };
});

const grant = { scopes: ["receipt:verify"], executeActionClasses: [], grantedBy: { kind: "operator", reason: "test" } } as const;
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const fixture = () => mkdtempSync(join(tmpdir(), "amc-token-index-"));
afterEach(() => { vi.restoreAllMocks(); });

test("only issuance returns the bearer. A copied verifier is never a credential", () => {
  const ws = fixture();
  const minted = issueAgentToken(ws, "bot", grant);
  const stored = readFileSync(minted.tokenPath, "utf8").trim();
  expect(stored).toBe(`sha256:${digest(minted.token)}`);
  expect(readFileSync(studioAgentTokenMetaPath(ws, "bot"), "utf8")).not.toContain(minted.token);
  expect(findAgentByToken(ws, stored)).toBeNull();
  expect(findAgentByToken(ws, digest(minted.token))).toBeNull();
  for (const result of [readAgentToken(ws, "bot"), ensureAgentToken(ws, "bot"), findAgentByToken(ws, minted.token)]) {
    expect(result).toMatchObject({ scopes: ["receipt:verify"] });
    expect(result).not.toHaveProperty("token");
  }
});

test("warm requests read no files. Rotation, external replacement and invalid metadata invalidate access", () => {
  const ws = fixture();
  const first = issueAgentToken(ws, "one", grant);
  const other = issueAgentToken(ws, "two", grant);
  expect(findAgentByToken(ws, first.token)?.agentId).toBe("one");
  const reads = vi.mocked(readFileSync);
  const opens = vi.mocked(openSync);
  const scans = vi.mocked(readdirSync);
  const inside = (file: unknown) => String(file).startsWith(ws);
  expect(reads.mock.calls.some(([file]) => inside(file)) || opens.mock.calls.some(([file]) => inside(file))).toBe(true);
  vi.clearAllMocks();
  for (let i = 0; i < 25; i++) {
    const record = findAgentByToken(ws, first.token);
    expect(record?.scopes).toEqual(["receipt:verify"]);
    record?.scopes.push("toolhub:execute");
    expect(findAgentByToken(ws, other.token)?.agentId).toBe("two");
    expect(findAgentByToken(ws, randomBytes(32).toString("hex"))).toBeNull();
    expect(ensureAgentToken(ws, "one").scopes).toEqual(["receipt:verify"]);
    expect(readAgentToken(ws, "one").scopes).toEqual(["receipt:verify"]);
  }
  expect(reads.mock.calls.filter(([file]) => String(file).startsWith(ws))).toHaveLength(0);
  expect(opens.mock.calls.filter(([file]) => inside(file))).toHaveLength(0);
  expect(scans.mock.calls.filter(([file]) => String(file).startsWith(ws))).toHaveLength(0);
  const replacement = issueAgentToken(ws, "one", grant);
  expect(findAgentByToken(ws, first.token)).toBeNull();
  expect(findAgentByToken(ws, replacement.token)?.agentId).toBe("one");
  const meta = studioAgentTokenMetaPath(ws, "one");
  writeFileSync(meta, "invalid");
  expect(findAgentByToken(ws, replacement.token)).toBeNull();
  expect(findAgentByToken(ws, other.token)?.agentId).toBe("two");
  renameSync(other.tokenPath, other.tokenPath + ".retired");
  expect(findAgentByToken(ws, other.token)).toBeNull();
});

test("a legacy token is upgraded once without copying the secret or widening its grant", () => {
  const ws = fixture();
  const { tokenPath } = issueAgentToken(ws, "bot", grant);
  const original = randomBytes(32).toString("hex");
  writeFileSync(tokenPath, original + "\n");
  writeFileSync(studioAgentTokenMetaPath(ws, "bot"), JSON.stringify({ agentId: "bot", scopes: ["governor:check"] }));
  prepareAgentTokenIndex(ws);
  expect(readFileSync(tokenPath, "utf8")).not.toContain(original);
  const migrated = findAgentByToken(ws, original);
  expect(migrated).toMatchObject({ agentId: "bot", scopes: ["governor:check"], executeActionClasses: [] });
  expect(readFileSync(tokenPath, "utf8").trim()).toBe(`sha256:${digest(original)}`);
  expect(findAgentByToken(ws, digest(original))).toBeNull();
  const next = issueAgentToken(ws, "bot", grant);
  writeFileSync(studioAgentTokenPath(ws, "bot"), `sha256:${digest(original)}\n`);
  expect(findAgentByToken(ws, original)).toBeNull();
  expect(findAgentByToken(ws, next.token)).toBeNull();
  expect(() => issueAgentToken(ws, "../host", grant)).toThrow();
});

test("an in-flight request cannot borrow broader permissions from a replacement token", () => {
  const workspace = fixture();
  const original = issueAgentToken(workspace, "bot", { ...grant, scopes: ["toolhub:execute"], executeActionClasses: ["READ_ONLY"] });
  const accepted = findAgentByToken(workspace, original.token)!;
  const auth = { ...accepted, isAdmin: false, username: "agent-token" };
  expect(agentExecuteClassCheck({ workspace, agentId: "bot", auth, actionClass: "READ_ONLY" }).ok).toBe(true);
  issueAgentToken(workspace, "bot", { ...grant, scopes: ["toolhub:execute"], executeActionClasses: ["READ_ONLY", "WRITE_LOW"] });
  expect(agentExecuteClassCheck({ workspace, agentId: "bot", auth, actionClass: "WRITE_LOW" }).ok).toBe(false);
  expect(agentExecuteClassCheck({ workspace, agentId: "bot", auth, actionClass: "READ_ONLY" }).ok).toBe(false);
});

test("an interrupted legacy issuance loses its plaintext without acquiring a grant", () => {
  const ws = fixture();
  const { tokenPath } = issueAgentToken(ws, "bot", grant);
  const token = randomBytes(32).toString("hex");
  writeFileSync(tokenPath, token + "\n");
  renameSync(studioAgentTokenMetaPath(ws, "bot"), tokenPath + ".bad-meta");
  const reports = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  prepareAgentTokenIndex(ws);
  expect(readFileSync(tokenPath, "utf8").trim()).toBe(`disabled:sha256:${digest(token)}`);
  expect(findAgentByToken(ws, token)).toBeNull();
  expect(reports.mock.calls.flat().join(" ")).toMatch(/rotate/i);
  expect(reports.mock.calls.flat().join(" ")).not.toContain(token);
  const reissued = issueAgentToken(ws, "bot", grant);
  expect(findAgentByToken(ws, reissued.token)?.agentId).toBe("bot");
});
