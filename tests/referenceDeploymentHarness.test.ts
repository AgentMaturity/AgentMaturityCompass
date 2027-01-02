import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { validateQualificationDir } from "../scripts/check-qualification-receipts.mjs";
import { checks as backupChecks, countTurnWrites, recordBackupWindow, refusalReason, retireRestoredOperator, reviewRestoredCopy, verifyRestoredWorkspace } from "../qualification/reference-deployment/checks/backup.mjs";
import { checks as installChecks, keyedState } from "../qualification/reference-deployment/checks/install.mjs";
import { createBackup, takeBackupPair, governedTurn, isPrefix, isRestoredPrefix, probeReport, restoreInPod } from "../qualification/reference-deployment/checks/lib.mjs";
import { checks as rollbackChecks } from "../qualification/reference-deployment/checks/rollback.mjs";
import { checks as upgradeChecks } from "../qualification/reference-deployment/checks/upgrade.mjs";
import { buildReceipt, evaluateResults, loadMatrix, main, MATRIX_DIR, parseArgs, runChecks, targetProblems } from "../scripts/qualify-reference-deployment.mjs";

// The 22 checks P2-06 names, in its order.
const IDS = ["INS-1", "INS-2", "UPG-1", "UPG-2", "RB-1", "RB-2", "BR-1", "BR-2", "BR-3", "CR-1", "CR-2", "CR-3", "CR-4", "CR-5", "CR-6",
  "OV-1", "OV-2", "TS-1", "TS-2", "TS-3", "TS-4", "TS-5"];
const A = `amc-studio@sha256:${"a".repeat(64)}`;
const B = `amc-studio@sha256:${"b".repeat(64)}`;
const ARGS = ["--kube-context", "kind-x", "--release", "amc-rd", "--image-a", A, "--image-b", B];
const AGREED = { schema: "amc.recovery-targets/1", rpoSeconds: 900, rtoSeconds: 1800, backupCadenceSeconds: 900, agreedBy: "Sid",
  agreedOn: "2026-11-01", partner: "P2-03 partner", status: "agreed" };
const matrix = loadMatrix();
const passedAll = () => IDS.map((id) => ({ id, status: "passed" }));

describe("reference deployment operator", () => {
  it("credits only the submitted session's writes during this backup command", () => {
    const source = { turnWrites: [1, 9, 12, 13, 20, 24].map(ts => ({ ts, sessionId: ts === 13 ? "someone-else" : "probe" })) };
    expect(countTurnWrites(source, { started: 10, finished: 19 }, "probe")).toBe(1);
    expect(countTurnWrites(source, { started: 13, finished: 19 }, "probe")).toBe(0);
    expect(countTurnWrites(source, { started: 3, finished: 6 }, "probe")).toBe(0);
    expect(countTurnWrites(source, { started: 1, finished: 24 }, null)).toBe(0);
    expect(countTurnWrites(source, {}, "probe")).toBe(0);
    expect(countTurnWrites(null, { started: 1, finished: 24 }, "probe")).toBe(0);
  });

  it("classifies a corrupt backup separately from other refusals or a broken transfer", () => {
    const failed = (stderr: string) => ({ status: 1, stderr: stderr + "\ncommand terminated with exit code 1" });
    expect(refusalReason(failed("backup verify failed: unable to read issuer"))).toBeNull();
    expect(refusalReason(failed("backup verify failed: backup passphrase required for full verification"))).toBe("passphrase-required");
    expect(refusalReason(failed("backup verify failed: backup bundle extract failed: Error: failed to list backup bundle:\n./manifest.json\ngzip: stdin: invalid compressed data--crc error"))).toBe("corrupt-archive");
    expect(refusalReason(failed("backup verify failed: payload sha mismatch"))).toBe("corrupt-archive");
    const damaged = "backup verify failed: The copy is damaged or incomplete. Try another copy.";
    expect(refusalReason(failed(damaged))).toBe("corrupt-archive");
    expect(refusalReason(failed(damaged + " More information required."))).toBeNull();
    expect(refusalReason({ ...failed(damaged), unavailable: true })).toBeNull();
    expect(refusalReason({ ...failed("backup verify failed: payload sha mismatch"), unavailable: true })).toBeNull();
    expect(refusalReason(failed("restore target /data/amc holds another workspace: its key set is not the backup's"))).toBe("different-workspace");
  });

  it("takes both identifiers from a single verified hook report", () => {
    const probe = JSON.stringify({ kind: "amc.governed-turn-probe/1", status: "verified-prefix", taskId: "abc", sessionId: "session",
      steps: [{ nested: { taskId: "wrong" } }] }, null, 2);
    expect(probeReport(0, 'helm test\n{"sessionId":"someone-else"}\n' + probe + "\nend")).toMatchObject({
      ok: true, taskId: "abc", sessionId: "session" });
    expect(probeReport(0, probe + "\n" + probe).ok).toBe(false);
    expect(probeReport(0, probe.slice(0, -1)).ok).toBe(false);
    expect(probeReport(1, probe).ok).toBe(false);
  });

  it("shows every backup window, stops on an error and never counts time between backups", async () => {
    const windows: unknown[] = [];
    const capture = (index: number) => ({ ok: true, backupId: `b${index}`, started: 10 * index, finished: 10 * index + 3 });
    const sample = () => ({ turnWrites: [8, 11, 26, 31].map(ts => ({ ts, sessionId: ts === 11 ? "other" : "probe" })) });
    const load = Promise.resolve({ ok: true, sessionId: "probe" });
    expect((await recordBackupWindow(capture, sample, windows, load)).backupId).toBe("b3");
    expect(windows).toMatchObject([{ observedWrites: 1, turnWrites: 0 }, { turnWrites: 0 }, { turnWrites: 1 }]);
    expect(await recordBackupWindow(() => ({ ok: false, error: "interrupted" }), sample, windows, load)).toMatchObject({ ok: false });
    expect(windows).toHaveLength(4);
    const empty: unknown[] = [];
    await recordBackupWindow(capture, () => ({ turnWrites: [] }), empty, load);
    expect(empty).toHaveLength(4);
    const late: unknown[] = [];
    const confirmation = new Promise(resolve => setTimeout(() => resolve({ ok: true, sessionId: "probe" }), 15));
    expect((await recordBackupWindow(capture, sample, late, confirmation)).backupId).toBe("b3");
  });

  it("requires a pinned, checked head covering the restored ledger before retiring the operator", () => {
    const pin = "a".repeat(64);
    const head = { status: "matched", checked: true, position: 34 };
    const replies = [ { status: 0, stdout: "not json" }, { status: 0, stdout: JSON.stringify({ ok: false, headAnchor: head }) },
      { status: 1, stdout: JSON.stringify({ ok: true, headAnchor: head }) }, { status: 0, stdout: JSON.stringify({ ok: true }) },
      ...[{ ...head, checked: false }, { ...head, status: "no-mark" }, { ...head, position: 33 }, head]
        .map(headAnchor => ({ status: 0, stdout: JSON.stringify({ ok: true, headAnchor }) })) ];
    const ctx = { run: (_cmd: string, args: string[]) => {
      expect(args.join(" ")).toContain("cd /data/amc && AMC_EXPECTED_MONITOR_FINGERPRINT=" + pin + " amc verify --json --require-head-anchor");
      return replies.shift();
    } };
    for (const ok of [false, false, false, false, false, false, false, true]) {
      expect(verifyRestoredWorkspace(ctx, "recovery", pin, 34).ok).toBe(ok);
    }
    for (const count of [0, -1, NaN, 0.5]) expect(verifyRestoredWorkspace(ctx, "recovery", pin, count).ok).toBe(false);
  });

  it.each(["restore", "warning", "missing", "broken", "unrelated", "short", "unproven", "orphan", "different revision", "different digest", "untrusted", "verify throws", "ok"])(
    "does not change an unverified recovery copy (%s)", (mode) => {
      const pin = "a".repeat(64);
      const username = "amc-probe-" + "3".repeat(24);
      const calls: string[] = [];
      const policy = { revision: 2, sha256: "b".repeat(64), mode: "block" };
      const source = { hashes: ["a", "b", "c"], count: 3 };
      const ledger = { linked: true, integrity: mode === "broken" ? "bad" : "ok", count: 2,
        hashes: ["a", mode === "unrelated" ? "x" : "b"], sessions: ["s1", "s2"] };
      const ctx = { run: (_cmd: string, args: string[]) => {
        const cmd = args.join(" ");
        if (cmd.includes("RESTORE_WARNING")) return { status: 0, stdout: mode === "warning" ? "unexpected" : "" };
        if (cmd.includes("integrity_check")) return { status: mode === "missing" ? 1 : 0, stdout: JSON.stringify(ledger) };
        if (cmd.includes("amc verify")) {
          calls.push("verify");
          if (mode === "verify throws") throw new Error("verifier stopped");
          return { status: 0, stdout: JSON.stringify({ ok: true, headAnchor: { status: "matched", checked: mode !== "unproven", position: mode === "short" ? 1 : 2 } }) };
        }
        if (cmd.includes("amc firewall status")) {
          const revision = mode === "different revision" ? 3 : 2;
          const currentPolicy = { ...policy, revision, enabled: true, integrity: "trusted", sha256: mode === "different digest" ? "c".repeat(64) : policy.sha256 };
          return { status: 0, stdout: JSON.stringify({ mode: "block", policyCommitted: mode !== "orphan", enabled: true, policyRevision: revision,
            integrity: "trusted", trusted: mode !== "untrusted", rollout: { currentPolicy } }) };
        }
        if (cmd.includes("amc user revoke")) { calls.push("revoke"); return { status: 0, stdout: "" }; }
        if (cmd.includes("amc user list")) { calls.push("list"); return { status: 0, stdout: username + " | roles=OPERATOR | status=REVOKED | created=s" }; }
        throw new Error("unexpected operation");
      } };
      const inspect = () => reviewRestoredCopy(ctx, { namespace: "restored", monitor: pin, username, source, policy, status: mode === "restore" ? 1 : 0 });
      if (mode === "verify throws") expect(inspect).toThrow("verifier stopped");
      else expect(inspect().every((row: { ok: boolean }) => row.ok)).toBe(mode === "ok");
      if (mode === "ok") expect(calls).toEqual(["verify", "revoke", "list"]);
      else expect(calls.filter(call => call !== "verify")).toEqual([]);
    }
  );

  it("requires independent confirmation of a revoked probe in the restored workspace", () => {
    const username = "amc-probe-" + "2".repeat(24);
    const calls: string[][] = [];
    const ctx = { run: (_cmd: string, args: string[]) => {
      calls.push(args);
      return { status: 0, stdout: username + " | roles=OPERATOR | status=" + (calls.length > 2 ? "REVOKED" : "ACTIVE") + " | created=s" };
    } };
    expect(retireRestoredOperator(ctx, "other", username)).toBe(false);
    expect(retireRestoredOperator(ctx, "other", username)).toBe(true);
    expect(calls.flat().join(" ")).toMatch(/cd \/data\/amc &&.*user revoke.*user list/);
    expect(retireRestoredOperator(ctx, "other", "owner")).toBe(false);
    expect(calls.length).toBe(4);
  });

  function fixture(mode: "pass" | "helm" | "taken" | "revoke" | "external") {
    const events: string[] = [];
    const password = "synthetic".padEnd(32, "_");
    const run = (cmd: string, args: string[], opts: { input?: string; quiet?: boolean } = {}) => {
      expect(args.join(" ")).not.toContain(password);
      const reply = (stdout = "", status = 0) => ({ stdout, status });
      if (cmd === "helm") {
        events.push("test");
        return reply('{"kind": "amc.governed-turn-probe/1","status": "verified","taskId": "fake"}', mode === "helm" ? 1 : 0);
      }
      if (args.includes("node")) {
        expect(opts.quiet).toBe(true);
        expect(opts.input).toContain("OPERATOR");
        const [action, name] = args.slice(-2);
        events.push(action!);
        return reply(action === "create" ? name + "\n" + password + "\n" : "", action === "revoke" && mode === "revoke" ? 1 : 0);
      }
      if (args.includes("create") && args.includes("-f")) {
        expect(opts.quiet).toBe(true);
        if (JSON.parse(opts.input!).metadata.name === "probe-amc-test-pairing") return reply();
        expect(JSON.parse(opts.input!).metadata.name).toBe("probe-amc-test-operator");
        events.push("attach");
        return reply("", mode === "taken" ? 1 : 0);
      }
      if (args.includes("delete") && args.some(arg => arg.includes("probe-amc-test-operator"))) events.push("detach");
      return reply("Pairing code: 111111");
    };
    return { events, turn: () => governedTurn({ kubeContext: "kind-local", namespace: "lab", release: "probe",
      ephemeralSecrets: mode !== "external", run }) };
  }
  it.each(["pass", "helm"] as const)("revokes its own operator after helm %s", async (mode) => {
    const { turn, events } = fixture(mode);
    expect((await turn()).ok).toBe(mode === "pass");
    expect(events).toEqual(["create", "attach", "test", "detach", "revoke"]);
  });
  it("never overwrites or removes a pre-existing operator secret", async () => {
    const { turn, events } = fixture("taken");
    await expect(turn()).rejects.toThrow(/operator secret/i);
    expect(events).toEqual(["create", "attach", "revoke"]);
  });
  it("cannot pass without confirming revocation", async () => {
    const { turn, events } = fixture("revoke");
    await expect(turn()).rejects.toThrow(/revoke/i);
    expect(events).toContain("detach");
  });
  it("leaves a pre-provisioned operator account alone", async () => {
    const { turn, events } = fixture("external");
    expect((await turn()).ok).toBe(true);
    expect(events).toEqual(["test"]);
  });
});

async function silenced<T>(run: () => Promise<T>): Promise<T> {
  const { error, log } = console;
  console.error = () => {}; console.log = () => {};
  try { return await run(); } finally { console.error = error; console.log = log; }
}

describe("reference deployment matrix", () => {
  it("lists exactly the 22 checks, each with a procedure, pass criteria, an implementation and a runbook naming it", async () => {
    expect(matrix.checks.map((check: { id: string }) => check.id)).toEqual(IDS);
    for (const check of matrix.checks) {
      expect(check.procedure.length, check.id).toBeGreaterThan(10);
      expect(check.passCriteria.length, check.id).toBeGreaterThan(5);
      expect(existsSync(resolve(check.runbook)), check.runbook).toBe(true);
      expect(readFileSync(check.runbook, "utf8"), `${check.runbook} names ${check.id}`).toContain(check.id);
      const module = await import(pathToFileURL(join(MATRIX_DIR, check.module)).href);
      expect(typeof module.checks[check.id], `${check.module} implements ${check.id}`).toBe("function");
    }
  });

  it("ships recovery targets empty: Sid and the partner fill them, nothing is defaulted", () => {
    const shipped = JSON.parse(readFileSync(join(MATRIX_DIR, "targets.json"), "utf8"));
    expect(shipped.rpoSeconds).toBeNull();
    expect(shipped.rtoSeconds).toBeNull();
    expect(targetProblems(shipped)).toEqual(expect.arrayContaining(["rpoSeconds must be a positive integer", "rtoSeconds must be a positive integer"]));
    expect(targetProblems(AGREED)).toEqual([]);
    expect(targetProblems({ ...AGREED, rtoSeconds: 0 })).toContain("rtoSeconds must be a positive integer");
    expect(targetProblems({ ...AGREED, status: "assumed" })).toHaveLength(1);
  });

  // 2026-11-18: the nightly workflow failed (exit 2) only because no target is configured yet. It now ends as a visible
  // "not run" skip in that case; a malformed or half-filled file still fails.
  it("--check-targets says not-configured for the shipped file, configured for agreed targets, and refuses anything else", async () => {
    const dir = mkdtempSync(join(tmpdir(), "amc-rd-targets-"));
    const run = async (argv: string[]) => {
      const { log, error } = console; let out = "";
      console.log = (line: string) => { out += line; }; console.error = () => {};
      try { return { code: await main(argv), out }; } finally { console.log = log; console.error = error; }
    };
    let n = 0;
    const check = (targets: unknown) => {
      const file = join(dir, `t${n += 1}.json`);
      writeFileSync(file, typeof targets === "string" ? targets : JSON.stringify(targets));
      return run(["--check-targets", "--targets", file]);
    };
    try {
      expect(await run(["--check-targets"])).toEqual({ code: 0, out: "not-configured" });
      expect(await check(AGREED)).toEqual({ code: 0, out: "configured" });
      expect((await check({ ...AGREED, status: "unagreed", rpoSeconds: null })).code).toBe(2);
      expect((await check({ ...JSON.parse(readFileSync(join(MATRIX_DIR, "targets.json"), "utf8")), rpoSeconds: 900 })).code).toBe(2);
      expect((await check("{ not json")).code).toBe(2);
      expect((await check({ schema: "something-else" })).code).toBe(2);
    } finally { rmSync(dir, { recursive: true, force: true }); }
    const workflow = readFileSync(".github/workflows/reference-deployment.yml", "utf8");
    expect(workflow).toContain("--check-targets");
    expect(workflow).toContain("if: needs.targets.outputs.state == 'configured'");
    expect(workflow).toContain("Reference deployment not run");
  });
});

describe("receipt verdict", () => {
  it("passes only when every check passed", () => {
    expect(evaluateResults(matrix, passedAll()).pass).toBe(true);
  });

  it("a check that did not run fails the receipt (not_run, missing or unknown status)", () => {
    const notRun = passedAll().map((result) => result.id === "CR-5" ? { ...result, status: "not_run" } : result);
    expect(evaluateResults(matrix, notRun)).toMatchObject({ pass: false, notRun: ["CR-5"] });
    expect(evaluateResults(matrix, passedAll().filter((result) => result.id !== "OV-2"))).toMatchObject({ pass: false, notRun: ["OV-2"] });
    const skipped = passedAll().map((result) => result.id === "TS-1" ? { ...result, status: "skipped" } : result);
    expect(evaluateResults(matrix, skipped)).toMatchObject({ pass: false, failures: ["TS-1"] });
    expect(evaluateResults(matrix, [...passedAll(), { id: "XX-9", status: "passed" }]).pass).toBe(false);
  });

  it("runChecks: a throwing check fails, an unregistered or HA-only check is not run", async () => {
    const registry = new Map([["INS-1", async () => ({ status: "passed" })], ["INS-2", async () => { throw new Error("boom"); }],
      ["UPG-1", async () => ({ status: "ok" })]]);
    const results = await silenced(() => runChecks({ matrix, registry, ctx: { ha: false } }));
    const status = Object.fromEntries(results.map((result: { id: string; status: string }) => [result.id, result.status]));
    expect(status).toMatchObject({ "INS-1": "passed", "INS-2": "failed", "UPG-1": "failed", "CR-5": "not_run", "TS-5": "not_run" });
    expect(results.find((result: { id: string }) => result.id === "CR-5").reason).toMatch(/HA mode/);
  });

  it("--only runs the named checks and records every other one as not run, so a partial rerun never passes", async () => {
    expect(parseArgs([...ARGS, "--out", "x", "--only", "INS-1,BR-1"]).only).toEqual(["INS-1", "BR-1"]);
    expect(() => parseArgs([...ARGS, "--out", "x", "--only", "INS-1,XX-9"])).toThrow(/XX-9/);
    const registry = new Map(IDS.map((id) => [id, async () => ({ status: "passed" })]));
    const results = await silenced(() => runChecks({ matrix, registry, ctx: { ha: true, only: ["INS-1", "BR-1"] } }));
    expect(results.filter((result: { status: string }) => result.status === "passed").map((result: { id: string }) => result.id)).toEqual(["INS-1", "BR-1"]);
    expect(results.find((result: { id: string }) => result.id === "INS-2").reason).toBe("not selected (--only)");
    expect(evaluateResults(matrix, results).pass).toBe(false);
  });

  it("writes a contract receipt that check:qualification accepts, with not-run checks counted as failed", () => {
    const root = mkdtempSync(join(tmpdir(), "amc-p206-receipt-"));
    try {
      const folder = join(root, "2026-10-29-P2-06");
      mkdirSync(join(folder, "checks"), { recursive: true });
      writeFileSync(join(folder, "checks/INS-1.json"), "{}\n");
      writeFileSync(join(folder, "README.md"), "P2-06 harness test receipt\n");
      const results = passedAll().map((result) => result.id.startsWith("TS") ? { ...result, status: "not_run" } : result);
      const receipt = buildReceipt({ matrix, results, date: "2026-10-29", commit: "c".repeat(40), branch: "rtd/w6-p2-06",
        environment: { node: "v22.0.0", pnpm: "10.33.0", os: "linux", arch: "x64" }, notes: "",
        artifacts: [{ path: "checks/INS-1.json", sha256: createHash("sha256").update("{}\n").digest("hex") }] });
      expect(receipt.tests).toEqual({ total: 22, passed: 17, failed: 5, skipped: 0 });
      expect(receipt.notes).toContain("Not run (counted as failed): TS-1, TS-2, TS-3, TS-4, TS-5");
      writeFileSync(join(folder, "receipt.json"), JSON.stringify(receipt));
      expect(validateQualificationDir(root)).toMatchObject({ ok: true, errors: [] });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/**
 * A fake cluster: records every command and stdin, answers 0 with empty output, and fails `helm install` so a check
 * stops right after choosing its image. `kubectl get secret … -o json` returns a Secret with extra credentials.
 */
const controlSample = JSON.stringify([[["checkpoint", "record"], "YW1j"]]);
function fakeCluster(stage: "refused" | "ready" | "busy" | "different" | "warning-failed" | "transfer-failed" | "head" | "clean" | "control" | "control-change" = "refused") {
  const calls: { args: string[]; input: string }[] = [];
  const run = (cmd: string, args: string[], opts: { input?: string | Buffer } = {}) => {
    calls.push({ args: [cmd, ...args], input: opts.input === undefined ? "" : String(opts.input) });
    if (cmd === "kubectl" && args.at(-1) === "capture")
      return { status: 0, stdout: (stage === "control" || (stage === "control-change" && !calls.some(call => call.args.some(word => word.includes("--force")))))
        ? controlSample : "[]", stderr: "", durationMs: 0 };
    if (cmd === "kubectl" && args.includes("foreign") && args.at(-1) === "/data/amc/.amc")
      return { status: 0, stdout: "d".repeat(64), stderr: "", durationMs: 0 };
    if (cmd === "kubectl" && args.some(arg => arg.includes("amc verify --json")))
      return { status: stage === "head" ? 1 : 0, stdout: JSON.stringify({ ok: stage !== "head", headAnchor: {
        checked: true, status: stage === "head" ? "store-shorter" : "matched", position: stage === "head" ? 125 : 1 } }), stderr: "", durationMs: 0 };
    if ((stage === "warning-failed" && args.some(arg => arg.includes("RESTORE_WARNING.txt"))) ||
        (stage === "transfer-failed" && args.some(arg => arg.includes("cat > /tmp/restore.amcbackup"))))
      return { status: 1, stdout: "", stderr: "unavailable", durationMs: 0 };
    if (cmd === "kubectl" && args.some(arg => arg.includes("amc pair create")))
      return { status: 0, stdout: "Pairing code: 123456", stderr: "", durationMs: 0 };
    if (cmd === "helm" && args.includes("test"))
      return { status: 0, stdout: '{"kind": "amc.governed-turn-probe/1", "status": "verified", "taskId": "proof"}', stderr: "", durationMs: 0 };
    if (cmd === "kubectl" && args.includes("rollout") && args.includes("--timeout=120s") && stage !== "ready")
      return { status: 1, stdout: "", stderr: "not ready", durationMs: 0 };
    if (cmd === "kubectl" && args.includes("logs") && stage !== "ready")
      return { status: 0, stdout: "ledger schema version 21 is newer than this AMC", stderr: "", durationMs: 0 };
    if (cmd === "kubectl" && stage === "busy" && args.includes("--for=delete"))
      return { status: 1, stdout: "", stderr: "still writing", durationMs: 0 };
    if (cmd === "kubectl" && args.includes("node") && args.some(arg => arg.includes("PRAGMA integrity_check")))
      return { status: 0, stdout: JSON.stringify({ count: 1, linked: true, integrity: "ok", hashes: [stage === "different" ? "elsewhere" : "seed"] }),
        stderr: "", durationMs: 0 };
    if (cmd === "helm" && args.includes("install")) return { status: 1, stdout: "", stderr: "fake install refused", durationMs: 0 };
    if (cmd === "kubectl" && args.includes("jsonpath={.data.vaultPassphrase}")) return { status: 0, stdout: "cA==", stderr: "", durationMs: 0 };
    if (cmd === "kubectl" && args.includes("secret") && args.includes("json")) return { status: 0, stdout: '{"type":"Opaque","data":{"vaultPassphrase":"cA==","adminPassword":"YQ==","notaryKey":"aw=="}}', stderr: "", durationMs: 0 };
    if (cmd === "kubectl" && args.includes("--input-type=module") && args.at(-2) === "create") {
      return { status: 0, stdout: args.at(-1) + "\n" + "x".repeat(32) + "\n", stderr: "", durationMs: 0 };
    }
    return { status: 0, stdout: "", stderr: "", durationMs: 0 };
  };
  const ctx = { kubeContext: "kind-x", namespace: "default", release: "amc-rd", imageA: A, imageB: B, chartDir: "chart", ephemeralSecrets: true,
    state: {} as Record<string, unknown>, run };
  const installs = () => calls.filter((call) => call.args[0] === "helm" && call.args.includes("install") && !call.args.some((arg) => arg.includes("-ins2-")))
    .map((call) => ({ release: call.args[call.args.indexOf("install") + 1], digest: call.args.find((arg) => arg.startsWith("image.digest="))?.split("=")[1] }));
  const podImages = () => calls.filter((call) => call.input.includes('"kind":"Pod"')).map((call) => JSON.parse(call.input).spec.containers[0].image);
  const podClaims = () => calls.filter((call) => call.input.includes('"kind":"Pod"'))
    .map((call) => JSON.parse(call.input).spec.volumes[0].persistentVolumeClaim.claimName);
  const installArgs = () => calls.filter((call) => call.args[0] === "helm" && call.args.includes("install") && !call.args.some((arg) => arg.includes("-ins2-")))
    .map((call) => call.args);
  return { ctx, installs, installArgs, podImages, podClaims, calls };
}
const digestOf = (ref: string) => ref.split("@")[1];

describe("which image each check qualifies (H1, H2)", () => {
  it("INS-1 installs N, the image under test, on the main release", async () => {
    const cluster = fakeCluster();
    await silenced(() => installChecks["INS-1"](cluster.ctx));
    expect(cluster.installs()).toEqual([{ release: "amc-rd", digest: digestOf(B) }]);
  });

  it("INS-1 switches on the file KeyProvider and ledger encryption; UPG-1 keeps the chart defaults (P2-06 D5)", async () => {
    const keyed = ["keyProvider.provider=file", "ledgerEncryption.enabled=true"];
    const fresh = fakeCluster();
    await silenced(() => installChecks["INS-1"](fresh.ctx));
    expect(fresh.installArgs().flat()).toEqual(expect.arrayContaining(keyed));
    const upgrade = fakeCluster();
    await silenced(() => upgradeChecks["UPG-1"](upgrade.ctx));
    expect(upgrade.installArgs().flat().filter((arg) => /keyProvider|ledgerEncryption/.test(arg))).toEqual([]);
  });

  it("UPG-1 starts from N-1 on its own release", async () => {
    const cluster = fakeCluster();
    await silenced(() => upgradeChecks["UPG-1"](cluster.ctx));
    expect(cluster.installs()).toEqual([{ release: "amc-rd-upg", digest: digestOf(A) }]);
  });

  it("checks the original state claim with the pinned key and leaves Studio stopped for an earlier head", async () => {
    const cluster = fakeCluster("head");
    Object.assign(cluster.ctx.state, { preUpgradeRevision: 2, preUpgradeBackup: { bytes: Buffer.from("b"), auditorPem: "k", monitor: "a".repeat(64) },
      preUpgradeSnapshot: { hashes: ["seed"] } });
    const result = await silenced(() => rollbackChecks["RB-2"](cluster.ctx));
    const commands = cluster.calls.map(call => call.args.join(" ")).join("\n");
    const pod = JSON.parse(cluster.calls.find(call => call.input.includes('"kind":"Pod"'))!.input);
    expect(pod.spec.volumes.some((item: { persistentVolumeClaim?: { claimName: string } }) =>
      item.persistentVolumeClaim?.claimName === "amc-rd-upg-amc-state")).toBe(true);
    expect(pod.spec.containers[0].volumeMounts[0].mountPath).toBe("/data");
    expect(commands).toContain("--to /data/amc --pubkey");
    expect(commands).toMatch(/cd \/data\/amc .*AMC_EXPECTED_MONITOR_FINGERPRINT=a{64} amc verify --json/);
    expect(commands).not.toMatch(/--replicas=1|accept-head|mv \.amc/);
    expect(result).toMatchObject({ status: "failed", criteria: expect.arrayContaining([
      expect.objectContaining({ ok: false, detail: expect.objectContaining({ head: "store-shorter", position: 125 }) })
    ]) });
  });

  it("allows the first scheduled refresh to start before taking the comparison copy", async () => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout"] });
    try {
      const cluster = fakeCluster();
      Object.assign(cluster.ctx.state, { studioReadyAt: performance.now() });
      await vi.advanceTimersByTimeAsync(49_000);
      const check = backupChecks["BR-1"](cluster.ctx);
      await vi.advanceTimersByTimeAsync(30_999);
      expect(cluster.calls).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect((await check).status).toBe("not_run");
      expect(cluster.calls.length).toBeGreaterThan(0);
    } finally { vi.useRealTimers(); }
  });

  it("reports a bounded backup refusal without preserving filenames, raw diagnostic text or the kubectl footer", () => {
    const run = (message: string) => {
      let quiet = false;
      const ctx = { run: (_tool: string, _args: string[], options: { quiet?: boolean }) => {
        quiet = !!options?.quiet;
        return { status: 1, stdout: "", stderr: message + "\ncommand terminated with exit code 1\n" };
      } };
      const result = createBackup(ctx, "test", "a".repeat(64));
      return { ...result, quiet };
    };
    expect(run("backup inputs changed while preparing. A selected file was added.")).toEqual({
      ok: false, error: "backup inputs changed while preparing. A selected file was added.", quiet: true
    });
    expect(run("private/path/record\nbackup inputs changed while preparing. Private detail")).toEqual({
      ok: false, error: "backup inputs changed while preparing", quiet: true
    });
    expect(run("private/path/record")).toEqual({ ok: false, error: "backup create failed", quiet: true });
  });

  it("an empty archive cannot qualify a signed control transfer", async () => {
    const cluster = fakeCluster();
    const result = await silenced(() => backupChecks["BR-1"](cluster.ctx));
    expect(result.status).toBe("not_run");
    expect(cluster.calls.some(call => call.args.join(" ").includes("amc backup create"))).toBe(false);
  });

  it("BR restore pods run N", async () => {
    const cluster = fakeCluster();
    cluster.ctx.state.loadBackup = { bytes: Buffer.from("backup"), auditorPem: "-----BEGIN PUBLIC KEY-----\n" };
    await silenced(() => backupChecks["BR-3"](cluster.ctx));
    expect(cluster.podImages()).toEqual([B]);
    const secret = JSON.parse(cluster.calls.find(call => call.input.includes('"kind":"Secret"'))!.input);
    expect(secret.data).toEqual({ vaultPassphrase: "cA==" });
    expect(cluster.podClaims()).toEqual(["restore"]);
    const pod = JSON.parse(cluster.calls.find(call => call.input.includes('"kind":"Pod"'))!.input);
    expect(pod.spec.volumes).toContainEqual({ name: "state", persistentVolumeClaim: { claimName: "restore-state" } });
  });

  it.each(["control", "control-change"] as const)("checks the other tenant and its separate controls (%s)", async stage => {
    const cluster = fakeCluster(stage);
    cluster.ctx.state.loadBackup = { bytes: Buffer.from("backup"), auditorPem: "k", monitor: "a".repeat(64),
      controls: { bytes: Buffer.from(controlSample), digest: createHash("sha256").update(controlSample).digest("hex"), count: 1 } };
    const result = await silenced(() => backupChecks["BR-3"](cluster.ctx));
    expect(result).toMatchObject({ criteria: expect.arrayContaining([
      expect.objectContaining({ detail: expect.objectContaining({ controlsChanged: stage === "control-change" }) })
    ]) });
    const pods = cluster.calls.filter(call => call.input.includes('"kind":"Pod"')).map(call => JSON.parse(call.input));
    expect(pods[1]?.metadata.name).toBe("foreign");
    expect(pods[1].spec.volumes[0]).toEqual({ name: "data", emptyDir: {} });
    const forced = cluster.calls.find(call => call.args.some(a => a.includes("--force")))!;
    expect(forced.args).toContain("foreign");
    expect(forced.args.join(" ")).toContain("--to /data/amc --pubkey");
  });

  it("does not count a failed tenant setup or transport failure as a restore refusal", async () => {
    const cluster = fakeCluster("transfer-failed");
    cluster.ctx.state.loadBackup = { bytes: Buffer.from("backup"), auditorPem: "k", monitor: "a".repeat(64) };
    const result = await silenced(() => backupChecks["BR-3"](cluster.ctx));
    expect(result.status).toBe("failed");
    expect("criteria" in result && result.criteria.every((row: { ok: boolean }) => !row.ok)).toBe(true);
  });

  it("RB-2 restores with N-1 on the upgrade release, by design", async () => {
    const cluster = fakeCluster();
    Object.assign(cluster.ctx.state, { preUpgradeRevision: 2, preUpgradeBackup: { bytes: Buffer.from("b"), auditorPem: "k" } });
    await silenced(() => rollbackChecks["RB-2"](cluster.ctx));
    expect(cluster.podImages()).toEqual([A]);
    expect(cluster.podClaims()).toEqual(["amc-rd-upg-amc"]);
  });

  it("starts consecutive measured captures before copying files and keeps the gap outside both windows", () => {
    const calls: string[] = [];
    const ctx = { run: (_cmd: string, args: string[]) => {
      const line = args.at(-1)!;
      calls.push(line);
      if (line.includes("amc backup create")) return { status: 0, stdout: "started=10\nbackupId=one\nfinished=22\nstarted=24\nbackupId=two\nfinished=34\n" };
      if (line.includes("auditor_ed25519.pub")) return { status: 0, stdout: "-----BEGIN PUBLIC KEY-----" };
      return { status: 0, stdout: Buffer.from(line) };
    } };
    const pair = takeBackupPair(ctx, "a".repeat(64), 1).map(result => {
      if ("error" in result) throw new Error(result.error);
      return result;
    });
    expect(calls[0]?.match(/amc backup create/g)).toHaveLength(2);
    expect(calls.filter(line => line.includes("amc backup create"))).toHaveLength(1);
    expect(pair).toMatchObject([{ backupId: "one", started: 10, finished: 22 }, { backupId: "two", started: 24, finished: 34 }]);
    expect(pair[0].sha256).not.toEqual(pair[1].sha256);
    const writes = { turnWrites: [23, 25].map(ts => ({ ts, sessionId: "task" })) };
    expect(pair.map(row => countTurnWrites(writes, row, "task"))).toEqual([0, 1]);
    const broken = { run: () => ({ status: 0, stdout: "started=1\nfinished=2\nstarted=2\n" }) };
    expect(takeBackupPair(broken, "a".repeat(64), 1)).toMatchObject([{ ok: false }]);
  });

  it("runs the current backup CLI with an initialized operator and the independently pinned monitor", () => {
    const cluster = fakeCluster();
    const monitor = "a".repeat(64);
    createBackup(cluster.ctx, "test", monitor, 1040);
    const backup = { bytes: Buffer.from("test"), auditorPem: "k", monitor };
    restoreInPod(cluster.ctx, { pod: "restore", backup, target: "/data/amc" });
    const commands = cluster.calls.map(call => call.args.join(" ")).join("\n");
    expect(commands).toContain("amc backup create --workspace /data/amc");
    expect(commands).toMatch(/studio-native-tasks[\s\S]*1040[\s\S]*echo started=[\s\S]*amc backup create/);
    expect(commands).toMatch(/amc backup restore [^\n]+--workspace \/data\/\.p206-operator --to \/data\/amc/);
    expect(commands).toContain("AMC_EXPECTED_MONITOR_FINGERPRINT=" + monitor);
  });

  it("keeps recovery resources by default without requiring --keep", () => {
    expect(parseArgs([...ARGS, "--out", "receipt"]).keep).toBe(true);
    expect(parseArgs([...ARGS, "--keep", "--out", "receipt"]).keep).toBe(true);
  });

  it.each(["ready", "busy", "different", "warning-failed", "transfer-failed", "clean"] as const)("RB-2 preserves the migrated ledger when the fixture is %s", async (stage) => {
    const cluster = fakeCluster(stage);
    Object.assign(cluster.ctx.state, { preUpgradeRevision: 2, preUpgradeBackup: { bytes: Buffer.from("b"), auditorPem: "k", monitor: "a".repeat(64) },
      preUpgradeSnapshot: { hashes: ["seed"] } });
    const result = await silenced(() => rollbackChecks["RB-2"](cluster.ctx));
    const commands = cluster.calls.map(call => call.args.join(" ")).join("\n");
    expect(commands).not.toContain("rm -rf .amc");
    if (stage === "clean") {
      expect(commands).toMatch(/mv \.amc \.p206-migrated[\s\S]*--replicas=1[\s\S]*helm .* test /);
      expect(result.status).toBe("passed");
    } else {
      expect(result.status).toBe("failed");
      expect(commands).not.toContain("mv .amc");
    }
    if (stage === "ready" || stage === "busy") expect(cluster.podImages()).toEqual([]);
  });
});

describe("INS-1 KeyProvider and ledger encryption criterion (P2-06 D5)", () => {
  const answer = (state: object | null, status = 0) => keyedState({ ...fakeCluster().ctx,
    run: () => ({ status, stdout: state === null ? "not json" : JSON.stringify(state), stderr: "", durationMs: 0 }) });
  const on = { ledgerEncryptionEnabled: true, wrapProvider: "file", encryptedRows: 3, plaintextRows: 0 };
  it("holds only when the workspace's signed policy, data key and rows all say so", () => {
    expect(answer(on).on).toBe(true);
    expect(answer({ ...on, ledgerEncryptionEnabled: false }).on).toBe(false);
    expect(answer({ ...on, wrapProvider: "aws-kms" }).on).toBe(false);
    expect(answer({ ...on, encryptedRows: 0 }).on).toBe(false);
    expect(answer({ ...on, plaintextRows: 1 }).on).toBe(false);
    expect(answer(on, 1).on).toBe(false);
    expect(answer(null).on).toBe(false);
  });
});

describe("chain comparisons", () => {
  const chain = (hashes: string[], sessions = hashes.map(() => "s1")) => ({ hashes, sessions });
  it("isPrefix: byte-identical leading event hashes only", () => {
    expect(isPrefix(chain(["a", "b"]), chain(["a", "b", "c"]))).toBe(true);
    expect(isPrefix(chain(["a", "x"]), chain(["a", "b", "c"]))).toBe(false);
    expect(isPrefix(chain(["a", "b", "c"]), chain(["a", "b"]))).toBe(false);
  });

  it("isRestoredPrefix allows only the restore's own trailing audit rows beyond the shared prefix", () => {
    const source = chain(["a", "b", "c"]);
    expect(isRestoredPrefix(chain(["a", "b", "r"], ["s1", "s1", "ops-backup_restored-1-x"]), source)).toBe(true);
    expect(isRestoredPrefix(chain(["a", "b", "f"], ["s1", "s1", "gateway-session"]), source)).toBe(false);
    expect(isRestoredPrefix(chain(["z"], ["ops-backup_restored-1-x"]), source)).toBe(false);
  });
});

describe("harness command line", () => {
  it("usage errors exit 2: missing flags, tag-only images, bad release names", async () => {
    expect(() => parseArgs(ARGS.slice(0, 6))).toThrow(/--image-b is required/);
    expect(() => parseArgs([...ARGS.slice(0, 5), "amc-studio:latest", "--image-b", B, "--out", "x"])).toThrow(/sha256/);
    expect(() => parseArgs([...ARGS.slice(0, 2), "--release", "Bad_Name", ...ARGS.slice(4), "--out", "x"])).toThrow(/DNS label/);
    expect(await silenced(() => main(["--release"]))).toBe(2);
  });

  it("empty targets.json values exit 2 before any cluster call", async () => {
    const out = join(mkdtempSync(join(tmpdir(), "amc-p206-out-")), "run");
    expect(await silenced(() => main([...ARGS, "--out", out]))).toBe(2);
    expect(existsSync(out)).toBe(false);
  });

  it("a missing helm or kubectl exits 2", async () => {
    const dir = mkdtempSync(join(tmpdir(), "amc-p206-tools-"));
    const targets = join(dir, "targets.json");
    writeFileSync(targets, JSON.stringify(AGREED));
    const path = process.env.PATH;
    process.env.PATH = join(dir, "empty-bin");
    try {
      expect(await silenced(() => main([...ARGS, "--out", join(dir, "run"), "--targets", targets]))).toBe(2);
    } finally {
      process.env.PATH = path;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
