/** Run two consecutive invitations in the installed preview. Only the generated workspace has an owner session. */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect } from "vitest";
import { listUsers } from "../../src/auth/authApi.js";
import { defaultApprovalPolicy, initApprovalPolicy } from "../../src/approvals/approvalPolicyEngine.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { fixtureSessionCookie } from "../helpers/ownerFactor.js";
import { A4Project, a4Workspace, aspireAnswers } from "./a4Harness.js";
import { packagedStudio } from "./approvedDevice.js";

// Runs in the desktop WKWebView. Return a step number and keep the first passwords inside that view.
const checkInvites = `
  const find = selector => document.querySelector(selector);
  const quick = () => find('.a4-start [data-card="people"]');
  const name = () => quick()?.querySelector('[name="inviteUsername"]');
  const audit = () => quick()?.querySelector('[name="inviteAuditor"]');
  const invite = () => quick()?.querySelector('[data-a4-action="invite-member"]');
  const displayed = person => find('#a4Notice')?.textContent.includes(person + ' is added');
  // The first password stands in a box of its own. Close it like a person who wrote it down.
  const close = person => find('#pop[open] .y-ticket strong')?.textContent === person && (find('#pop .actions [data-act="amc-shut"]').click(), true);
  const wait = async ok => {
    const deadline = Date.now() + 18000;
    while (Date.now() < deadline) {
      if (!find('#app[aria-busy="true"]') && ok()) return true;
      await new Promise(resolve => setTimeout(resolve, 120));
    }
    return false;
  };
  const edit = (field, text) => {
    field.value = text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const reveal = field => {
    for (let p = field.parentElement; p; p = p.parentElement) if (p.tagName === "DETAILS") p.open = true;
  };
  if (!await wait(() => invite() && !invite().disabled)) return 1;
  if (!name() || !audit() || audit().checked) return 2;
  edit(name(), "first-reviewer");
  audit().click();
  if (!audit().checked) return 3;
  // Editing then discarding a specification redraws the page without submitting a change.
  const before = quick();
  const spec = find('[data-card="specification"] [name="spec"]');
  if (!spec) return 4;
  reveal(spec);
  edit(spec, spec.value + " ");
  if (!await wait(() => quick() !== before && find('[data-a4-action="reload"]'))) return 5;
  if (!audit()?.checked || name()?.value !== "first-reviewer") return 6;
  const discard = find('[data-a4-action="reload"]');
  reveal(discard);
  discard.click();
  if (!await wait(() => !find('[data-a4-action="reload"]') && invite() && !invite().disabled)) return 7;
  if (!audit().checked || name().value !== "first-reviewer") return 8;
  invite().click();
  if (!await wait(() => displayed("first-reviewer") && name()?.value === "") || !close("first-reviewer")) return 9;
  if (audit().checked) return 10;
  edit(name(), "second-reviewer");
  invite().click();
  if (!await wait(() => displayed("second-reviewer") && !quick()) || !close("second-reviewer")) return 11;
  return displayed("first-reviewer") ? 0 : 12;
`;

export async function installedInvites(app: string) {
  const { workspace, owner, sessionId } = a4Workspace({ solo: true });
  const ledger = openLedger(workspace);
  try { ledger.sealSession(sessionId); } finally { ledger.close(); }
  const policy = defaultApprovalPolicy();
  const rules = policy.approvalPolicy.actionClasses;
  rules.WRITE_LOW = { ...rules.WRITE_LOW!, requiredApprovals: 2, requireDistinctUsers: true };
  initApprovalPolicy(workspace, policy);
  const project = await A4Project.create(workspace, owner);
  await project.proposeAspire(aspireAnswers({ riskTier: "high", governance: "regulated" }));
  const server = await packagedStudio(app, workspace);
  try {
    const home = process.env.HOME!;
    const binary = join(home, "check-desktop-invites");
    const env = { HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", TMPDIR: home };
    execFileSync("/usr/bin/clang", ["-fobjc-arc", "-framework", "Cocoa", "-framework", "WebKit", "-framework", "Security",
      "-framework", "UniformTypeIdentifiers", "-framework", "UserNotifications", "-framework", "ServiceManagement", "-framework", "Carbon",
      "tests/a4/desktopInvite.m", "-o", binary], { env, timeout: 60_000 });
    const cookie = await fixtureSessionCookie(workspace, server.url, "a4-owner", "p235-owner-password");
    if (!/^amc_session(?:_[0-9a-f]{10})?=/.test(cookie)) throw new Error("The fixture owner cannot start a local session.");
    const url = server.url + "/console/a4Project?project=" + project.projectId + "&stage=aspire";
    execFileSync(binary, [], { input: JSON.stringify({ url, session: cookie.replace(/^amc_session(?:_[0-9a-f]{10})?=/, ""), check: checkInvites }), env, timeout: 110_000 });
    const roles = (username: string) => listUsers(workspace).find(user => user.username === username)?.roles;
    expect(roles("first-reviewer")).toEqual(["APPROVER", "AUDITOR"]);
    expect(roles("second-reviewer")).toEqual(["APPROVER"]);
    expect((await project.get(owner, "/readiness?stage=aspire")).body.data!.nextGate).toMatchObject({ required: 2, eligible: 2 });
  } finally { await server.close(); }
}
