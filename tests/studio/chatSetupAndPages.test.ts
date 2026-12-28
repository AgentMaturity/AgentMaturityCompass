import { expect, test, vi } from "vitest";
import { assertSetupKept, chatSetup, startWithSetup, withSetupWords } from "../../src/studio/chatSetup.js";
import type { NativeTaskStartRequest } from "../../src/studio/nativeTaskTypes.js";
import type { NativeTaskDescriptor } from "../../src/studio/nativeTaskDescriptors.js";
import type { AgentPreset } from "../../src/presets/agentPresets.js";
import { openPage, pageAccess } from "../../src/studio/openPage.js";
import { MovedRefusal } from "../../src/tools/builtin/nativeToolBreadth/governedFetch.js";
import { NativeToolRefusal } from "../../src/tools/builtin/nativeToolBreadth/originPolicy.js";
import { at, ownHome, PERSON } from "../settings/home.js";

const page = vi.hoisted(() => ({ get: vi.fn(), audit: vi.fn(), read: vi.fn(), signed: vi.fn(), web: vi.fn() }));
vi.mock("../../src/presets/agentPresets.js", async original => ({ ...await original<typeof import("../../src/presets/agentPresets.js")>(), readPresets: page.signed }));
vi.mock("../../src/tools/builtin/nativeToolBreadth/governedFetch.js", async original => ({
  ...await original<typeof import("../../src/tools/builtin/nativeToolBreadth/governedFetch.js")>(), governedGet: page.get
}));
vi.mock("../../src/studio/nativeWeb.js", () => ({ isSignedIn: (user: { demo: boolean }) => !user.demo, webRefusal: page.web }));
vi.mock("../../src/llm/workspaceAis.js", async original => ({ ...await original<typeof import("../../src/llm/workspaceAis.js")>(), readAis: page.read }));
vi.mock("../../src/ops/audit.js", () => ({ appendOpsAuditEvent: page.audit }));
vi.mock("../../src/dataflow/tokenVault.js", () => ({ outputDigestFor: (_: string, hash: string) => hash }));

ownHome();
const actor = { pageChat: true, demo: false, principalId: "session:LOCAL_USER:" + PERSON, agentId: "default" } as const;
const preset = { id: "desk", description: "Check files", providerId: "openai", model: "tiny", tools: "workspace",
  toolNames: ["fs.read"], toolsDigest: "a".repeat(64), approvalMode: "plan", effort: "medium", maxSteps: 8, maxTokens: 2048, persona: "List the issues." } as AgentPreset;

test("chat setups restrict tools, effort and usage even when the caller supplies overrides", () => {
  const root = at.project, { name, fingerprint } = chatSetup(preset)!;
  const setup = { name, fingerprint };
  page.signed.mockReturnValue({ ok: true, presets: [preset] });
  const base = { provider: "openai", model: "tiny", setup, tools: "workspace", toolsDigest: preset.toolsDigest } as NativeTaskStartRequest;
  const start = (change: object) => startWithSetup(root, actor, { ...base, ...change });
  expect(start({ settings: { "chat.effort": "low" } })).toMatchObject({
    input: { toolNames: ["fs.read"], maxSteps: 8, maxTokens: 2048, settings: { "chat.effort": "low", "chat.helpers": false } },
    record: { setup, approvalMode: "plan" }
  });
  for (const change of [{ model: "other" }, { tools: "none" }, { toolsDigest: "old" }, { mcp: true }, { toolNames: ["bash"] },
    { maxSteps: 9 }, { maxTokens: 3000 }, { settings: { "chat.effort": "high" } }, { settings: { "chat.helpers": true } }, { detached: true }])
    expect(() => start(change)).toThrow(/set-up|tools/);
  expect(withSetupWords(root, { setup }, "Base")).toBe("Base\n\nList the issues.");
  const parent = base as unknown as NativeTaskDescriptor;
  expect(() => assertSetupKept(root, parent, parent, { newTools: true })).toThrow(/tools/);
  expect(() => assertSetupKept(root, parent, parent, { settings: {} })).toThrow(/stay/);
  expect(() => start({ setup: { ...setup, fingerprint: "old" } })).toThrow(/changed/);
  page.signed.mockReturnValueOnce({ ok: false });
  expect(() => start({})).toThrow(/signed list/);
});

test("managed setups stay out and helpers keep a read-only scope", () => {
  expect(chatSetup({ ...preset, id: "a4-project" })).toBeNull();
  expect(chatSetup({ ...preset, tools: "echo" })).toBeNull();
  const helper = { ...preset, delegate: { enabled: true, scope: ["READ_ONLY"], maxActiveChildren: 2 } } as AgentPreset;
  expect(chatSetup(helper)?.settings).toMatchObject({ "chat.helpers": true, "chat.helpers.may": "read", "chat.helpers.at-once": 2 });
  expect(chatSetup({ ...helper, tools: "none" })).toBeNull();
});

const read = (address: string) => openPage(at.project, actor, { address, most: 1000 });
const address = "https://example.org/start";
const rules = (pages = true) => ({ file: { ais: { pages, search: { never: ["closed.org"] } } } });

test("page access requires sign-in and permission, and refuses local and closed destinations before fetching", async () => {
  page.read.mockReturnValueOnce(rules(false)).mockReturnValue(rules());
  page.web.mockReturnValue(null);
  expect(pageAccess(at.project, { ...actor, demo: true }).available).toBe(false);
  expect(pageAccess(at.project, actor).askOwner).toBe(true);
  for (const url of ["missing", "file:///one", "https://me@example.org/", "https://localhost/", "https://127.0.0.1/", "https://one.closed.org/"])
    await expect(read(url)).rejects.toMatchObject({ code: expect.stringMatching(/^NATIVE_PAGE_(ADDRESS|INSIDE|REFUSED)$/) });
  expect(page.get).not.toHaveBeenCalled();
});

test("a page can redirect within its site, carries an untrusted label and records the destination without its text", async () => {
  page.read.mockReturnValue(rules());
  page.web.mockReturnValue(null);
  page.get.mockRejectedValueOnce(new MovedRefusal("web_fetch", 302, "/end")).mockImplementationOnce(({ recordEgress, url }) => {
    recordEgress({ host: "example.org", port: 443, decision: "allow" });
    return { url, status: 200, contentType: "text/html", body: Buffer.from("<title>A &amp; B</title><p>Local fixture " + "猫".repeat(250) + "</p>") };
  });
  const got = await read(address + "#inside");
  expect(got).toMatchObject({ address: "https://example.org/end", title: "A & B", cut: true });
  expect(got.text).toContain("Local fixture");
  expect(got.text).not.toContain("�");
  expect(page.audit.mock.calls.map(([row]) => row.auditType)).toEqual(["PAGE_ASKED", "PAGE_OPENED"]);
  expect(JSON.stringify(page.audit.mock.calls)).not.toContain("Local fixture");
});

test("network and content failures explain what stopped the read and release the busy slot", async () => {
  page.read.mockReturnValue(rules());
  page.web.mockReturnValue(null);
  for (const [failure, code] of [[new MovedRefusal("web_fetch", 302, "https://other.org/"), "MOVED"], [{ name: "TimeoutError" }, "SLOW"],
    [{ code: "CERT_EXPIRED" }, "CERTIFICATE"], [new NativeToolRefusal("web_fetch", "large", "size"), "SIZE"]] as const) {
    page.get.mockRejectedValueOnce(failure);
    await expect(read(address)).rejects.toMatchObject({ code: "NATIVE_PAGE_" + code });
  }
  for (const [status, contentType, code] of [[404, "text/plain", "ANSWER"], [200, "image/png", "KIND"], [200, "text/plain", "EMPTY"]] as const) {
    page.get.mockResolvedValueOnce({ url: address, status, contentType, body: Buffer.from(" ") });
    await expect(read(address)).rejects.toMatchObject({ code: "NATIVE_PAGE_" + code });
  }
});
