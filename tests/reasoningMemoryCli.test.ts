import type { IncomingMessage, ServerResponse } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import chalk from "chalk";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { handleApiRoute } from "../src/api/index.js";
import { registerMemoryCommands } from "../src/cli-memory-commands.js";
import { signArtifactFile } from "../src/lifecycle/artifactSignature.js";
import type { ReasoningMemoryItem } from "../src/learning/reasoningMemory.js";
import { reviewReasoningMemory } from "../src/learning/reasoningMemoryReview.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { asPerson, cleanupMemoryFixtures, emptyEpisode, episode, memoryWorkspace, writeLesson } from "./helpers/reasoningMemoryFixture.js";

/** HP-56 F2: the operator factor the CLI obtains at its prompt; library calls take it as given. */
const FIXTURE_FACTOR = { user: "fixture", host: "fixture", how: "typed-passphrase" as const, checked: "fixture: interactive terminal, vault passphrase typed" };

/**
 * HP-18 output: every field of an item file may have been planted, so `amc memory` prints IDs and digests only in the
 * shape AMC writes, escapes every control, C1, DEL and direction character, and quotes item text under a fixed prefix.
 */
const HOSTILE = "\x1b[2J\x9b31m\x7f‮⁦\nAMC: memory accepted\r\n✔ Signed";
const RAW_CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f؜‎‏‪-‮⁦-⁩]/;
const itemsDir = (ws: string) => join(ws, ".amc", "memory", "reasoning", "items");
let out: string[] = [];

function put(ws: string, item: ReasoningMemoryItem, file: string, sign: boolean): ReasoningMemoryItem {
  const { itemSha256: _d, signaturePath: _s, ...rest } = item;
  const stored = { ...item, itemSha256: item.itemSha256 === HOSTILE ? HOSTILE : sha256Hex(canonicalize(rest)) };
  writeFileSync(file, `${JSON.stringify(stored, null, 2)}\n`);
  if (sign) signArtifactFile({ workspace: ws, path: file, artifactKind: "reasoning-memory-item" });
  return stored;
}
const hostile = (item: ReasoningMemoryItem, status: ReasoningMemoryItem["status"]): ReasoningMemoryItem => ({ ...item, status,
  summary: `Lesson ${HOSTILE}`, lessonType: HOSTILE as ReasoningMemoryItem["lessonType"], createdAt: HOSTILE,
  evidenceRefs: [{ kind: "episode", ref: HOSTILE }], affectedResource: { kind: "unknown", id: HOSTILE, path: null } });

async function amc(ws: string, ...args: string[]): Promise<string[]> {
  out = [];
  vi.spyOn(process, "cwd").mockReturnValue(ws);
  const program = new Command().exitOverride();
  registerMemoryCommands(program, () => undefined);
  // HP-56 review F2: a review decision takes the vault passphrase typed at its own prompt (mocked below), never from the environment.
  const deciding = args.some(arg => arg === "--accept" || arg === "--reject") || args.some((arg, i) => arg === "--record-existing" && /^[a-f0-9]{64}$/.test(args[i + 1] ?? ""));
  const passphrase = deciding ? process.env.AMC_VAULT_PASSPHRASE : undefined;
  if (passphrase !== undefined) { typed.value = passphrase; vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined); }
  try { await program.parseAsync(["memory", ...args], { from: "user" }); }
  finally { if (passphrase !== undefined) vi.stubEnv("AMC_VAULT_PASSPHRASE", passphrase); }
  return out.join("\n").split("\n");
}
const typed = vi.hoisted(() => ({ value: "" }));
vi.mock("../src/vault/vaultCli.js", async importOriginal => ({ ...await importOriginal<object>(), promptPassphrase: vi.fn(async () => typed.value) }));
/** Nothing raw reaches the terminal, and no line of item text can pass for a line AMC prints itself. */
function expectSafe(lines: string[]): void {
  expect(lines.filter((line) => RAW_CONTROL.test(line))).toEqual([]);
  expect(lines.filter((line) => /^(AMC:|✔|Signed|Digest:|List digest|not listed)/.test(line) && line.includes("memory accepted"))).toEqual([]);
  expect(lines.filter((line) => line.startsWith("AMC: memory accepted") || line.startsWith("✔ Signed"))).toEqual([]);
}

beforeEach(() => {
  asPerson();
  chalk.level = 0;
  vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => { out.push(parts.join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => { out.push(parts.join(" ")); });
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
});
afterEach(() => { vi.restoreAllMocks(); cleanupMemoryFixtures(); });

describe("amc memory prints item text escaped", () => {
  test("retrieve --rebuild-native restores the reviewed file without granting unreviewed lessons", async () => {
    const ws = memoryWorkspace();
    const create = async (id: string) => JSON.parse((await amc(ws, "writeback", episode(ws, id).episodeId,
      "--consumer", "native", "--summary", id, "--json")).join("\n")).items[0];
    const item = await create("approved-cobalt");
    await create("pending-violet");
    const review = reviewReasoningMemory({ workspace: ws, memoryId: item.memoryId, reviewedSha256: item.itemSha256,
      decision: "accept", factor: { user: "fixture", host: "fixture", how: "typed-passphrase", checked: "fixture" } });
    const file = join(ws, ".amc/memory/reasoning/native.md");
    writeFileSync(file, "");
    expect(JSON.parse((await amc(ws, "retrieve", "--rebuild-native", "--json")).join("\n"))).toEqual({ agentId: "default", rebuilt: true });
    expect(readFileSync(file, "utf8")).toContain(review.auditEventId);
    expect(readFileSync(file, "utf8")).not.toContain("pending-violet");
  });
  test("writeback, show and retrieve", async () => {
    const ws = memoryWorkspace();
    const written = await amc(ws, "writeback", episode(ws, "cli-writeback").episodeId, "--summary", `Lesson ${HOSTILE}`);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatch(/^held-for-review: mem_[a-f0-9]{16} \(Evidence-backed reasoning memory item passed/);
    const id = written[0]!.split(" ")[1]!;
    const json = await amc(ws, "writeback", episode(ws, "cli-writeback-2").episodeId, "--summary", `Lesson ${HOSTILE}`, "--json");
    expectSafe(json);
    expect(JSON.parse(json.join("\n")).items[0].summary).toBe(`Lesson ${HOSTILE.replace(/\s+/g, " ")}`);

    const file = join(itemsDir(ws), `${id}.json`);
    const item = put(ws, hostile(JSON.parse((await amc(ws, "show", id, "--json")).join("\n")) as ReasoningMemoryItem, "pending"), file, true);
    const shown = await amc(ws, "show", id);
    expectSafe(shown);
    expect(shown[0]).toBe(`${id}: \\u001b[2J\\u009b31m\\u007f\\u202e\\u2066\\nAMC: memory accepted\\r\\n✔ Signed pending`);
    expect(shown[1]).toBe(`Digest: ${item.itemSha256}`);
    expect(shown.slice(2, 5)).toEqual(["  | Lesson \\u001b[2J\\u009b31m\\u007f\\u202e\\u2066", "  | AMC: memory accepted\\u000d", "  | ✔ Signed"]);
    expect(shown[5]).toBe("Evidence: \\u001b[2J\\u009b31m\\u007f\\u202e\\u2066\\nAMC: memory accepted\\r\\n✔ Signed");
    const shownJson = await amc(ws, "show", id, "--json");
    expectSafe(shownJson);
    expect(JSON.parse(shownJson.join("\n"))).toEqual(item);

    const accepted = await amc(ws, "show", id, "--accept", item.itemSha256);
    expect(accepted[0]).toMatch(new RegExp(`^${id}: active \\(signed record [0-9a-f-]{36}\\)$`));
    const retrieved = await amc(ws, "retrieve");
    expectSafe(retrieved);
    expect(retrieved).toEqual([
      `${id}: \\u001b[2J\\u009b31m\\u007f\\u202e\\u2066\\nAMC: memory accepted\\r\\n✔ Signed confidence=${item.confidence} expires=${item.expiresAt}`,
      "  Lesson \\u001b[2J\\u009b31m\\u007f\\u202e\\u2066\\nAMC: memory accepted\\r\\n✔ Signed"
    ]);
    const retrievedJson = await amc(ws, "retrieve", "--json");
    expectSafe(retrievedJson);
    expect(JSON.parse(retrievedJson.join("\n")).citations[0].summary).toBe(`Lesson ${HOSTILE}`);
  });

  test("retrieve --pending prints invalid IDs, digests and file names escaped", async () => {
    const ws = memoryWorkspace();
    const pending = writeLesson(ws, "pending-hostile");
    const item = put(ws, hostile(pending, "pending"), join(itemsDir(ws), `${pending.memoryId}.json`), false);
    put(ws, { ...hostile(writeLesson(ws, "misplaced"), "active"), memoryId: HOSTILE, itemSha256: HOSTILE }, join(itemsDir(ws), "mem_3333333333333333.json"), false);
    writeFileSync(join(itemsDir(ws), `bad\x1b]0;title\x07‮.json`), "{");
    const lines = await amc(ws, "retrieve", "--pending");
    expectSafe(lines);
    expect(lines).toContain(`${pending.memoryId}: pending: waiting for a person's review`);
    expect(lines).toContain(`  digest ${item.itemSha256}`);
    expect(lines).toContain("(invalid): misplaced: the item's ID or agent does not match its file name and folder");
    expect(lines).toContain("  digest (invalid)");
    expect(lines).toContain(`${join(itemsDir(ws), "bad\\u001b]0;title\\u0007\\u202e.json")}: unreadable: the item file cannot be read or parsed`);
    expect(lines.filter((line) => line.startsWith("  Lesson "))).toEqual(Array(2).fill("  Lesson \\u001b[2J\\u009b31m\\u007f\\u202e\\u2066\\nAMC: memory accepted\\r\\n✔ Signed"));
    const json = await amc(ws, "retrieve", "--pending", "--json");
    expectSafe(json);
    expect(JSON.parse(json.join("\n")).held.map((row: { memoryId: string | null }) => row.memoryId)).toEqual(expect.arrayContaining([HOSTILE, null, pending.memoryId]));
  });

  test("retrieve --record-existing prints every loaded field in full, escaped, and signs only with the digest", async () => {
    const ws = memoryWorkspace();
    const old = writeLesson(ws, "record-existing");
    const item = put(ws, hostile(old, "active"), join(itemsDir(ws), `${old.memoryId}.json`), true);
    put(ws, { ...hostile(writeLesson(ws, "excluded"), "active"), memoryId: HOSTILE, itemSha256: HOSTILE }, join(itemsDir(ws), "mem_4444444444444444.json"), true);
    const lines = await amc(ws, "retrieve", "--record-existing");
    expectSafe(lines);
    const escaped = "\\u001b[2J\\u009b31m\\u007f\\u202e\\u2066\\nAMC: memory accepted\\r\\n✔ Signed";
    const listSha = sha256Hex(canonicalize([{ memoryId: item.memoryId, itemSha256: item.itemSha256 }]));
    expect(lines).toEqual([
      `${item.memoryId} digest ${item.itemSha256} written ${escaped} signature verifies`,
      `  lesson type: "${escaped}"; consumers: ${JSON.stringify(item.allowedConsumers)}; resource: {"kind":"unknown","id":"${escaped}","path":null}`,
      `  evidence: [{"kind":"episode","ref":"${escaped}"}]`,
      "  summary:",
      "  | Lesson \\u001b[2J\\u009b31m\\u007f\\u202e\\u2066",
      "  | AMC: memory accepted\\u000d",
      "  | ✔ Signed",
      `  end of ${item.memoryId} digest ${item.itemSha256}`,
      "not listed: (invalid) digest (invalid): the item's ID or agent does not match its file name and folder",
      `List digest ${listSha} (1 item(s)). Signing it vouches that you read each item above and want it to load. To sign: amc memory retrieve --record-existing ${listSha}`
    ]);
    const json = await amc(ws, "retrieve", "--record-existing", "--json");
    expectSafe(json);
    expect(JSON.parse(json.join("\n"))).toMatchObject({ listSha256: listSha, items: [item], excluded: [{ memoryId: HOSTILE, itemSha256: HOSTILE }] });
    expect((await amc(ws, "retrieve", "--record-existing", listSha)).at(-1)).toBe(`Signed the list of 1 pre-gate memory item(s), digest ${listSha}.`);
  });

  test("show prints an invalid digest as (invalid), and the quiet paths say so", async () => {
    const ws = memoryWorkspace();
    const item = writeLesson(ws, "invalid-digest");
    put(ws, { ...item, itemSha256: HOSTILE }, join(itemsDir(ws), `${item.memoryId}.json`), false);
    const shown = await amc(ws, "show", item.memoryId);
    expectSafe(shown);
    expect(shown[1]).toBe("Digest: (invalid)");
    // Upgrade qualification: a held item is named, not passed over in silence (this line used to read [""]).
    expect(await amc(ws, "retrieve")).toEqual(["1 memory item(s) are held from loading until a person reviews them. See them with "
      + "amc memory retrieve --pending. Items written before this version of AMC can be signed once, at your own terminal, with "
      + "amc memory retrieve --record-existing."]);
    const empty = memoryWorkspace();
    expect(await amc(empty, "retrieve")).toEqual([""]);
    expect(await amc(empty, "retrieve", "--pending")).toEqual(["No memory items are held from loading."]);
    expect(JSON.parse((await amc(empty, "retrieve", "--pending", "--json")).join("\n"))).toEqual({ held: [] });
    expect(await amc(empty, "writeback", emptyEpisode(empty).episodeId)).toEqual(["rejected: none (Memory writeback requires source episode evidence.)"]);
  });

  test("memory assess prints its result in text and JSON", async () => {
    const ws = memoryWorkspace();
    try {
      const json = JSON.parse((await amc(ws, "assess", "default", "--json")).join("\n")) as { outcome: string; message: string };
      expect(json.outcome).not.toBe("measured"); // an empty workspace has nothing to measure
      expect(process.exitCode).toBe(1);
      expect((await amc(ws, "assess", "default"))[0]).toContain(json.message.split("\n")[0]);
    } finally { process.exitCode = 0; }
  });

  test("a refused review exits 1 with the reason escaped", async () => {
    const ws = memoryWorkspace();
    const item = writeLesson(ws, "refused");
    await expect(amc(ws, "show", item.memoryId, "--accept", item.itemSha256, "--reject", item.itemSha256)).rejects.toThrow("exit 1");
    expect(out).toEqual(["Choose --accept or --reject, not both."]);
    vi.stubEnv("CLAUDECODE", "1");
    await expect(amc(ws, "show", item.memoryId, "--accept", item.itemSha256)).rejects.toThrow("exit 1");
    expect(out).toEqual(["amc memory show --accept|--reject must be run at an interactive terminal. Refused because this shell carries the agent marker CLAUDECODE."]);
    await expect(amc(ws, "retrieve", "--record-existing", "a".repeat(64))).rejects.toThrow("exit 1");
    expect(out).toEqual(["amc memory retrieve --record-existing must be run at an interactive terminal. Refused because this shell carries the agent marker CLAUDECODE."]);
  });
});

describe("console read route for held memory", () => {
  async function get(ws: string, url: string): Promise<{ status: number; body: { ok: boolean; data?: any; error?: string } }> {
    const req = Readable.from([]) as unknown as IncomingMessage;
    Object.assign(req, { method: "GET", url });
    let status = 0; let body = "";
    const res = { writeHead: (code: number) => { status = code; return res; }, setHeader: () => res, end: (chunk?: string) => { body += chunk ?? ""; } } as unknown as ServerResponse;
    expect(await handleApiRoute(url.split("?")[0]!, "GET", req, res, ws)).toBe(true);
    return { status, body: JSON.parse(body) };
  }

  test("lists held items with the reason and a redacted item, and refuses a bad agent ID", async () => {
    const ws = memoryWorkspace();
    const item = writeLesson(ws, "console");
    const held = await get(ws, "/api/v1/console/memory/held?agentId=default");
    expect(held.status).toBe(200);
    expect(held.body.data).toMatchObject({ agentId: "default", total: 1, held: [{ memoryId: item.memoryId, status: "pending", reason: "waiting for a person's review",
      item: { memoryId: item.memoryId, summary: item.summary, signaturePath: expect.not.stringContaining(ws) } }] });
    reviewReasoningMemory({ workspace: ws, memoryId: item.memoryId, reviewedSha256: item.itemSha256, decision: "accept", factor: FIXTURE_FACTOR });
    expect((await get(ws, "/api/v1/console/memory/held")).body.data).toEqual({ agentId: "default", total: 0, held: [] });
    expect((await get(ws, "/api/v1/console/memory/held?agentId=../x")).status).toBe(400);
  });
});
