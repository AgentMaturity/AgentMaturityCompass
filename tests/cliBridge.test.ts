import { describe, it, expect, vi } from "vitest";
import * as names from "../src/cli/otherNames.js";
import { validateCliExec as validate } from "../src/studio/cliBridge.js";

// These cases describe the full bridge (the admin token or an OWNER); tests/cliBridgeLeastPrivilege.test.ts covers the restricted caller.
const validateCliExec = (req: Parameters<typeof validate>[0]) => validate(req, "full");

describe("CLI Bridge", () => {
  describe("validateCliExec", () => {
    it("rejects empty command", () => {
      expect(validateCliExec({ command: "amc" })).toBe("the request names no command");
      expect(validateCliExec({ command: "" })).toContain("required");
      expect(validateCliExec({ command: "   " })).toContain("cannot be empty");
    });

    it("rejects missing command", () => {
      expect(validateCliExec({ command: undefined as any })).toContain("required");
    });

    it("rejects shell injection", () => {
      expect(validateCliExec({ command: "status; rm -rf /" })).toContain("disallowed");
      expect(validateCliExec({ command: "status | grep foo" })).toContain("disallowed");
      expect(validateCliExec({ command: "status $(whoami)" })).toContain("disallowed");
      expect(validateCliExec({ command: "status `id`" })).toContain("disallowed");
    });

    it("rejects dangerous commands without confirm", () => {
      expect(validateCliExec({ command: "vault forget" })).toContain("confirm:true");
      expect(validateCliExec({ command: "studio rotate-admin-token" })).toContain("confirm:true");
      expect(validateCliExec({ command: "user protect owner", confirm: true })).toContain("operator terminal");
      expect(validateCliExec({ command: "host user protect", confirm: true })).toContain("operator terminal");
      expect(validateCliExec({ command: "user revoke protect", confirm: true })).toBeNull();
      expect(validateCliExec({ command: "user --agent reviewer protect team", confirm: true })).toContain("operator terminal");
      expect(validateCliExec({ command: "vault rotate-keys" })).toContain("confirm:true");
      expect(validateCliExec({ command: "down" })).toContain("confirm:true");
    });

    it("matches dangerous and interactive commands on the argv that runs, not the raw string", () => {
      for (const command of ["vault  forget", "vault\tforget", '"vault" forget', "'vault' 'forget'", "--json vault forget", "vault --json forget", "amc  vault   forget"]) {
        expect(validateCliExec({ command }), command).toContain("confirm:true");
        expect(validateCliExec({ command, confirm: true }), command).toBeNull();
      }
      expect(validateCliExec({ command: '"quickscore"' })).toContain("cannot run headless");
      expect(validateCliExec({ command: "--json  host   init" })).toContain("cannot run headless");
      expect(validateCliExec({ command: "download-report" })).toBeNull();
      expect(validateCliExec({ command: 'agent-loop run "improve the setup"' })).toBeNull();
      expect(validateCliExec({ command: "--agent default quickscore" })).toContain("cannot run headless");
    });

    it("applies both lists to args too, and refuses an args key that is not an option name", () => {
      expect(validateCliExec({ command: "--no-color", args: { json: "down" } })).toContain("confirm:true");
      // A parent command's option value inside the path does not hide the guarded command Commander runs.
      expect(validateCliExec({ command: "connect --agent a hooks remove" })).toContain("confirm:true");
      expect(validateCliExec({ command: "connect --agent a hooks remove", confirm: true })).toBeNull();
      expect(validateCliExec({ command: "--no-color", args: { json: "quickscore" } })).toContain("cannot run headless");
      expect(validateCliExec({ command: "--json", args: { "--": "down" } })).toContain("not an option name");
      expect(validateCliExec({ command: "status", args: { "": "down" } })).toContain("not an option name");
      expect(validateCliExec({ command: "score", args: { agent: "default", "--tier": "quick" } })).toBeNull();
    });

    it("allows dangerous commands with confirm", () => {
      expect(validateCliExec({ command: "vault forget", confirm: true })).toBeNull();
      expect(validateCliExec({ command: "down", confirm: true })).toBeNull();
    });

    it("rejects interactive commands", () => {
      expect(validateCliExec({ command: "quickscore" })).toContain("cannot run headless");
      expect(validateCliExec({ command: "amc quickscore" })).toContain("cannot run headless");
      expect(validateCliExec({ command: "setup" })).toContain("cannot run headless");
      expect(validateCliExec({ command: "bootstrap" })).toContain("cannot run headless");
    });

    it("leaves amc me to the person at their own terminal", () => {
      for (const request of [{ command: "me" }, { command: "amc me" }, { command: 'me add "Short answers first."' }, { command: "me off 1" }, { command: "me forget --all" },
        { command: '"me"  --json' }, { command: "--agent default me forget 1" }, { command: "--no-color", args: { yes: "me" } }]) {
        expect(validateCliExec({ ...request, confirm: true }), JSON.stringify(request)).toContain("the person at the terminal of this computer");
      }
      expect(validateCliExec({ command: "--agent me status" })).toBeNull();
      expect(validateCliExec({ command: "agent use me" })).toBeNull();
    });

    it("allows normal commands", () => {
      expect(validateCliExec({ command: "amc doctor --json" })).toBeNull();
      expect(validateCliExec({ command: "status" })).toBeNull();
      expect(validateCliExec({ command: "doctor --json" })).toBeNull();
      expect(validateCliExec({ command: "score formal-spec default" })).toBeNull();
      expect(validateCliExec({ command: "assurance run default" })).toBeNull();
      expect(validateCliExec({ command: "evidence list default" })).toBeNull();
    });

    it("never passes the unconfined-shell opt-in through the HTTP bridge (P0-06)", () => {
      // The opt-in belongs to an operator at a terminal or in Studio's own
      // environment; a request (or a forged one, through CSRF) must not carry it.
      const refusal = "--unsafe-unconfined-shell cannot be passed through the Studio API";
      expect(validateCliExec({ command: "agent-loop run list --unsafe-unconfined-shell" })).toContain(refusal);
      expect(validateCliExec({ command: "amc acp --unsafe-unconfined-shell=true" })).toContain(refusal);
      expect(validateCliExec({ command: "agent-loop run list", args: { "unsafe-unconfined-shell": "" } })).toContain(refusal);
      expect(validateCliExec({ command: "agent-loop run list", args: { "--unsafe-unconfined-shell": "true" } })).toContain(refusal);
      expect(validateCliExec({ command: "agent-loop run list", args: { tools: "--unsafe-unconfined-shell" } })).toContain(refusal);
      expect(validateCliExec({ command: "agent-loop run list", args: { tools: "workspace" } })).toBeNull();
    });

    it("rejects overly long commands", () => {
      const long = "a".repeat(2001);
      expect(validateCliExec({ command: long })).toContain("too long");
    });
  });
});

describe("CLI entry (H2)", () => {
  it("runs the running package's own dist/amc.js, not a file of the workspace", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join, resolve } = await import("node:path");
    const { execCliCommand } = await import("../src/studio/cliBridge.js");
    const workspace = mkdtempSync(join(tmpdir(), "amc-clibridge-"));
    try {
      const result = await execCliCommand(workspace, { command: "amc --version", format: "text", timeout: 60_000 }, "full");
      expect(result.stderr).not.toContain(resolve(workspace, "dist/amc.js"));
      expect(result.ok, result.stderr).toBe(true);
      expect(result.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  }, 90_000);
});

it("the page judges amc rules as rules show", () => {
  const calls = vi.spyOn(names, "asAmcCalls");
  try {
    expect(validateCliExec({ command: "amc rules" })).toBeNull();
    expect(calls).toHaveReturnedWith(["rules", "show"]);
  } finally { calls.mockRestore(); }
});
