// Run a task (studio-ui "run" slice): the task's route comes from the task's own fields only, and the result's chips
// open the full notices.
import { describe, expect, test } from "vitest";
import { choiceField, answerSummary, buildAccess, missingToolMessage } from "../../src/console/assets/a4Choices.js";
import { renderTaskScope, taskRouteSteps, renderTaskRoute, answerShown, turnEndingWords, renderTaskRecovery, renderTaskIdentity, renderOutcomeChips, nativeTasksShell, providerLabel, RUN_SUGGESTIONS,
  STAND_IN_NOTICE, CORRECTNESS_NOTICE, submitButtonLabel, renderTaskVerification } from "../../src/console/assets/nativeTasksView.js";
import { nativeEvidenceVerdict } from "../../src/studio/nativeTaskVerdict.js";

const base = { state: "idle", turnEndReason: "complete", approvals: [], history: { status: "authenticated" }, verification: "not-verified" };
const states = (task: unknown, options?: { stale?: boolean }) => taskRouteSteps(task, options).map((step: { state: string }) => step.state);

const readTools = [
  { name: "fs.read", actionClass: "READ_ONLY", paths: ["./workspace/notes/**"] },
  { name: "fs.write", actionClass: "WRITE_LOW", paths: ["./workspace/output/**"] }
].map(tool => ({ ...tool, deniedPaths: [], hosts: [], binaries: [] }));

test("A4 shows only the current signed choices and the exact tools covered by approval", () => {
  const tools = { id: "tools", required: false };
  const ctx = { stage: "assemble", toolScope: { ready: true, tools: readTools }, questions: [tools] };
  const saved = { questionId: "tools", value: ["fs.read"] };
  const picker = choiceField(ctx, tools, saved, "Tools");
  expect(picker).toContain('data-choice-group="tools"');
  expect(picker).toContain("Read files");
  expect(picker).toContain('value="fs.read"');
  expect(picker).toContain('value="fs.write"');
  expect(picker).not.toContain('value="bash"');
  expect(picker).toContain("./workspace/notes/**");
  expect(picker).toContain("WRITE_LOW");
  expect(answerSummary(ctx, saved)).toBe("Read files (fs.read)");
  const changed = choiceField(ctx, tools, { ...saved, value: ["glob"] }, "Tools");
  expect(changed).toContain('value="fs.read"');
  expect(changed).toContain("No longer available");
  expect(changed).toContain("glob");
  expect(missingToolMessage(["job_start"])).toContain("Run a command");
  expect(missingToolMessage("acp_delegate_permission")).toContain("Ask another agent");
  expect(missingToolMessage("acp_delegate_permission\nacp_delegate")).toBe("");
  expect(missingToolMessage(["bash", "job_start"])).toBe("");
  expect(choiceField({ ...ctx, toolScope: null }, tools, null, "Tools")).toContain("Give advice only");
  expect(choiceField({ ...ctx, toolScope: { ready: false, tools: readTools } }, tools, null, "Tools")).not.toContain('value="fs.write"');
});

test("the approval card shows only pinned paths and tells me if access has changed", () => {
  const session = { tools: "workspace", toolNames: ["fs.read"], toolsDigest: "c".repeat(64) };
  const scope = { ready: true, digest: session.toolsDigest, tools: readTools };
  const permitted = buildAccess(session, scope);
  expect(permitted).toContain('Read files<code class="pro"> fs.read</code>');
  expect(permitted).toContain("./workspace/notes/**");
  expect(permitted).not.toMatch(/fs\.write|workspace\/output/);
  const changed = buildAccess(session, { ...scope, digest: "d".repeat(64) });
  expect(changed).toContain("Check access again");
  expect(changed).not.toContain("./workspace/");
  expect(buildAccess({ tools: "none" }, scope)).toContain("It gives advice only and uses no tool.");
  expect(buildAccess({ tools: "workspace" }, scope)).toContain("entire signed tool list");
});

test("a selected read-only task shows no other grants or paths after reopening", () => {
  const task = { ...base, tools: "workspace", toolNames: ["fs.read"], toolsDigest: "a".repeat(64) };
  const config = { scope: { digest: task.toolsDigest, tools: readTools, message: "Signed policy available" } };
  const html = renderTaskScope(config, "workspace", task);
  expect(renderTaskIdentity(task)).toContain("fs.read");
  expect(html).toContain("fs.read");
  expect(html).toContain("./workspace/notes/**");
  expect(html).not.toMatch(/fs\.write|workspace\/output/);
  expect(renderTaskScope(config, "workspace")).toContain("fs.write");
  const drift = renderTaskScope({ scope: { ...config.scope, digest: "b".repeat(64) } }, "workspace", task);
  expect(drift).toContain("differs");
  expect(drift).not.toContain("workspace/notes");
});

describe("submitButtonLabel", () => {
  test("says Awaiting admission only until Studio acknowledges the submission, then that status is loading", () => {
    const idle = { mutation: false, operationAction: null, pending: null, task: null };
    expect(submitButtonLabel(idle)).toBe("Run task");
    expect(submitButtonLabel({ ...idle, task: {} })).toBe("Send follow-up");
    expect(submitButtonLabel({ ...idle, mutation: true, pending: {} })).toBe("Awaiting admission…");
    expect(submitButtonLabel({ ...idle, mutation: true, task: {} })).toBe("Loading status…");
    expect(submitButtonLabel({ ...idle, mutation: true, operationAction: "cancel", task: {} })).toBe("Send follow-up");
  });
});

describe("taskRouteSteps", () => {
  test("no task: you are at the first waypoint", () => {
    expect(states(null)).toEqual(["now", "todo", "todo", "todo"]);
  });

  test("running, finished, verifying and closed move along the route", () => {
    expect(states({ ...base, state: "running", turnEndReason: null })).toEqual(["done", "now", "todo", "todo"]);
    expect(states(base)).toEqual(["done", "done", "now", "todo"]);
    expect(states({ ...base, state: "verifying" })).toEqual(["done", "done", "done", "now"]);
    expect(states({ ...base, state: "closed", verification: "workspace-key-consistency" })).toEqual(["done", "done", "done", "done"]);
  });

  test("pending approvals wait for a person; failed, stopping and a failed check stop", () => {
    const waiting = taskRouteSteps({ ...base, state: "running", approvals: [{}] });
    expect(waiting[1]).toMatchObject({ label: "Needs approval", state: "wait" });
    expect(states({ ...base, state: "failed" })).toEqual(["done", "stop", "todo", "todo"]);
    expect(states({ ...base, state: "cancel-requested" })).toEqual(["done", "stop", "todo", "todo"]);
    expect(states({ ...base, turnEndReason: "error" })).toEqual(["done", "done", "stop", "todo"]);
    expect(taskRouteSteps({ ...base, state: "closed", verification: "failed" })[3]).toEqual({ label: "Check failed", state: "stop" });
  });

  test("a check that failed only for a missing monitor pin waits with the pin step; every other failed check stops", () => {
    const result = nativeEvidenceVerdict({ ok: false, prefixVerified: false, integrityOk: true, scope: "complete-ledger", unfinalizedSessions: [],
      trustRoot: { anchored: false, monitorFingerprint: "f".repeat(64), expectedFingerprint: null, monitorAdmission: { status: "not-pinned" } } });
    const pinStep = result.error as string;
    expect(result).toMatchObject({ verificationReason: "MONITOR_PIN_REQUIRED" });
    expect(pinStep).toMatch(/^NOT PINNED: /);
    expect(taskRouteSteps({ ...base, state: "closed", verification: "failed", verificationReason: "MONITOR_PIN_REQUIRED", error: pinStep })[3])
      .toEqual({ label: "Recorded, not yet verified", state: "wait", hint: pinStep });
    expect(taskRouteSteps({ ...base, state: "closed", verification: "failed", error: pinStep })[3]?.state).toBe("stop");
    expect(taskRouteSteps({ ...base, state: "closed", verification: "failed", verificationReason: "MONITOR_PIN_REQUIRED",
      error: "Use your saved key to check this recording." })[3]?.state).toBe("wait");
    for (const error of ["UNTRUSTED: the trust list does not admit the key.", "Cold native verification refused this evidence.", "NOT EVALUATED: 1 payload(s).", null, "not pinned: lower case is not the server's prefix"]) {
      expect(taskRouteSteps({ ...base, state: "closed", verification: "failed", error })[3], String(error)).toEqual({ label: "Check failed", state: "stop" });
    }
    // Text appended to the verdict (a lease that could not be revoked) is another failure: it stops, in the failure style.
    const withLease = `${pinStep} The runtime's lease could not be revoked (store locked). It lapses within an hour of the runtime's start; fix that, then archive the task to revoke it.`;
    expect(taskRouteSteps({ ...base, state: "closed", verification: "failed", error: withLease })[3]).toEqual({ label: "Check failed", state: "stop" });
    expect(renderTaskVerification({ ...base, agentId: "a", verification: "failed", error: withLease })).toContain("status-bad");
    // The verification panel still shows that error, pin step included, under the failed label.
    expect(renderTaskVerification({ ...base, agentId: "a", verification: "failed", error: withLease })).toContain(`<p>${withLease.replaceAll("'", "&#39;")}</p>`);
    expect(renderTaskIdentity({ ...base, state: "closed", agentId: "a", taskId: "t", verification: "failed", error: withLease })).toContain("status-bad");
    // Once the key is pinned and the check passes, the panel is gone: it is derived from the server's verdict only.
    expect(taskRouteSteps({ ...base, state: "closed", verification: "externally-anchored", error: null })[3]).toMatchObject({ label: "Checked", state: "done" });
    // Task details show the step without the failure style; a real failure keeps it.
    expect(renderTaskIdentity({ ...base, state: "closed", agentId: "a", taskId: "t", verification: "failed", verificationReason: "MONITOR_PIN_REQUIRED", error: pinStep })).not.toContain("status-bad");
    expect(renderTaskIdentity({ ...base, state: "closed", agentId: "a", taskId: "t", verification: "failed", error: "Cold native verification refused this evidence." })).toContain("status-bad");
  });

  test("Checked is done only for a full verification verdict", () => {
    const closed = { ...base, state: "closed" };
    expect(taskRouteSteps(closed)[3]).toMatchObject({ label: "Checked", state: "todo", hint: "Not checked yet" });
    expect(taskRouteSteps({ ...base, state: "released" })[3].state).toBe("todo");
    expect(taskRouteSteps({ ...closed, verification: "externally-anchored" })[3]).toMatchObject({ label: "Checked", state: "done" });
    expect(taskRouteSteps({ ...closed, verification: "anchored-prefix" })[3]).toMatchObject({ label: "Partly checked", state: "done" });
    expect(taskRouteSteps({ ...closed, verification: "something-new" })[3].state).toBe("todo");
  });

  test("Answer is done only when the turn ended normally", () => {
    for (const reason of ["error", "interrupted", "cancelled", "blocked", "max_tokens", "max_steps", "unknown-reason"]) {
      for (const state of ["idle", "closed", "verifying", "released"]) {
        expect(taskRouteSteps({ ...base, state, turnEndReason: reason })[2].state, `${state} after ${reason}`).toBe("stop");
      }
    }
    expect(taskRouteSteps({ ...base, state: "closed", turnEndReason: "error", verification: "workspace-key-consistency" })
      .map(step => step.state)).toEqual(["done", "done", "stop", "done"]);
    expect(answerShown({ ...base, turnEndReason: "cancelled" })).toBe(false);
    expect(answerShown(base)).toBe(true);
  });

  test("an idle task with no turn ending yet is not shown as stopped", () => {
    expect(states({ ...base, turnEndReason: null })).toEqual(["done", "todo", "todo", "todo"]);
  });

  test("unreadable approvals wait for a person instead of showing Working", () => {
    expect(taskRouteSteps({ ...base, state: "running", turnEndReason: null, approvalError: "Could not read." })[1].state).toBe("wait");
  });

  test("an unconfirmed read or unauthenticated history shows nothing as done", () => {
    expect(states({ ...base, state: "closed" }, { stale: true })).toEqual(["todo", "todo", "todo", "todo"]);
    expect(states({ ...base, history: { status: "unavailable" } })).toEqual(["todo", "todo", "todo", "todo"]);
  });

  test("the route is an ordered list with the current step marked", () => {
    const html = renderTaskRoute({ ...base, state: "running", turnEndReason: null });
    expect(html).toMatch(/^<ol class="route run-route"/);
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
  });
});

describe("result chips and the page", () => {
  test("a stand-in answer carries both notices in full; a real model only the correctness one", () => {
    const stub = renderOutcomeChips({ provider: "stub" });
    expect(stub).toContain(STAND_IN_NOTICE.replaceAll("'", "&#39;"));
    expect(stub).toContain(CORRECTNESS_NOTICE);
    expect(stub).toContain("Check the answer");
    expect(renderOutcomeChips({ provider: "openai" })).not.toContain("Stand-in model");
    expect(stub).not.toMatch(/certif|compliant|guarantee|verified/i);
  });

  test("the stand-in model is named as such, ideas only fill the box, and nothing starts open", () => {
    expect(providerLabel("stub")).toMatch(/^Stand-in model/);
    const html = nativeTasksShell("default");
    for (const [, text] of RUN_SUGGESTIONS) expect(html).toContain(`data-run-suggest="${text}"`);
    expect(html).not.toMatch(/<details[^>]*\sopen/);
    expect(html.indexOf('id="nativeTasksTitle"')).toBeLessThan(html.indexOf('id="nativeTaskTranscript"'));
    expect(html.indexOf('id="nativeTaskTranscript"')).toBeLessThan(html.indexOf('id="nativeTaskPrompt"'));
  });

  test("the next step and the recovery line sit outside every closed section", () => {
    const html = nativeTasksShell("default");
    const outside = (id: string) => {
      const at = html.indexOf(`id="${id}"`), before = html.slice(0, at);
      return at > 0 && before.split("<details").length === before.split("</details>").length;
    };
    expect(outside("nativeTaskActionHelp")).toBe(true);
    expect(outside("nativeTaskRecovery")).toBe(true);
    const task = { taskId: "t", agentId: "a", provider: "stub", tools: "none", recovery: { state: "ready", message: "Ready." } };
    expect(renderTaskRecovery(task)).toContain('data-native-recovery-state="ready"');
    expect(renderTaskIdentity(task)).not.toContain("data-native-recovery-state");
  });

  test("a turn ending is said in words, never as a raw code", () => {
    expect(turnEndingWords("complete")).toBe("");
    for (const reason of ["cancelled", "blocked", "max_tokens", "max_steps", "error", "interrupted", "made_up"]) {
      expect(turnEndingWords(reason)).not.toMatch(/·|_|made/);
    }
  });
});

