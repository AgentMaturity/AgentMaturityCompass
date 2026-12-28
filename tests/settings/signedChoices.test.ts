import { expect, test, vi } from "vitest";
import { initUsersConfig, listUsers } from "../../src/auth/authApi.js";
import { initApprovalPolicy } from "../../src/approvals/approvalPolicyEngine.js";
import { approvalRequestBindingDigest, type ApprovalRequestRecord } from "../../src/approvals/approvalSchemas.js";
import { handleSignaturesRoute } from "../../src/api/signaturesRouter.js";
import type { NativeTaskApiContext } from "../../src/api/nativeTasksRouter.js";
import { signatureRules } from "../../src/esign/esignPolicyPage.js";
import { writeRuntimeFirewallPolicy } from "../../src/runtime/firewall.js";
import { aisKeeper, resetAis } from "../../src/settings/kept/ais.js";
import { firewallKeeper } from "../../src/settings/kept/firewall.js";
import { callRoute } from "../helpers/routeCall.js";
import { trustFolderForTest } from "../helpers/trustFolder.js";
import { at } from "./home.js";
import { ownWorkspace } from "./workspace.js";

ownWorkspace(workspace => { initUsersConfig({ workspace, username: "asha", password: "correct-horse-battery-staple" }); });

test("only a new, reviewed signature rule costs a password check and changes the digest", async () => {
  const confirm = vi.fn(), owner = { ...listUsers(at.project)[0]!, confirm };
  const send = (body: object, writable = true) => callRoute((path, method, req, res, workspace) =>
    handleSignaturesRoute(path, method, req, res, { workspace, nativeTasks: { owner, executionAllowed: () => writable } as unknown as NativeTaskApiContext }),
    at.project, "POST", "/api/v1/policy/signatures", body);
  const wish = { add: ["validation-package"], meanings: ["review"], expected: null, password: "typed" };
  expect((await send(wish, false)).status).toBe(403);
  expect((await send({})).status).toBe(400);
  expect((await send({ ...wish, meanings: ["other"] })).status).toBe(400);
  expect((await send({ ...wish, add: ["record-digest"] })).status).toBe(400);
  expect(confirm).not.toHaveBeenCalled();
  const saved = await send(wish);
  expect(saved.status, saved.body).toBe(201);
  const rules = signatureRules(at.project);
  expect(rules).toMatchObject({ state: "signed", setOn: "page", digest: expect.any(String) });
  expect(rules.acts.find(act => act.select === "validation-package")).toMatchObject({ needs: true, meanings: ["Review"] });
  expect((await send(wish)).json).toMatchObject({ code: "RULES_CHANGED" });
  expect((await send({ ...wish, expected: rules.digest })).json).toMatchObject({ code: "SIGNATURE_STANDS" });
  expect(confirm).toHaveBeenCalledTimes(1);
  const next = { ...wish, expected: rules.digest, add: ["approval:class:WRITE_LOW"] };
  expect((await send(next)).json).toMatchObject({ code: "NOBODY_COULD_SIGN" });
  expect(confirm).toHaveBeenCalledTimes(1);
  initApprovalPolicy(at.project);
  expect((await send(next)).status).toBe(201);
  expect(signatureRules(at.project).digest).not.toBe(rules.digest);
});

test("a reviewed AI address file cannot overwrite a later change and reset restores the defaults", async () => {
  const first = aisKeeper.open(at.project)!, signing = { note: vi.fn(), checkOwner: vi.fn() };
  const changes = { "web.open-pages": true, "web.closed-sites": ["example.org"], "web.search": "https://search.example.org" };
  expect(first.weaker({ "ai.addresses": { anthropic: "https://ai.example.org FIRM_AI_API_KEY" } })).toEqual(["ai.addresses"]);
  expect(first.weaker({ "ai.agent-keys": { "shop/anthropic": "AGENT_SHOP_ANTHROPIC_API_KEY https://api.anthropic.com" } })).toEqual(["ai.agent-keys"]);
  expect(first.weaker(changes)).toEqual(["web.open-pages", "web.search"]);
  await first.sign(changes, signing);
  expect(() => aisKeeper.open(at.project)).toThrow(/nobody has trusted/);
  trustFolderForTest(at.project);
  const seen = aisKeeper.open(at.project)!;
  expect(seen.digest).toBe(first.after(changes));
  expect(seen.looser()).toContain("web.open-pages");
  expect(seen.weaker({ "web.closed-sites": [] })).toEqual(["web.closed-sites"]);
  await expect(first.sign({ "web.open-pages": false }, signing)).rejects.toThrow(/Somebody changed/);
  expect(signing.note).toHaveBeenCalledTimes(1);
  await resetAis(at.project);
  expect(aisKeeper.open(at.project)?.values).toEqual(first.values);
  vi.stubEnv("AMC_NO_SIGN", "1");
  await expect(resetAis(at.project)).rejects.toThrow(/without signing/);
});

test("the filter refuses reversed thresholds and disabling every check before publication", async () => {
  writeRuntimeFirewallPolicy({ workspace: at.project, mode: "warn" });
  const file = firewallKeeper.open(at.project)!, signing = { note: vi.fn(), checkOwner: vi.fn() };
  const off = { "filter.keys": false, "filter.destroy": false, "filter.personal": false, "filter.injection": false, "filter.long": false };
  await expect(file.sign(off, signing)).rejects.toThrow(/everything pass/);
  await file.sign({ "filter.warn-from": 90 }, signing).then(() => { throw new Error("unexpected publication"); },
    error => { expect(firewallKeeper.refusal(error)).toContain("first number"); });
  expect(signing.note).not.toHaveBeenCalled();
  await file.sign({ "filter.warn-from": 20 }, signing);
  expect(firewallKeeper.open(at.project)?.values["filter.warn-from"]).toBe(20);
  expect(signing.note).toHaveBeenCalledOnce();
});

test("an editor permission holds in the signed folder only until the owner ends it", async () => {
  const { editorNamed, editorPermission, editorPermissions, allowEditor, endEditor, answeredInEditor, editorMayAnswer } = await import("../../src/approvals/editorYes.js");
  initApprovalPolicy(at.project);
  expect(editorNamed("ZED")).toBe("zed");
  expect(editorNamed("unknown")).toBeNull();
  expect(editorPermissions(at.project)).toEqual([]);
  const permission = await allowEditor(at.project, "zed", "asha");
  expect(editorPermission(at.project, "jetbrains")).toBeNull();
  expect(editorPermission(at.project, "zed")).toEqual(permission);
  const request = { effectiveMode: "EXECUTE", actionClass: "WRITE_LOW", toolName: "fs.write",
    rolesAllowed: ["OWNER"], requiredApprovals: 1, requireDistinctUsers: false } as ApprovalRequestRecord;
  const answer = { userId: "asha", editor: { name: "zed", permission: permission.permissionId }, authentication: "self-asserted",
    decision: "APPROVE_EXECUTE", requestDigestSha256: approvalRequestBindingDigest(request) } as const;
  expect(answeredInEditor(at.project, request, answer)).toBe(true);
  expect(answeredInEditor(at.project, request, { ...answer, userId: "another" })).toBe(false);
  expect(answeredInEditor(at.project, { ...request, toolName: "fs.edit" }, answer)).toBe(false);
  expect(editorMayAnswer(at.project, { ...request, requiredApprovals: 2 })).toBe(false);
  expect(editorMayAnswer(at.project, { ...request, actionClass: "WRITE_HIGH" })).toBe(false);
  expect(await endEditor(at.project, permission, "asha")).toBe(true);
  expect(editorPermission(at.project, "zed")).toBeNull();
  expect(answeredInEditor(at.project, request, answer)).toBe(false);
});
