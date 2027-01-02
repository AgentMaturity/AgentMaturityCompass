/** A whole chat as a file with every word: who gets it, what stays out of it, and that the check of AMC accepts it. */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setApiLogSink } from "../src/api/requestContext.js";
import { parseSessionExportFile, registerSessionExportCommands } from "../src/cli-session-export-commands.js";
import { verifySessionExport } from "../src/observability/sessionExport.js";
import { opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";
import { lockVault } from "../src/vault/vault.js";
import { chatsEntrance, someone, type ChatsEntrance } from "./helpers/chatsEntrance.js";
import { account, at, browserChat, ownFolder, terminalChat } from "./helpers/keptChats.js";

const KEY = `AKIA${"QWERTYUIOPASDFGH"}`;
ownFolder();
let studio: ChatsEntrance | undefined;
beforeEach(() => { setApiLogSink(() => undefined); });
afterEach(async () => { setApiLogSink(null); await studio?.close(); studio = undefined; });
const file = (number: string, as = "html") => studio!.send("GET", `/${number}/page?agentId=default&as=${as}`);
const check = (name: string, { text, fingerprint }: { text: string; fingerprint: string }, acceptUnverifiableContent = false) => {
  const { doc, error } = parseSessionExportFile(name, text);
  expect(error).toBeNull();
  return verifySessionExport(doc, { expectedFingerprint: fingerprint, acceptUnverifiableContent });
};

it("holds every word of the person's own chat, and the check accepts both forms of the file", async () => {
  const me = account("asha"), chat = browserChat(me, ["The secret garden <b>", { asked: "And the gate", answered: "It is green." }]), old = terminalChat(["Tomatoes"], { closed: true });
  studio = await chatsEntrance(at.folder, someone(me));
  for (const [as, name] of [["html", "chat.html"], ["json", "chat.json"]] as const) {
    const { status, data } = await file(chat.taskId, as);
    expect(status).toBe(200);
    expect(data).toMatchObject({ cut: 0, missing: 0 });
    expect(data.text).toContain("It is green.");
    expect(check(name, data)).toMatchObject({ ok: true, content: { unavailable: 0, unverifiable: 0 } });
    expect(verifySessionExport(parseSessionExportFile(name, data.text.replace("It is green.", "It is black.")).doc, { expectedFingerprint: data.fingerprint }).ok).toBe(false);
  }
  expect((await file(chat.taskId)).data.text).not.toContain("garden <b>"); // the words of a chat are never a part of the page's own code
  expect((await file(old)).data.text).toContain("Tomatoes");
});

it("hides keys, says in how many places, and the check then needs the person's yes to that", async () => {
  const me = account("asha"), { taskId } = browserChat(me, [`My key is ${KEY}.`]);
  studio = await chatsEntrance(at.folder, someone(me));
  const { data } = await file(taskId);
  expect(data.text).not.toContain(KEY);
  expect(data.cut).toBe(1);
  expect(check("chat.html", data).ok).toBe(false);
  expect(check("chat.html", data, true).ok).toBe(true);
});

it("gives nobody another person's chat, and refuses what it does not know", async () => {
  const me = account("asha"), other = account("ben", ["OPERATOR"], false), { taskId } = browserChat(me, ["The secret garden"]), old = terminalChat(["Tomatoes"]);
  studio = await chatsEntrance(at.folder, someone(other, "OPERATOR"));
  for (const number of [taskId, old]) expect(await file(number)).toMatchObject({ status: 404 });
  studio.who = someone(me, "VIEWER");
  expect((await file(taskId)).status).toBe(403);
  studio.who = someone(me);
  expect((await file(taskId, "exe")).status).toBe(400);
  expect((await file("0".repeat(64))).status).toBe(404);
});

it("writes no words where the rules of the folder keep them encrypted, and none when it cannot read them", async () => {
  const me = account("asha"), { taskId } = browserChat(me, ["The secret garden"]);
  studio = await chatsEntrance(at.folder, someone(me));
  const path = opsPolicyPath(at.folder), before = readFileSync(path, "utf8");
  writeFileSync(path, before.replace(/^( +)blobEncryptionEnabled: true$/m, "$&\n$1ledgerEncryptionEnabled: true"));
  expect(readFileSync(path, "utf8")).not.toBe(before);
  signOpsPolicy(at.folder);
  expect(await file(taskId)).toMatchObject({ status: 409, code: "NATIVE_SAVE_ENCRYPTED", error: expect.stringContaining("The rules of this folder keep its record encrypted") });
  writeFileSync(path, before); signOpsPolicy(at.folder);
  lockVault(at.folder); vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  const locked = await file(taskId);
  expect(locked.status).toBe(409);
  expect(JSON.stringify(locked)).not.toContain("secret garden");
});

it("says in the terminal when the words of a chat could not be read, and does not call them included", async () => {
  const session = terminalChat(["The secret garden"]), said: string[] = [];
  vi.spyOn(process, "cwd").mockReturnValue(at.folder);
  vi.spyOn(console, "log").mockImplementation((line: string) => { said.push(line); });
  const save = async (name: string): Promise<string> => {
    const program = new Command();
    registerSessionExportCommands(program);
    await program.parseAsync(["export", session, "--out", join(at.folder, name), "--include-content", "--decrypt-content"], { from: "user" });
    return said.splice(0).join("\n");
  };
  expect(await save("open.html")).toContain("content included,");
  const original = readFileSync(join(at.folder, "open.html"), "utf8");
  lockVault(at.folder); vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  expect(await save("chat.html")).toContain("content not readable");
  expect(readFileSync(join(at.folder, "open.html"), "utf8")).toEqual(original);
  expect(readFileSync(join(at.folder, "chat.html"), "utf8")).not.toContain("secret garden");
});
