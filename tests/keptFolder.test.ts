import { cpSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listApprovalRequests } from "../src/approvals/approvalChainStore.js";
import { ApprovalSeam, type ApprovalAsk } from "../src/approvals/seam/index.js";
import { sentenceFor } from "../src/evidence/recordWords.js";
import { openLedger } from "../src/ledger/ledger.js";
import { setMode } from "../src/mode/mode.js";
import { SessionService } from "../src/session/sessionService.js";
import { openKeptFolder } from "../src/vault/keptFolder.js";
import { NOBODY_AT_TERMINAL, stepInWords } from "../src/vault/nobodyHere.js";
import { localVaultPassphrasePath } from "../src/vault/localPassphrase.js";
import { lockVault, unlockVault, vaultStatus } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { asNewProcess, askFolder } from "./helpers/askFolder.js";

const PASSPHRASE = "words that a person chose 12";

describe("a folder that AMC set up by itself, with nobody at a terminal", () => {
  const here = askFolder();
  const others: string[] = [];
  const newFolder = (): string => { const folder = realpathSync(mkdtempSync(join(tmpdir(), "amc-kept-"))); others.push(folder); return folder; };
  afterEach(() => { for (const folder of others.splice(0)) rmSync(folder, { recursive: true, force: true }); });

  const nobodySaid = (session: string): boolean => {
    const ledger = openLedger(here.folder);
    try { return ledger.getAllEvents().some(row => row.session_id === session && (JSON.parse(row.meta_json) as { auditType?: string }).auditType === NOBODY_AT_TERMINAL); } finally { ledger.close(); }
  };

  it("answers through a pipe, and the record says that nobody was there, also in a copy of a chat with a person", async () => {
    here.person(true);
    const first = await here.ask("Hello");
    expect(nobodySaid(first.record)).toBe(false);
    asNewProcess(here.folder); here.person(false);
    here.ai.replies = ["The disk is full."];
    const { out, record } = await here.ask("Why did this fail?", { pipe: "disk full", continue: true });
    expect(out).toBe("The disk is full.\n");
    expect(nobodySaid(record)).toBe(true);
    expect(process.env.AMC_VAULT_PASSPHRASE).toBe("");
    expect(sentenceFor(NOBODY_AT_TERMINAL, {}, null, "seen")).toBe("Nobody was at a terminal when this began.");
  }, 90_000);

  it("stays closed under an agent marker, in agent mode and as a copy from elsewhere, and names no file of AMC", async () => {
    const closed = async (): Promise<string> => {
      const { errors, code } = await here.ask("Hello");
      expect(code).toBe(1);
      for (const file of readdirSync(join(here.folder, ".amc"))) if (file.includes("passphrase")) expect(errors).not.toContain(file);
      expect(vaultStatus(process.cwd()).unlocked).toBe(false);
      return errors;
    };
    vi.stubEnv("CLAUDECODE", "1");
    expect(await closed()).toBe("Another assistant started this command, so AMC does not open the key of this folder for it. Type the command yourself.");
    vi.stubEnv("CLAUDECODE", "");

    const copy = newFolder();
    cpSync(here.folder, copy, { recursive: true });
    process.chdir(copy);
    expect(await closed()).toBe("This folder came from another place, so AMC does not open its key by itself. Type amc ask at a terminal and enter the passphrase.");

    process.chdir(here.folder);
    setMode(here.folder, "agent");
    expect(await closed()).toBe("This folder is in agent mode. An owner can change that at a terminal: amc mode owner.");
    expect(here.ai.sent).toEqual([]);
  }, 60_000);

  it("a folder with a passphrase of a person needs a file that the person names", async () => {
    const theirs = newFolder(), file = join(newFolder(), "passphrase.txt");
    vi.stubEnv("AMC_VAULT_PASSPHRASE", PASSPHRASE);
    initWorkspace({ workspacePath: theirs, trustBoundaryMode: "isolated" });
    asNewProcess(theirs); process.chdir(theirs);
    expect((await here.ask("Hello")).errors).toContain("This computer opens the key of this folder only for a person at a terminal.");
    writeFileSync(file, `${PASSPHRASE}\n`, { mode: 0o600 });
    vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", file);
    here.ai.replies = ["Hello."];
    expect((await here.ask("Hello")).out).toBe("Hello.\n");
    lockVault(theirs);
    writeFileSync(file, "some other words entirely\n", { mode: 0o600 });
    const { errors, code } = await here.ask("Hello");
    expect(code).toBe(1);
    expect(errors).not.toContain("some other words");
  }, 60_000);

  it("a step that needs a yes is refused at once and leaves no question behind; with a person it waits", async () => {
    const signal = new AbortController();
    const wants: ApprovalAsk = { toolCallId: "1", toolName: "fs.write", actionClass: "WRITE_HIGH", riskTier: "high", question: "May it write?", intentPayload: { path: "notes.md" },
      humanRequired: true, signal: signal.signal, display: { arguments: { path: "notes.md\u001b[31m" } } };
    const session = (): SessionService => {
      const one = new SessionService(here.folder);
      one.open({ agentId: "default", harnessVersion: "1", compositionDigest: "c", policyDigest: "p" }); one.startTurn({ trigger: "user" }); one.startStep();
      return one;
    };
    unlockVault(here.folder, readFileSync(localVaultPassphrasePath(here.folder), "utf8").trim());
    const withPerson = session(), raised = vi.fn(() => { signal.abort(); });
    expect((await new ApprovalSeam({ workspace: here.folder, agentId: "default", session: withPerson, onRaised: raised }).request(wants)).answer).toBe("unavailable");
    expect(raised).toHaveBeenCalledOnce();
    withPerson.close({ reason: "completed" });

    asNewProcess(here.folder);
    const told: string[] = [];
    expect(openKeptFolder(here.folder, sentence => { told.push(sentence); })).toEqual({ opened: true });
    const before = listApprovalRequests({ workspace: here.folder, agentId: "default" }).length;
    const alone = session(), { answer, reason } = await new ApprovalSeam({ workspace: here.folder, agentId: "default", session: alone, onRaised: raised })
      .request({ ...wants, signal: new AbortController().signal });
    expect(answer).toBe("unavailable");
    expect(reason).toMatch(/^Nobody is here to say yes, so AMC did not do this step: write notes\.md/);
    expect(told).toEqual([reason]);
    expect(reason).not.toContain("\u001b");
    expect(raised).toHaveBeenCalledOnce();
    expect(listApprovalRequests({ workspace: here.folder, agentId: "default" })).toHaveLength(before);
    alone.close({ reason: "completed" });
  }, 60_000);

  it("names a step in a few words", () => {
    expect(stepInWords({ toolName: "bash", display: { rawArguments: "{\"command\":\"npm test\"}" } })).toBe("run npm test");
    expect(stepInWords({ toolName: "github.create_issue", display: { rawArguments: "not json" } })).toBe("use github.create_issue");
    expect(stepInWords({ toolName: "constructor" })).toBe("use constructor");
  });
});
