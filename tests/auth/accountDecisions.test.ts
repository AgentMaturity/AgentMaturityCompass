import { beforeEach, expect, test, vi } from "vitest";
import { handleAccountRoute } from "../../src/api/accountRouter.js";
import * as workspaceAis from "../../src/llm/workspaceAis.js";
import type { NativeTaskApiContext } from "../../src/api/nativeTasksRouter.js";
import { ownSignInMs } from "../../src/auth/signInTime.js";
import { lendCli } from "../../src/auth/accountTimes.js";
import { asItCounts, assertEndDay, createUserRecord, endOfDay, needsSecondStep, remainingOwner, type UsersFile } from "../../src/auth/userSchema.js";
import { phoneLinked, secondStepOf } from "../../src/auth/secondStep.js";
import { callRoute } from "../helpers/routeCall.js";
import { installLayer } from "../helpers/managedLayer.js";
import { at, leave, ownHome } from "../settings/home.js";

vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());
const accounts = vi.hoisted(() => ({
  read: vi.fn<() => UsersFile>(), signer: vi.fn(), factor: vi.fn(), code: vi.fn(), revoke: vi.fn(), retire: vi.fn(), forget: vi.fn(), link: vi.fn(),
  password: vi.fn(), set: vi.fn(), give: vi.fn(), record: vi.fn(), audit: vi.fn(), sign: vi.fn(), confirm: vi.fn(), probe: vi.fn()
}));
vi.mock("../../src/auth/authApi.js", () => ({
  listVerifiedUsers: accounts.read, signInRule: () => accounts.read().signIn,
  activeUserRecord: (_: string, id: string) => accounts.read().users.find(user => user.userId === id),
  mutateUsersConfigAsync: (_: string, change: (users: UsersFile) => { result: unknown; config: UsersFile }, options: { assertAuthorized?: () => void }) => {
    const { config, result } = change(accounts.read());
    options.assertAuthorized?.();
    accounts.read.mockReturnValue(config);
    return result;
  },
  setUserPasswordAsync: accounts.set, createPasswordSession: () => ({ token: "session", payload: { expiresTs: Date.now() + 60000 } }),
  respondUsersMutationError: () => false
}));
vi.mock("../../src/auth/browserSignIn.js", () => ({ giveSignIn: accounts.give, seenFrom: () => "browser" }));

vi.mock("../../src/auth/ownerFactor.js", () => ({ factorGeneration: accounts.factor, factorConfigured: accounts.factor, forgetFactor: accounts.forget, checkOwnerCode: accounts.code }));
vi.mock("../../src/auth/passwordFromOwner.js", () => ({ assertOwnerCode: accounts.code, PasswordRefusedError: class extends Error {} }));
vi.mock("../../src/auth/userAudit.js", () => ({ recordUserChange: accounts.record, sessionActor: () => "browser", cliActor: () => "terminal" }));
vi.mock("../../src/auth/sessionRecords.js", async importOriginal => ({ ...await importOriginal<typeof import("../../src/auth/sessionRecords.js")>(), revokeUserSessions: accounts.revoke, endOlderSignIns: accounts.retire }));
vi.mock("../../src/studio/studioPassword.js", () => ({ sessionSigner: accounts.signer, checkStudioPassword: accounts.password, transportRefusal: () => null }));
vi.mock("../../src/studio/studioAudit.js", () => ({ writeStudioAuditEventAsync: accounts.audit }));
vi.mock("../../src/vault/vault.js", () => ({ vaultStatus: () => ({ unlocked: true }) }));
vi.mock("../../src/net/macNetwork.js", () => ({ macNetwork: () => null }));
vi.mock("../../src/net/tryWayOut.js", () => ({ tryWayOut: accounts.probe }));
vi.mock("../../src/pairing/ownNetworks.js", () => ({ ownNetworks: () => [{ cidr: "192.168.7.0/24" }] }));
vi.mock("../../src/studio/studioLifecycle.js", () => ({ assertPortFree: vi.fn() }));
vi.mock("../../src/net/ownerFile.js", () => ({ ownHand: () => undefined, signOwnerFile: accounts.sign }));
vi.mock("../../src/integrations/integrationStore.js", () => ({ loadIntegrationsConfig: () => ({ integrations: { channels: [{ id: "one", type: "slack_webhook", enabled: true },
  { id: "two", type: "webhook", url: "http://alerts.example.org/amc", enabled: true }, { id: "three", type: "webhook", url: "http://localhost:9000/amc", enabled: true }] } }) }));

ownHome();
const ana = createUserRecord({ username: "Ana", roles: ["OWNER"], passwordHash: "fixture" });
const lee = createUserRecord({ username: "Lee", fullName: "Lee Fox", roles: ["VIEWER"], passwordHash: "fixture" });
const send = (name: string, input?: object) => callRoute((p, m, req, res, workspace) =>
  handleAccountRoute(p, m, req, res, { workspace, nativeTasks: {
    principalId: "session:LOCAL_USER:" + ana.userId, owner: { ...ana, confirm: accounts.confirm }, executionAllowed: () => true,
    passwords: { workspace, req: Object.assign(req, { socket: {} }), auth: {}, signingThrottle: { fail: vi.fn() }, linkPhone: accounts.link },
    service: { describeKeys: () => ({ keys: [{ configured: true, id: "openai" }, { configured: false, id: "anthropic" }] }) }
  } as unknown as NativeTaskApiContext }), at.project, input ? "POST" : "GET", "/api/v1/account/" + name, input);
beforeEach(() => {
  vi.clearAllMocks();
  accounts.read.mockReturnValue({ v: 1, updatedTs: 1, users: [ana, lee] });
  accounts.signer.mockReturnValue({ ...ana, sessionToken: "one" });
  accounts.factor.mockReturnValue(false);
  accounts.password.mockReturnValue({ roles: ["VIEWER"] });
});

test("temporary roles count up to the deadline and never include ownership", async () => {
  const untilTs = Date.now() + 86400000, username = "LEE";
  expect((await send("lent", { username, roles: ["OWNER"], untilTs })).json).toMatchObject({ code: "OWNER_NOT_LENT" });
  const input = { username, roles: ["AUDITOR", "AUDITOR"], untilTs, for: "ana" };
  expect((await send("lent", input)).json?.data.lent).toEqual({ roles: ["AUDITOR"], untilTs, for: "Ana" });
  const record = accounts.read().users[1]!;
  expect(asItCounts(record, untilTs - 1).roles).toEqual(["VIEWER", "AUDITOR"]);
  expect(asItCounts(record, untilTs).roles).toEqual(["VIEWER"]);
  expect((await send("lent", { username, end: true })).json?.data.lent).toBeNull();
  await expect(lendCli({ workspace: at.project, username, roles: [], end: false })).rejects.toMatchObject({ code: "DAY_NEEDED" });
});

test("a permanent owner must remain and invalid calendar days are rejected", async () => {
  const endsTs = Date.now() + 3600000;
  expect((await send("ends", { username: "Ana", endsTs })).json).toMatchObject({ code: "OWNER_REMAINS" });
  expect((await send("ends", { username: "Lee", endsTs })).json?.data.endsTs).toBe(endsTs);
  expect(asItCounts(accounts.read().users[1]!, endsTs)).toMatchObject({ ended: true, status: "REVOKED" });
  expect((await send("ends", { username: "Lee", endsTs: null })).json?.data.endsTs).toBeNull();
  expect(() => assertEndDay(1, 1)).toThrow(/year/);
  expect(() => assertEndDay(368 * 86400000, 0)).toThrow(/year/);
  expect(() => endOfDay("2027-02-29")).toThrow(/day/);
  expect(() => endOfDay("tomorrow")).toThrow(/day/);
  expect(new Date(endOfDay("2028-02-29")).getHours()).toBe(23);
  expect(() => createUserRecord({ username: "no spaces", roles: ["VIEWER"], passwordHash: "x" })).toThrow(/spaces/);
  const user = createUserRecord({ username: "Kim", roles: ["OWNER"], passwordHash: "x", endsTs });
  expect(remainingOwner(user)).toBe(false);
  expect(remainingOwner({ ...ana, status: "REVOKED" })).toBe(false);
  expect(needsSecondStep(lee, { secondStep: true })).toBe(true);
});

test("a printed name correction requires an existing name and records both names", async () => {
  const path = "name-for-signatures", input = { username: "Lee", fullName: "Lee Jay", oneTimeCode: "123 456" };
  expect((await send(path, { ...input, username: "Ana" })).status).toBe(409);
  expect((await send(path, { ...input, fullName: "Lee Fox" })).status).toBe(409);
  expect(accounts.code).not.toHaveBeenCalled();
  expect((await send(path, input)).json?.data).toEqual({ username: "Lee", fullName: "Lee Jay" });
  expect(accounts.code.mock.calls[0]?.[2]).toBe("123456");
  expect(accounts.record.mock.calls[0]?.[1]).toMatchObject({ formerName: "Lee Fox", fullName: "Lee Jay" });
});

test("only an owner with a linked phone can require a second step for everybody", async () => {
  expect((await send("sign-in-rules")).json?.data).toEqual({ hours: 8, secondStep: false });
  expect((await send("sign-in-rules", { secondStep: true })).json).toMatchObject({ code: "OWN_PHONE_FIRST" });
  accounts.factor.mockReturnValueOnce("generation");
  expect((await send("sign-in-rules", { hours: 1, secondStep: true })).json?.data).toEqual({ hours: 1, secondStep: true });
  expect(accounts.retire.mock.calls).toEqual([[at.project, 1]]);
  expect(accounts.revoke.mock.calls).toEqual([[at.project, lee.userId]]);
  expect(secondStepOf(at.project, lee)).toBe("unlinked");
  accounts.signer.mockReturnValue(lee);
  expect((await send("sign-in-rules")).status).toBe(403);
});

test("linking and removing a phone retire previous sign-ins", async () => {
  accounts.signer.mockReturnValue({ ...lee, sessionToken: "two" });
  expect((await send("second-step", {})).status).toBe(400);
  expect((await send("second-step", { password: "typed" })).json?.data).toEqual({ check: true });
  expect(accounts.link).toHaveBeenCalledTimes(1);
  const linked = await phoneLinked(at.project, lee);
  expect(secondStepOf(at.project, linked)).toBe("lost");
  accounts.factor.mockReturnValue(true);
  expect(secondStepOf(at.project, linked)).toBe("linked");
  accounts.signer.mockReturnValue(ana);
  expect(secondStepOf(at.project, ana)).toBe("owner");
  expect((await send("second-step/off", { username: "Ana", oneTimeCode: "123456" })).status).toBe(409);
  expect((await send("second-step/off", { username: "Lee", oneTimeCode: "123456" })).status).toBe(200);
  expect(accounts.revoke.mock.calls).toEqual([[at.project, lee.userId], [at.project, lee.userId]]);
  expect(accounts.forget).toHaveBeenCalledOnce();
});

test("a replacement password needs a fresh proof and a different, strong value", async () => {
  accounts.signer.mockReturnValue({ ...lee, sessionToken: "two" });
  const input = { password: "current", newPassword: "a long new passphrase" };
  accounts.password.mockReturnValueOnce({ result: false }).mockReturnValueOnce({ gate: { firstRefusal: true, retryAfterSeconds: 120 } });
  expect((await send("password", input)).status).toBe(403);
  expect((await send("password", input)).status).toBe(429);
  for (const newPassword of ["current", "short"]) expect((await send("password", { ...input, newPassword })).status).toBe(400);
  expect(accounts.set).not.toHaveBeenCalled();
  accounts.set.mockImplementationOnce((_input, opts) => { opts.assertAuthorized(); return lee; });
  expect((await send("password", input)).json?.data).toEqual({ signedIn: true });
  expect(accounts.give).toHaveBeenCalledOnce();
});

test("an owner changing a password needs the linked phone and gets a new sign-in only after verification", async () => {
  const input = { password: "current", newPassword: "a long new passphrase" };
  accounts.password.mockReturnValue({ roles: ["OWNER"] });
  accounts.factor.mockReturnValue(true);
  accounts.code.mockReturnValueOnce(null).mockReturnValueOnce("generation");
  expect((await send("password", input)).json).toMatchObject({ code: "CODE_WRONG" });
  expect(accounts.set).not.toHaveBeenCalled();
  accounts.set.mockResolvedValue(ana);
  expect((await send("password", { ...input, oneTimeCode: "123 456" })).json?.data).toEqual({ signedIn: true });
  expect(accounts.code).toHaveBeenLastCalledWith(expect.objectContaining({ userId: ana.userId }), "123456");
  expect(accounts.give).toHaveBeenCalledOnce();
  accounts.factor.mockReturnValue(false);
  expect((await send("password", { ...input, newPassword: "another long passphrase" })).json?.data).toEqual({ signedIn: false });
  expect(accounts.give).toHaveBeenCalledOnce();
});

test("the network list names host and port of every address elsewhere, and nothing on this computer", async () => {
  const messages = [{ name: "Messages (one)", host: "hooks.slack.com", port: 443 }, { name: "Messages (two)", host: "alerts.example.org", port: 80 }];
  const place = vi.spyOn(workspaceAis, "placeOf");
  const listed = async (baseUrl: string) => {
    place.mockReturnValue({ baseUrl, keyName: "FIRM_AI_API_KEY", own: true });
    const reply = await send("network");
    for (const word of ["api.openai.com", "FIRM_AI_API_KEY", "bonn", "9000"]) expect(reply.body).not.toContain(word);
    return reply.json?.data.addresses;
  };
  expect(await listed("https://firm.example.org:8443/bonn")).toEqual([{ name: "OpenAI", host: "firm.example.org", port: 8443 }, ...messages]);
  expect(await listed("https://firm.example.org/bonn")).toEqual([{ name: "OpenAI", host: "firm.example.org", port: 443 }, ...messages]);
  expect(await listed("http://127.0.0.1:4240/v1")).toEqual(messages);
});

test("opening to another device requires an offered network, a free port and pairing", async () => {
  const path = "network/devices", input = { seen: null, networks: ["192.168.7.0/24"], port: 39781, password: "typed" };
  vi.stubEnv("AMC_STUDIO_DESKTOP", "0");
  expect((await send(path)).json?.data.chosen).toEqual([]);
  for (const networks of [["0.0.0.0/0"], ["192.168.8.0/24"]]) expect((await send(path, { ...input, networks })).status).toBe(400);
  expect((await send(path, { ...input, port: 80 })).status).toBe(400);
  expect(accounts.confirm).not.toHaveBeenCalled();
  expect((await send(path, input)).status).toBe(200);
  expect(accounts.confirm).toHaveBeenCalledOnce();
  expect(accounts.sign.mock.calls[0]?.[0].bytes.toString()).toContain("requirePairing: true");
  expect((await send("network")).body).toContain("hooks.slack.com");
  accounts.probe.mockResolvedValue({ ok: true });
  expect((await send("network/try", { ai: "openai" })).json?.data).toEqual({ ok: true });
});

test.each([168, 720])("an owner saves a sign-in limit of %i hours", async hours => {
  expect((await send("sign-in-rules", { hours })).json?.data).toEqual({ hours, secondStep: false });
  expect((await send("sign-in-rules")).json?.data.hours).toBe(hours);
  expect(accounts.read().signIn?.hours).toBe(hours);
});

test("an owner can choose only listed sign-in times", async () => {
  expect((await send("sign-in-rules", { hours: 169 })).status).toBe(400);
  expect(accounts.read().signIn).toBeUndefined();
});

test("a personal choice of thirty days respects the workspace limit", async () => {
  leave({ "account.sign-in-hours": "720" }, ana.userId);
  expect(ownSignInMs(at.project, ana.userId)).toBe(8 * 3600000);
  await send("sign-in-rules", { hours: 168 });
  expect(ownSignInMs(at.project, ana.userId)).toBe(168 * 3600000);
});

test("an organisation's four hours yield to a shorter workspace rule", async () => {
  installLayer({ person: { startSettings: { "account.sign-in-hours": "4" } } });
  expect(ownSignInMs(at.project, ana.userId)).toBe(4 * 3600000);
  expect((await send("sign-in-rules", { hours: 1 })).json?.data.hours).toBe(1);
  expect(ownSignInMs(at.project, ana.userId)).toBe(3600000);
});
