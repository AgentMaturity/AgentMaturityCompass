import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, test, expect, vi } from "vitest";
import { registerAboutYouCommands } from "../src/cli-about-you-commands.js";
import { chatAtTerminal, linkTerminal, prepareFirstChat, registerAccountCommand } from "../src/cli-account-commands.js";

const io = vi.hoisted(() => ({
  person: vi.fn(),
  users: vi.fn(),
  state: vi.fn(),
  first: vi.fn(),
  revoke: vi.fn(),
  audit: vi.fn(),
  code: vi.fn(),
  open: vi.fn(),
  studio: vi.fn(),
  check: vi.fn(),
  choice: vi.fn(),
  change: vi.fn(),
  forget: vi.fn(),
  remove: vi.fn(),
  ask: vi.fn(),
  close: vi.fn(),
  view: vi.fn(),
  read: vi.fn()
}));
vi.mock("../src/auth/authApi.js", () => ({ listUsers: io.users, listVerifiedUsers: () => ({ users: io.users() }) }));
vi.mock("../src/auth/firstPerson.js", () => ({ ensureFirstPerson: io.first, peopleState: io.state }));
vi.mock("../src/auth/ownerFactor.js", () => ({ factorConfigured: () => true }));
vi.mock("../src/auth/ownerProofCli.js", () => ({ protectCommand: vi.fn() }));
vi.mock("../src/auth/sessionRecords.js", () => ({ countSignIns: () => 2, revokeUserSessions: io.revoke }));
vi.mock("../src/auth/userAudit.js", () => ({ cliActor: () => "operator", recordUserChange: io.audit }));
vi.mock("../src/auth/startCodes.js", () => ({ issueStartCode: io.code, startPerson: () => ({ namedTs: 1 }) }));
vi.mock("../src/cli-trust-pin-command.js", () => ({ trustKeyWithYes: () => true }));
vi.mock("../src/studio/openFromAnother.js", () => ({ openFromAnother: () => [], overSsh: () => true }));
vi.mock("../src/setup/openPrivately.js", () => ({ openPrivately: io.open, verifiedStudio: io.studio }));
vi.mock("../src/studio/startLink.js", () => ({ mayStartHere: () => true }));
vi.mock("../src/studio/regulatedWorkspace.js", () => ({ regulatedWorkspace: () => true }));
vi.mock("../src/studio/listenPolicy.js", () => ({ resolveListenPolicy: () => ({ apiHost: "127.0.0.1" }) }));
vi.mock("../src/vault/operatorContext.js", () => ({ interactiveOperator: () => ({ ok: true }) }));
vi.mock("../src/vault/passphraseStore.js", () => ({ unlockWithRememberedPassphrase: vi.fn() }));
vi.mock("../src/vault/vault.js", () => ({ vaultStatus: () => ({ unlocked: true }) }));
vi.mock("../src/you/aboutYouPerson.js", () => ({ terminalPerson: io.person, assertAboutYouAllowed: io.check }));
vi.mock("../src/you/alwaysText.js", () => ({ changeAlways: (_: unknown, always: unknown) => ({ always }) }));
vi.mock("../src/you/aboutYouChoices.js", () => ({ changeChoices: io.choice }));
vi.mock("../src/you/aboutYouCompanies.js", () => ({
  aiCompanies: () => [
    { name: "Firm", ais: ["firm", "alias"] },
    { name: "Demo", ais: ["stub"] }
  ],
  aiName: (s: string) => s,
  mainAi: (s: string) => s
}));
vi.mock("../src/you/aboutYouLines.js", () => ({
  changeLine: io.change,
  forgetLine: io.forget,
  keptText: (s: string) => s,
  addLines: (_: unknown, lines: object[]) => ({ lines: [{ ...lines[0], number: 9 }] })
}));
vi.mock("../src/you/aboutYouSignals.js", () => ({ workLine: () => "Use Firm" }));
vi.mock("../src/you/aboutYouStore.js", () => ({
  ABOUT_YOU_KINDS: ["answers"],
  aboutYouEverywhere: () => false,
  DAMAGED: "damaged",
  changeAboutYou: (_: string, edit: (one: unknown) => unknown) => edit(io.read()),
  removeAboutYou: io.remove
}));
vi.mock("../src/you/aboutYouView.js", () => ({ aboutYouView: io.view }));
vi.mock("../src/you/ownWay.js", () => ({ changeWay: (_: unknown, way: unknown) => ({ way }) }));
vi.mock("../src/you/remember.js", () => ({ rememberWords: vi.fn(), rememberedSentence: () => "remembered" }));
vi.mock("../src/you/personalFile.js", () => ({ THIS_COMPUTER: "local" }));
vi.mock("node:readline/promises", () => ({ createInterface: () => ({ question: io.ask, close: io.close }) }));
const line = { id: "id", number: 7, text: "I teach", kind: "tools", on: false, from: "you", at: 0 };
const owner = { userId: "pat", username: "Pat", roles: ["OWNER"], status: "ACTIVE" };
const studio = { base: "https://local.example", links: true };
const code = process.exitCode;
let root: string;
const lines: string[] = [];
function tty(stream: NodeJS.ReadStream | NodeJS.WriteStream) {
  const old = Object.getOwnPropertyDescriptor(stream, "isTTY");
  Object.defineProperty(stream, "isTTY", { configurable: true, value: true });
  return () => {
    if (old) Object.defineProperty(stream, "isTTY", old);
    else Reflect.deleteProperty(stream, "isTTY");
  };
}
let restore: (() => void)[];
beforeEach(() => {
  root = mkdtempSync(join(process.env.AMC_HOME!, "account-"));
  restore = [tty(process.stdout), tty(process.stdin)];
  for (const key of ["CI", "GITHUB_ACTIONS", "AMC_STUDIO_DESKTOP", "AMC_HOST_DIR", "AMC_REPL", "AMC_NO_SIGN", "AMC_OPEN_CHAT"])
    vi.stubEnv(key, undefined);
  vi.resetAllMocks();
  lines.length = 0;
  vi.spyOn(process, "cwd").mockReturnValue(root);
  vi.spyOn(console, "log").mockImplementation((text) => {
    lines.push(text);
  });
  vi.spyOn(console, "error").mockImplementation((text) => {
    lines.push(text);
  });
  vi.spyOn(process.stdout, "write").mockImplementation((text) => {
    lines.push(String(text));
    return true;
  });
  io.users.mockReturnValue([owner]);
  io.person.mockReturnValue("pat");
  io.state.mockReturnValue("owner");
  io.studio.mockResolvedValue(studio);
  io.code.mockResolvedValue("fixture");
  io.read.mockReturnValue({ lines: [line], hiddenFrom: ["other"] });
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const stop of restore) stop();
  vi.unstubAllEnvs();
  process.exitCode = code;
});
async function run(...args: string[]) {
  const p = new Command().exitOverride();
  registerAboutYouCommands(p);
  registerAccountCommand(p);
  await p.parseAsync(args, { from: "user" });
  return lines.at(-1)!;
}
test("account sign out requires an identifiable active person and records the selected account", async () => {
  io.users.mockReturnValue([owner, { ...owner, userId: "other" }]);
  io.person.mockReturnValueOnce(null);
  await expect(run("account", "--sign-out")).rejects.toThrow("which account");
  expect(io.revoke).not.toHaveBeenCalled();
  expect(await run("account", "--sign-out")).toContain("2 sign-ins of Pat");
  expect(io.revoke).toHaveBeenCalledWith(root, "pat");
  expect(io.audit).toHaveBeenCalledWith(root, expect.objectContaining({ action: "signed-out", userId: "pat" }));
});
test("a build gets no link and a changed Studio address never receives a start code", async () => {
  vi.stubEnv("CI", "true");
  expect(linkTerminal(root)).toBe(false);
  await prepareFirstChat(root);
  expect(io.first).not.toHaveBeenCalled();
  vi.stubEnv("CI", undefined);
  await prepareFirstChat(root);
  expect(io.first).toHaveBeenCalledWith(root);
  io.studio.mockResolvedValueOnce(studio).mockResolvedValueOnce({ ...studio, base: "https://other.example" });
  await expect(chatAtTerminal(root)).rejects.toThrow("running copy");
  expect(lines.join(" ")).not.toContain("fixture");
});
test("remote account setup prints the owner link without opening a browser", async () => {
  io.state.mockReturnValueOnce("nobody");
  await run("account");
  expect(lines.join(" ")).toContain("/console/login#owner=fixture");
  expect(io.open).not.toHaveBeenCalled();
  await run("account");
  expect(lines.join(" ")).toContain("You are Pat");
  expect(await chatAtTerminal(root)).toBe(true);
  expect(lines.join(" ")).toContain("/console/chat#start=fixture");
});
test("the terminal shows paused lines, excluded companies and choices", async () => {
  io.view.mockReturnValue({
    companies: [{ gets: false, name: "Firm" }],
    lines: [line],
    always: { on: true, text: "Short" },
    way: { name: "Dry", text: "Brief" },
    on: false,
    work: { code: { provider: "firm" } },
    noticed: [{ because: "Often" }],
    reason: null,
    order: [{ provider: "firm", model: "small" }],
    goesAlong: null
  });
  const text = await run("me");
  for (const part of ["I teach (off)", "Short", "Dry", "You paused", "These get no lines: Firm", "Your choice: Use Firm", "Often"])
    expect(text).toContain(part);
  expect(JSON.parse(await run("me", "--json")).on).toBe(false);
});
test("restoring access to personal lines needs a typed yes and keeps other exclusions", async () => {
  await run("me", "company", "alias", "off");
  expect(io.choice).toHaveBeenCalledWith(expect.anything(), { hiddenFrom: { was: ["other"], is: ["other", "firm", "alias"] } });
  io.read.mockReturnValue({ hiddenFrom: ["other", "firm", "alias"] });
  io.ask.mockResolvedValueOnce("no").mockResolvedValue("yes");
  expect(await run("me", "company", "Firm", "on")).toBe("Nothing changed.");
  expect(io.choice).toHaveBeenCalledOnce();
  await run("me", "company", "Firm", "on");
  expect(io.choice).toHaveBeenLastCalledWith(expect.anything(), { hiddenFrom: { was: ["other", "firm", "alias"], is: ["other"] } });
  expect(io.close).toHaveBeenCalledTimes(2);
  expect(await run("me", "company", "Demo", "on")).toContain("does not know");
});
test("line numbers select individual entries and do not imply delete all", async () => {
  expect(await run("me", "add", "Short", "answers")).toContain("line 9: Short answers");
  expect(await run("me", "off", "7")).toContain("Off: I teach");
  expect(io.change).toHaveBeenCalledWith(expect.anything(), "id", { on: false });
  expect(await run("me", "forget", "1")).toContain("no line 1");
  expect(io.forget).not.toHaveBeenCalled();
  await run("me", "forget", "7");
  expect(io.forget).toHaveBeenCalledWith(expect.anything(), "id");
  await run("me", "forget");
  expect(io.remove).not.toHaveBeenCalled();
  io.remove.mockReturnValue({ hiddenFrom: ["firm"] });
  expect(await run("me", "forget", "--all")).toContain("stay switched off");
});
test("pausing and resuming leave the text and the chosen style separate", async () => {
  await run("me", "pause");
  expect(io.choice).toHaveBeenCalledWith(expect.anything(), { on: false });
  await run("me", "on");
  expect(io.choice).toHaveBeenLastCalledWith(expect.anything(), { on: true });
  expect(await run("me", "always", "short", "--off")).toContain("Say one thing");
  expect(await run("me", "way", "Dry", "Facts")).toContain("Kept: Dry");
  await run("me", "always", "Use cm");
  expect(io.check).toHaveBeenCalledTimes(2);
});
