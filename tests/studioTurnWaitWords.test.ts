// Studio's words for a turn that waits on a person, a runtime stopped as unresponsive, and a prompt a hook refused:
// fixed text from codes and typed errors, never a host path or the hook's own words.
import { describe, expect, test } from "vitest";
import { AMCNativeRefusedError, AMCNativeUnresponsiveError } from "../src/sdk/nativeAgentErrors.js";
import { nativeTurnFailure, nativeTurnFailureWords, turnFailureSchema, turnFailureWords, type TurnFailure } from "../src/studio/nativeResidency.js";
import { approvalWaitWords, taskStateLabel } from "../src/console/assets/nativeTasksView.js";

const hookRefusal = (code: string) => new AMCNativeRefusedError(-32603, "the turn did not complete", { reason: "fixed words", failureCodes: [code] });

describe("a turn that waits on a person", () => {
  test("the state says it waits for approval, and the card says who decides and until when", () => {
    expect(taskStateLabel({ state: "running", approvals: [{}] })).toBe("Waiting for approval");
    expect(taskStateLabel({ state: "running", approvals: [] })).toBe("Running");
    const expiresTs = new Date(2026, 10, 26, 3, 12, 24).getTime();
    expect(approvalWaitWords({ rolesAllowed: ["APPROVER", "OWNER"], expiresTs }, null))
      .toBe(`Waiting for approval from an approver or the owner, expires ${new Date(expiresTs).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}.`);
  });

  test("when the runtime's lifetime ends first, the card says so", () => {
    const expiresTs = 2_000_000_000_000, stops = expiresTs - 60_000;
    expect(approvalWaitWords({ rolesAllowed: ["AUDITOR"], expiresTs }, stops)).toBe(`Waiting for approval from an auditor, expires ${new Date(expiresTs).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}.`
      + ` This task's runtime stops at ${new Date(stops).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })} (its one-hour lifetime), which withdraws the request if nobody has decided by then.`);
    expect(approvalWaitWords({ rolesAllowed: [], expiresTs }, expiresTs + 1)).toBe(`Waiting for approval from a reviewer, expires ${new Date(expiresTs).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}.`);
  });
});

describe("turn failures in Studio's words", () => {
  test("a runtime stopped as unresponsive keeps its reason, kept on the descriptor across a restart", () => {
    const failure = nativeTurnFailure(new AMCNativeUnresponsiveError("person-wait", 45_000), 2);
    expect(failure).toEqual({ kind: "unresponsive", revision: 2, during: "person-wait", limitMs: 45_000 });
    expect(turnFailureSchema.parse(failure)).toEqual(failure);
    expect(nativeTurnFailureWords(new AMCNativeUnresponsiveError("person-wait", 45_000))).toBe("The native runtime stopped confirming its wait on a person "
      + "(no notice for 45 seconds), so the client stopped it as unresponsive. Check the signed approval inbox for any request left pending. Refresh status, then resume the task to continue; nothing was retried.");
    // Review M1-4: the words name what Studio withdrew, and a failure kept before that was recorded claims nothing.
    expect(turnFailureWords({ ...failure!, withdrawn: [] } as TurnFailure)).toContain("No approval request was left pending.");
    expect(turnFailureWords({ ...failure!, withdrawn: ["apr_1"] } as TurnFailure)).toContain("Approval request apr_1 was withdrawn.");
    expect(turnFailureWords({ ...failure!, withdrawalUnread: true } as TurnFailure)).toContain("could not be read, so none was withdrawn");
    expect(turnFailureWords(failure!)).not.toContain("withdrawn");
    expect(turnFailureSchema.parse({ ...failure, during: "person-wait-limit", withdrawn: ["apr_1"] })).toMatchObject({ during: "person-wait-limit" });
    expect(nativeTurnFailureWords(new AMCNativeUnresponsiveError("work", 120_000))).toContain("The native turn used its 120-second work limit without finishing (time waiting on a person is not counted)");
  });

  test("a hook refusal is named by its code, for an untrusted hooks file and for a hook that said no", () => {
    expect(nativeTurnFailure(hookRefusal("AMC_PROMPT_HOOK_UNTRUSTED"), 1)).toEqual({ kind: "hook", revision: 1, code: "AMC_PROMPT_HOOK_UNTRUSTED" });
    expect(nativeTurnFailureWords(hookRefusal("AMC_PROMPT_HOOK_UNTRUSTED"))).toBe("The hooks that count in this workspace are not trusted on this machine as they are now, or AMC cannot use them, "
      + "so AMC refused the prompt before it was queued. Nothing was sent to the model. The page Hooks in the console shows the hooks of this workspace and your own for all folders, "
      + "and says what a person has to do. For the hooks of this workspace alone, run amc native-extension hooks inspect in its folder to review them and the files they run, "
      + "then trust them with the amc native-extension hooks trust command it prints.");
    expect(nativeTurnFailureWords(hookRefusal("AMC_PROMPT_HOOK_REFUSED"))).toContain("A prompt hook in this workspace refused the prompt before it was queued.");
    expect(() => turnFailureSchema.parse({ kind: "hook", revision: 1, code: "AMC_SOMETHING_ELSE" })).toThrow();
    // A chat with lines about a person that one of its AIs may not get stops at the same place (docs/ABOUT_YOU.md).
    expect(turnFailureSchema.parse(nativeTurnFailure(hookRefusal("AMC_ABOUT_YOU_REFUSED"), 3))).toEqual({ kind: "hook", revision: 3, code: "AMC_ABOUT_YOU_REFUSED" });
    expect(nativeTurnFailureWords(hookRefusal("AMC_ABOUT_YOU_REFUSED"))).toContain("so AMC sent nothing. Start a new chat.");
    // `/review` in a chat that changed no file (docs/NATIVE_SKILLS.md).
    expect(nativeTurnFailureWords(hookRefusal("AMC_NO_CHANGE_TO_SHOW"))).toContain("There is no change to look at, so AMC asked the AI nothing.");
  });

  test("any other failure keeps the general sentence", () => {
    expect(nativeTurnFailureWords(new Error("/Users/someone/private/path"))).toBe("AMC could not finish this answer. Look on the page Evidence before you send your message again.");
  });
});
