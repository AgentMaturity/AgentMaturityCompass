import { chmodSync, cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { editorSetup, type EditorOptions, type EditorText } from "../src/acp/editorSetup.js";
import { localVaultPassphrasePath } from "../src/vault/localPassphrase.js";
import { initWorkspace } from "../src/workspace.js";
import { changeAboutYou, removeAboutYou } from "../src/you/aboutYouStore.js";
import { terminalPerson } from "../src/you/aboutYouPerson.js";
import { asNewProcess, askFolder } from "./helpers/askFolder.js";

const PASSPHRASE = "words that a person chose 12";
const text = (editor: string, options: EditorOptions = { ai: "ollama/small" }): Promise<EditorText> => editorSetup(editor, options, () => undefined);

describe("amc editor", () => {
  const here = askFolder();
  const others: string[] = [];
  const newFolder = (): string => { const folder = realpathSync(mkdtempSync(join(tmpdir(), "amc-editor-"))); others.push(folder); return folder; };
  afterEach(() => { for (const folder of others.splice(0)) rmSync(folder, { recursive: true, force: true }); removeAboutYou(terminalPerson(here.folder)!); });

  it("makes one entry for the AI that is named, with full paths, a length and tools that only read", async () => {
    const { block, where } = await text("zed");
    const [[name, entry]] = Object.entries(block.agent_servers) as [[string, EditorText["block"]["agent_servers"][string]]];
    expect(name).toBe(`AMC, ${basename(here.folder)}, Ollama (small)`);
    expect(entry).toMatchObject({ type: "custom", command: process.execPath, env: {} });
    expect(isAbsolute(entry.args[0]!)).toBe(true);
    const after = (flag: string): string | undefined => entry.args[entry.args.indexOf(flag) + 1];
    expect(entry.args[1]).toBe("acp");
    expect([after("--provider"), after("--model"), after("--tools"), after("--approval-mode")]).toEqual(["ollama", "small", "workspace", "plan"]);
    expect(Number(after("--max-tokens"))).toBeGreaterThan(1024);
    expect(entry.args).toContain("--keep-chats");
    expect(where).toContain("settings file");
    expect(JSON.parse(JSON.stringify(block))).toEqual(block);
    expect(JSON.stringify(block)).not.toContain(readFileSync(localVaultPassphrasePath(here.folder), "utf8").trim());
  });

  it("leaves the other agents of JetBrains alone", async () => {
    const { block, where } = await text("jetbrains");
    expect(Object.keys(block)).toEqual(["agent_servers"]);
    expect(Object.values(block.agent_servers)[0]).not.toHaveProperty("type");
    expect(JSON.stringify(block)).not.toContain("use_custom_mcp");
    expect(where).toContain("~/.jetbrains/acp.json");
  });

  it("makes one entry for each AI in the person's own order, and leaves out what only the browser can ask", async () => {
    changeAboutYou(terminalPerson(here.folder)!, value => ({ ...value, order: [{ provider: "anthropic", model: "claude-opus-4-5" }, { provider: "chatgpt", model: "gpt-x" }, { provider: "ollama", model: "small" }] }));
    const { block, notes } = await text("zed", {});
    expect(Object.keys(block.agent_servers).map(name => name.split(", ").at(-1))).toEqual(["Claude (claude-opus-4-5)", "Ollama (small)"]);
    expect(notes[0]).toBe("ChatGPT is left out: it answers only on the pages of AMC.");
  });

  it("refuses an unknown editor, an unknown AI and a new folder", async () => {
    await expect(text("vim")).rejects.toThrow("AMC knows zed and jetbrains.");
    await expect(text("zed", {})).rejects.toThrow("AMC does not know which AI to ask.");
    process.chdir(newFolder());
    await expect(text("zed")).rejects.toThrow("AMC does not work in this folder yet.");
  });

  it("a folder with a passphrase of a person needs a file outside the folder, by its full path", async () => {
    const theirs = newFolder(), file = join(newFolder(), "passphrase.txt"), inside = join(theirs, "..passphrase.txt");
    vi.stubEnv("AMC_VAULT_PASSPHRASE", PASSPHRASE);
    initWorkspace({ workspacePath: theirs, trustBoundaryMode: "isolated" });
    asNewProcess(theirs); process.chdir(theirs);
    for (const path of [file, inside]) writeFileSync(path, `${PASSPHRASE}\n`, { mode: 0o600 });
    const refusal = (passphraseFile?: string): Promise<string> => text("zed", { ai: "ollama/small", passphraseFile }).then(() => "", (error: Error) => error.message);
    expect(await refusal()).toContain("amc editor zed --passphrase-file followed by the full path");
    expect(await refusal("passphrase.txt")).toContain("Give the full path of the file");
    expect(await refusal(inside)).toContain("outside this folder");
    expect(await refusal(join(theirs, "..", "missing.txt"))).toContain("found no file");
    const { block } = await text("zed", { ai: "ollama/small", passphraseFile: file });
    expect(Object.values(block.agent_servers)[0]!.env).toEqual({ AMC_VAULT_PASSPHRASE_FILE: file });
    expect(JSON.stringify(block)).not.toContain(PASSPHRASE);
    writeFileSync(file, "some other words entirely\n");
    expect(await refusal(file)).toBe("The words in this file do not open the key of this folder.");
    chmodSync(file, 0o644);
    expect(await refusal(file)).toContain("nobody else may read it");
  });

  it("does not take a copied folder for one of its own", async () => {
    const copy = newFolder();
    cpSync(here.folder, copy, { recursive: true });
    process.chdir(copy);
    await expect(text("zed")).rejects.toThrow("This folder came from another place, so AMC does not open its key by itself.");
  });
});
