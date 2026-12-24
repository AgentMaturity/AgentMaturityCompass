import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test } from "vitest";
import { desktopFile } from "../scripts/desktop/files.mjs";

// The macOS app's own-workspace path (launch-studio.sh workspace), run against stubs: a Keychain kept in files by a fake
// security(1), an amc that records what it got, and a console that answers POST /auth/login.

// Six tests open a folder of the person. Only the Mac app does that (own-folder.sh), with the tools of macOS.
const appSource = resolve("scripts/desktop/StudioApp.m");
const dirs: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((done) => server.close(done));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function launcher(resources: string): string {
  writeFileSync(join(resources, "amc.tgz"), "packaged amc");
  const digest = createHash("sha256").update("packaged amc").digest("hex");
  const path = join(resources, "launch-studio.sh");
  writeFileSync(path, desktopFile("launch-studio.sh", { STUDIO_OS: "mac", PACKAGE_NAME: "amc.tgz", PACKAGE_SHA256: digest, NODE_MIN_MAJOR: 20 }));
  return path;
}

/** A console that signs in `sid` with the password the Keychain stub holds for amc-console, and counts sign-ins. */
async function consoleServer(passwordFor: () => string): Promise<{ port: number; logins: string[] }> {
  const logins: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; }).on("end", () => {
      const { username, password } = JSON.parse(body || "{}") as { username?: string; password?: string };
      logins.push(String(username));
      if (req.url !== "/auth/login" || req.method !== "POST" || password !== passwordFor()) { res.writeHead(401).end(); return; }
      res.writeHead(200, { "set-cookie": "amc_session=session-token-0123456789abcdef; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800" }).end("{}");
    });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { port: (server.address() as { port: number }).port, logins };
}

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), "amc-app-own-"));
  dirs.push(dir);
  const resources = join(dir, "Resources");
  const stubs = join(dir, "stubs");
  const keychain = join(dir, "keychain");
  const calls = join(dir, "calls.log");
  const support = join(dir, "support");
  for (const path of [resources, stubs, keychain]) mkdirSync(path);
  // security(1): -i reads "add-generic-password -U -a ACCOUNT -s SERVICE -w SECRET" on stdin; find prints the secret.
  writeFileSync(join(stubs, "security"), `#!/bin/sh
echo "security $*" >>"${calls}"
if [ "$1" = -i ]; then
  read -r cmd u a account s service w secret
  if [ "$u" = "-a" ]; then
    secret=$w
    service=$s
    account=$a
    [ ! -f "${keychain}/$service.$account" ] || exit 45
  fi
  printf '%s' "$secret" > "${keychain}/$service.$account"
  exit 0
fi
[ "$1" = find-generic-password ] && [ -f "${keychain}/$5.$3" ] && { cat "${keychain}/$5.$3"; echo; exit 0; }
exit 44
`, { mode: 0o755 });
  writeFileSync(join(stubs, "npm"), `#!/bin/sh
mkdir -p "$3/node_modules/.bin"
cp "${stubs}/amc-stub" "$3/node_modules/.bin/amc"
`, { mode: 0o755 });
  // amc up writes the state Studio writes, with the console port; user init records the password it read from its file.
  writeFileSync(join(stubs, "amc-stub"), `#!/bin/sh
vault=unset
[ -z "$AMC_VAULT_PASSPHRASE" ] || vault=set
echo "amc $* vault=$vault" >>"${calls}"
[ -z "$AMC_APP_FOLDER" ] || echo "tool $(command -v only-in-my-shell) in $(pwd -P)" >>"${calls}"
if [ "$1" = up ] && [ -n "$UP_FAILS" ]; then echo "$UP_FAILS" >&2; exit 1; fi
if [ "$1" = up ] && ! grep -q terminal .amc/studio/state.json 2>/dev/null; then mkdir -p .amc/studio; printf '{"pid":%s,"apiPort":%s}' "\${CONSOLE_PID:-1}" "$CONSOLE_PORT" > .amc/studio/state.json; fi
[ "$1" != up ] || [ -z "$AMC_APP_FOLDER" ] || echo made > made-by-an-agent.txt
if [ "$1" = down ] && ! grep -q "\"pid\":${process.pid}," .amc/studio/state.json; then kill "$(sed 's/.*"pid":\\([0-9]*\\).*/\\1/' .amc/studio/state.json)"; rm .amc/studio/state.json; fi
if [ "$1 $2" = "user init" ]; then printf '%s' "$(cat "$6")" > "${dir}/user-init-password"; mkdir -p .amc; echo users > .amc/users.yaml; fi
if [ "$1 $2" = "user password" ]; then printf '%s' "$(cat "$5")" > "${dir}/server-password"; fi
exit 0
`, { mode: 0o755 });
  // The console of a test stands in this process. In a folder of the person AMC looks who holds its port.
  writeFileSync(join(stubs, "ps"), `#!/bin/sh
for last; do :; done
[ "$last" = "$CONSOLE_PID" ] || exec /bin/ps "$@"
echo "node amc _studio-daemon --workspace $AMC_APP_FOLDER"
`, { mode: 0o755 });
  // The separate packaged helper normally checks signed users and the listener.
  writeFileSync(join(resources, "startLink.mjs"), `
import {readFileSync,writeFileSync} from "node:fs";
import {randomBytes} from "node:crypto";
const file = ".amc/users.yaml";
const action = process.argv[2];
if (action === "first") writeFileSync(file,"first",{flag:"wx"});
else if (action === "state") process.stdout.write(readFileSync(file,"utf8")==="first"?"first":"owner");
else if (action === "chat") process.stdout.write(randomBytes(24).toString("base64url"));
else if (action === "login") await import(${JSON.stringify(pathToFileURL(resolve("scripts/desktop/startLink.mjs")).href)});
else if (action !== "verify") process.exit(1);
`);
  copyFileSync(resolve("scripts/desktop/own-folder.sh"), join(resources, "own-folder.sh"));
  const script = launcher(resources);
  const run = (mode: string, env: Record<string, string> = {}, path = `${stubs}:${dirname(process.execPath)}:/usr/bin:/bin`) =>
    new Promise<{ status: number | null; lines: string[] }>((done) => {
    let out = "";
    const child = spawn("/bin/sh", [script, mode], {
      env: { HOME: join(dir, "home"), PATH: path, AMC_STUDIO_SUPPORT_DIR: support, ...env },
      stdio: ["ignore", "pipe", "ignore"]
    });
    child.stdout.on("data", (chunk) => { out += String(chunk); });
    child.on("close", (status) => done({ status, lines: out.trim().split("\n") }));
  });
  const secret = (service: string, folder?: string) => readFileSync(join(keychain, `${service}.${workspaceKey(folder)}`), "utf8");
  // The remembered-passphrase store's account (src/vault/passphraseStore.ts): sha256 of the resolved workspace path.
  const workspaceKey = (folder = join(support, "workspace")) => createHash("sha256").update(realpathSync(folder)).digest("hex").slice(0, 32);
  return { dir, resources, support, calls, run, secret, workspaceKey };
}

test.skipIf(process.platform === "win32")("first launch opens a limited chat and only account creates and signs in the owner", async () => {
  const box = sandbox();
  const server = await consoleServer(() => box.secret("amc-console"));
  const first = await box.run("workspace", { CONSOLE_PORT: String(server.port) });
  expect(first.status).toBe(0);
  const code = first.lines.at(-1)?.split("#start=")[1];
  expect(!!code && /^[a-zA-Z0-9_-]{32}$/.test(code)).toBe(true);
  expect(first.lines.slice(0, -1)).toEqual([
    expect.stringMatching(/^AMC_PACKAGE_DIGEST=[0-9a-f]{64}$/),
    expect.stringMatching(/^AMC_NODE=Node\.js v\d+\.\d+\.\d+ \(\/.+\/node\)$/),
    "AMC_STATUS=Installing AMC (first launch only). This takes a minute or two.",
    "AMC_STATUS=Making your workspace",
    "AMC_STATUS=Starting the record book",
    "AMC_STARTED=1",
    "AMC_TITLE=My workspace"
  ]);
  expect(first.lines.at(-1)?.split("#")[0]).toBe(`AMC_STUDIO_URL=http://127.0.0.1:${server.port}/console/chat`);
  expect(server.logins).toHaveLength(0);
  expect(existsSync(join(box.support, "console-user"))).toBe(false);
  const again = await box.run("workspace", { CONSOLE_PORT: String(server.port) });
  expect(again.status).toBe(0);
  expect(again.lines.at(-1)?.split("#start=")[1] !== code).toBe(true);
  expect(readFileSync(box.calls,"utf8")).not.toContain("user init");
  const account = await box.run("account", { CONSOLE_PORT: String(server.port) });
  expect(account.status).toBe(0);
  expect(account.lines.slice(-4)).toEqual([
    "AMC_STATUS=Creating your owner account.",
    "AMC_SESSION=session-token-0123456789abcdef",
    "AMC_TITLE=My workspace",
    `AMC_STUDIO_URL=http://127.0.0.1:${server.port}/console/`
  ]);
  const vault = box.secret("amc-vault");
  const consolePassword = box.secret("amc-console");
  expect(vault).toMatch(/^[A-Za-z0-9]{32}$/);
  expect(consolePassword).toMatch(/^[A-Za-z0-9]{32}$/);
  expect(readFileSync(join(box.dir, "user-init-password"), "utf8")).toBe(consolePassword);
  const calls = readFileSync(box.calls, "utf8");
  expect(calls.includes(code!)).toBe(false);
  expect(readFileSync(join(box.support, "Logs", "studio-launcher.log"), "utf8").includes(code!)).toBe(false);
  // amc up got the new passphrase in its environment; the owner account was made for this OS user, from stdin.
  expect(calls).toContain("amc up --no-open vault=set");
  expect(calls).toMatch(/amc user init --username [A-Za-z0-9._-]+ --password-file \/dev\/stdin vault=/);
  // No secret reached a process argument, the launcher log or a file in the support folder.
  const argv = calls.split("\n").filter((line) => line.startsWith("security"));
  expect(argv.length).toBeGreaterThan(0);
  for (const value of [vault, consolePassword]) {
    expect(argv.join("\n")).not.toContain(value);
    expect(readFileSync(join(box.support, "Logs", "studio-launcher.log"), "utf8")).not.toContain(value);
  }
  expect(readFileSync(join(box.support, "console-user"), "utf8").trim()).toBe(server.logins[0]);
  expect((await box.run("info")).lines).toContain("AMC_SETUP_DONE=1");

  // A later launch: no new secrets, no account creation, amc up reads the remembered passphrase itself.
  rmSync(box.calls);
  const later = await box.run("workspace", { CONSOLE_PORT: String(server.port) });
  expect(later.status).toBe(0);
  expect(later.lines).toContain("AMC_SESSION=session-token-0123456789abcdef");
  expect(box.secret("amc-vault")).toBe(vault);
  const laterCalls = readFileSync(box.calls, "utf8");
  expect(laterCalls).toContain("amc up --no-open vault=unset");
  expect(laterCalls).not.toContain("user init");
  expect(laterCalls).not.toContain("security -i");
});

// A Keychain mismatch must preserve the password chosen elsewhere.
test.skipIf(process.platform === "win32")("a refused password leaves the account and vault unchanged", async () => {
  const box = sandbox();
  const serverPassword = join(box.dir, "server-password");
  writeFileSync(serverPassword, "a password set elsewhere");
  const server = await consoleServer(() => readFileSync(serverPassword, "utf8"));
  expect((await box.run("workspace", { CONSOLE_PORT: String(server.port) })).status).toBe(0);
  const run = await box.run("account", { CONSOLE_PORT: String(server.port) });
  expect(run.status).toBe(1);
  expect(run.lines.join("\n")).toContain("amc-console");
  expect(run.lines.join("\n")).not.toContain("AMC_SESSION=");
  const consolePassword = box.secret("amc-console");
  expect(readFileSync(serverPassword, "utf8")).toBe("a password set elsewhere");
  const calls = readFileSync(box.calls, "utf8");
  expect(calls).not.toContain("amc user password");
  expect(calls.split("\n").filter((line) => line.startsWith("security")).join("\n")).not.toContain(consolePassword);
  expect(readFileSync(join(box.support, "Logs", "studio-launcher.log"), "utf8")).not.toContain(consolePassword);

  // A console that refuses every password: the launcher stops with words the app shows, not a sign-in page.
  writeFileSync(serverPassword, "");
  const refusedServer = await consoleServer(() => "never matches");
  const stuck = await box.run("workspace", { CONSOLE_PORT: String(refusedServer.port) });
  expect(stuck.status).toBe(1);
  expect(stuck.lines.some((line) => line.startsWith("AMC_STUDIO_URL="))).toBe(false);
  expect(stuck.lines.at(-1)).toMatch(/^AMC_ERROR=AMC started, but could not sign you in\./);

  // Setup interrupted after the vault was made, and the Keychain entry is gone: the launcher stops instead of generating
  // a passphrase that could never open that vault.
  rmSync(join(box.support, "workspace", ".amc", "users.yaml"));
  writeFileSync(join(box.support, "workspace", ".amc", "vault.amcvault"), "vault");
  rmSync(join(box.dir, "keychain", `amc-vault.${box.workspaceKey()}`));
  const refused = await box.run("workspace", { CONSOLE_PORT: String(server.port) });
  expect(refused.status).toBe(1);
  expect(refused.lines.at(-1)).toMatch(/^AMC_ERROR=Your workspace has a vault, but its passphrase is not in your macOS Keychain/);
  // The way out names the app's own amc by its full path: an app user has no amc on PATH.
  expect(refused.lines.at(-1)).toContain(`'${join(box.support, "runtime", "node_modules", ".bin", "amc")}' up`);
  expect(refused.lines.at(-1)).not.toContain("local-vault-passphrase");
  expect(existsSync(join(box.dir, "keychain", `amc-vault.${box.workspaceKey()}`))).toBe(false);
});

test.skipIf(process.platform === "win32")("first-launch failures say what to do: Node.js missing or too old, npm failing", async () => {
  const box = sandbox();
  // The launcher appends Finder's usual Node folders to PATH, so "no Node at all" is checked only where none exists.
  const finderNode = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node", "/bin/node"].some((path) => existsSync(path));
  if (!finderNode) {
    const missing = await box.run("workspace", {}, "/usr/bin:/bin");
    expect(missing.lines.at(-1)).toMatch(/^AMC_ERROR=AMC needs Node.js 20 or newer, and none was found on this Mac. Install Node.js from https:\/\/nodejs.org/);
  }
  // A Node too old for AMC is named, with the fix.
  const oldNode = join(box.dir, "old-node");
  mkdirSync(oldNode);
  writeFileSync(join(oldNode, "node"), "#!/bin/sh\n[ \"$1\" = -p ] && { echo 18; exit 0; }\necho v18.20.0\n", { mode: 0o755 });
  const tooOld = await box.run("workspace", {}, `${oldNode}:${join(box.dir, "stubs")}:/usr/bin:/bin`);
  expect(tooOld.status).toBe(1);
  // S-10: one rule (package.json engines, >=20), and the message names the node it found.
  expect(tooOld.lines.at(-1)).toBe(`AMC_ERROR=AMC needs Node.js 20 or newer, and the one found on this Mac is Node.js v18.20.0 (${join(oldNode, "node")}). Install a newer Node.js from https://nodejs.org, then click Retry.`);

  writeFileSync(join(box.dir, "stubs", "npm"), "#!/bin/sh\necho 'npm ERR! network' >&2\nexit 1\n", { mode: 0o755 });
  const npmFailed = await box.run("workspace");
  expect(npmFailed.status).toBe(1);
  expect(npmFailed.lines.at(-1)).toBe(`AMC_ERROR=Installing AMC failed: npm could not finish, often because this Mac is offline. Details are in ${join(box.support, "Logs", "studio-launcher.log")}. Check the network connection, then click Retry.`);
  expect(readFileSync(join(box.support, "Logs", "studio-launcher.log"), "utf8")).toContain("npm ERR! network");
});

// 2026-11-14 review: cookies are not port-scoped, so the app must treat only the launcher's exact origin as the console.
test("the app keeps the owner session to the console's own port and drops it on stop and switch", () => {
  const source = readFileSync(appSource, "utf8");
  const isConsole = source.match(/- \(BOOL\)isConsoleURL:\(NSURL \*\)url \{([\s\S]*?)\n\}/)?.[1] ?? "";
  expect(isConsole).toContain("[url.port isEqualToNumber:studio.port]");
  expect(isConsole).toContain("studio != nil");
  expect(source).toContain("- (void)forgetSessionCookieThen:");
  expect(source.match(/forgetSessionCookieThen:\^/g)?.length).toBeGreaterThanOrEqual(2);
});

test.skipIf(process.platform === "win32")("the launcher keeps paths and the local account on one line", async () => {
  const box = sandbox();
  const support = join(box.dir, "Test '雪' \"office\"");
  expect((await box.run("info", { AMC_STUDIO_SUPPORT_DIR: support })).lines).toContain("AMC_WORKSPACE_DIR=" + join(support,"workspace"));
  const invalid = await box.run("info", { AMC_STUDIO_SUPPORT_DIR: support + "\nAMC_STATUS=other" });
  expect(invalid.status).toBe(1);
  expect(invalid.lines.length).toBe(1);
  mkdirSync(box.support);
  writeFileSync(join(box.support, "console-user"), "local\nAMC_STATUS=other\n");
  const info = await box.run("info");
  expect(info.status).toBe(1);
  expect(info.lines.includes("AMC_STATUS=other")).toBe(false);
});

test.skipIf(process.platform === "win32")("the launcher leaves linked state and log destinations untouched", async () => {
  const box = sandbox();
  const target = join(box.dir, "other");
  writeFileSync(target, "unchanged");
  mkdirSync(join(box.support,"Logs"), {recursive:true});
  symlinkSync(target, join(box.support,"Logs","studio-launcher.log"));
  expect((await box.run("info")).status).toBe(1);
  expect(readFileSync(target,"utf8")).toBe("unchanged");
  const other = sandbox();
  const studio = join(other.support,"workspace",".amc","studio");
  mkdirSync(studio, {recursive:true});
  symlinkSync(target, join(studio,"state.json"));
  expect((await other.run("stop")).status).toBe(1);
  expect(existsSync(join(studio,"state.json"))).toBe(true);
});

test.skipIf(process.platform === "win32")("a second launch waits outside setup and a stale launch lock permits restart", async () => {
  const box = sandbox();
  const stub = join(box.dir, "stubs", "npm");
  writeFileSync(stub, '#!/bin/sh\ntouch "$HOME.ready"\nsleep 1\nexit 1\n');
  const first = box.run("workspace");
  for (let i=0; i<100 && !existsSync(join(box.dir,"home.ready")); i++) await new Promise(done => setTimeout(done,20));
  expect(existsSync(join(box.dir,"home.ready"))).toBe(true);
  const second = await box.run("workspace");
  await first;
  expect(second.lines.at(-1)).toMatch(/^AMC_ERROR=.*another launch/i);
  writeFileSync(join(box.support, ".launcher.lock"), "99999999\n");
  expect((await box.run("stop")).status).toBe(0);
}, 15000);

test.skipIf(process.platform === "win32")("a failed account save leaves the first chat available for another confirmation", async () => {
  const box = sandbox();
  const server = await consoleServer(() => box.secret("amc-console"));
  const env = { CONSOLE_PORT:String(server.port) };
  expect((await box.run("workspace", env)).status).toBe(0);
  const bin = join(box.support,"runtime","node_modules",".bin","amc");
  const original = readFileSync(bin,"utf8");
  writeFileSync(bin, '#!/bin/sh\nif [ "$1" = user ]; then cat; exit 1; fi\n' + original);
  expect((await box.run("account",env)).status).toBe(1);
  const saved = box.secret("amc-console");
  expect(readFileSync(join(box.support,"Logs","studio-launcher.log"),"utf8").includes(saved)).toBe(false);
  writeFileSync(bin,original);
  expect((await box.run("workspace",env)).status).toBe(0);
  expect((await box.run("account",env)).status).toBe(0);
  expect(box.secret("amc-console") === saved).toBe(true);
}, 20000);

test.skipIf(process.platform === "win32")("Quit checks the started instance and leaves the other workspace alone", async () => {
  const box = sandbox();
  const state = (name:string) => join(box.support,name,".amc","studio","state.json");
  for (const name of ["workspace","studio-workspace"]) {
    mkdirSync(dirname(state(name)),{recursive:true});
    writeFileSync(state(name),JSON.stringify({pid:99999999,startedTs:500}));
  }
  expect((await box.run("stop",{AMC_STOP_INSTANCE:"workspace:99999999:499"})).status).toBe(1);
  expect(existsSync(state("workspace"))).toBe(true);
  expect((await box.run("stop",{AMC_STOP_INSTANCE:"workspace:99999999:500"})).status).toBe(0);
  expect(existsSync(state("studio-workspace"))).toBe(true);
});

test.skipIf(process.platform === "win32")("Stop preserves unreadable Studio state and reports uncertainty", async () => {
  const box = sandbox();
  const state = join(box.support,"workspace",".amc","studio","state.json");
  mkdirSync(dirname(state),{recursive:true});
  writeFileSync(state,"not-json");
  const result = await box.run("stop");
  expect(result.status).toBe(1);
  expect(result.lines.at(-1)).toMatch(/^AMC_ERROR=.*check whether Studio stopped/);
  expect(readFileSync(state,"utf8")).toBe("not-json");
});

/* ---- a folder that the person chose (AMC_APP_FOLDER) ---- */

const mode = (path: string) => statSync(path).mode & 0o777;

function project(box: ReturnType<typeof sandbox>, name = `Größe "eins" o'zwei`) {
  const folder = join(realpathSync(box.dir), name);
  mkdirSync(folder);
  chmodSync(folder, 0o755);
  writeFileSync(join(folder, "notes.txt"), "mine");
  chmodSync(join(folder, "notes.txt"), 0o644);
  // A program that only the shell of this person knows, a place inside the project and a place that is no full path.
  const tools = join(box.dir, "tools"), shell = join(box.dir, "stubs", "my-shell");
  mkdirSync(tools);
  mkdirSync(join(folder, "bin"));
  for (const place of [tools, join(folder, "bin")]) writeFileSync(join(place, "only-in-my-shell"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(shell, `#!/bin/sh\necho Welcome back\necho "$1" >>"${box.dir}/shell-asked"\nPATH="${folder}/bin:bin:$PATH:${tools}" exec /bin/sh -c "$2"\n`, { mode: 0o755 });
  mkdirSync(join(box.dir, "home"));
  return { folder, tools, env: (port: number) => ({ LANG: "en_US.UTF-8", AMC_APP_FOLDER: folder, SHELL: shell, CONSOLE_PORT: String(port), CONSOLE_PID: String(process.pid), AMC_STUDIO_PORT: String(port) }) };
}

test.skipIf(process.platform !== "darwin")("a folder of my own opens with its own people and Keychain entry, and its files keep their rights", async () => {
  const box = sandbox(), { folder, tools, env } = project(box);
  const server = await consoleServer(() => box.secret("amc-console", folder));
  const look = await box.run("info", env(server.port));
  expect(look.status).toBe(0);
  expect(look.lines).toContain("AMC_WORKSPACE_DIR=" + folder);
  expect(look.lines).toContain("AMC_FOLDER_NEW=1");
  expect(existsSync(join(folder, ".amc"))).toBe(false);

  const first = await box.run("workspace", env(server.port));
  expect(first.lines.join("\n")).not.toContain("AMC_ERROR");
  expect(first.lines).toContain(`AMC_TITLE=Größe "eins" o'zwei`);
  expect(first.lines).not.toContain("AMC_STAYS=1");
  expect(first.lines.at(-1)?.split("#")[0]).toBe(`AMC_STUDIO_URL=http://127.0.0.1:${server.port}/console/chat`);
  expect([mode(folder), mode(join(folder, "notes.txt")), readFileSync(join(folder, "notes.txt"), "utf8")]).toEqual([0o755, 0o644, "mine"]);
  // What an agent makes gets the usual rights of this computer. AMC's own records are closed for others.
  expect(mode(join(folder, "made-by-an-agent.txt"))).toBe(0o666 & ~process.umask());
  expect(mode(join(folder, ".amc"))).toBe(0o700);
  const calls = readFileSync(box.calls, "utf8");
  expect(calls).toContain("amc up --no-open --no-baseline vault=set");
  expect(calls).toContain(`tool ${join(tools, "only-in-my-shell")} in ${folder}`);
  expect(readFileSync(join(box.dir, "shell-asked"), "utf8")).toBe("-ilc\n");
  expect(readdirSync(join(box.support, "Logs"))).toEqual(["studio-launcher.log"]);
  expect((await box.run("info", env(server.port))).lines).not.toContain("AMC_FOLDER_NEW=1");

  const account = await box.run("account", env(server.port));
  expect(account.lines).toContain("AMC_SESSION=session-token-0123456789abcdef");
  const people = () => readdirSync(box.support).filter((name) => name.startsWith("console-user"));
  expect(people()).toEqual(["console-user-" + box.workspaceKey(folder)]);

  // My Workspace is another place: nobody has an account there, and its records are not those of the project.
  const home = await box.run("workspace", { CONSOLE_PORT: String(server.port) });
  expect(home.lines).toContain("AMC_TITLE=My workspace");
  expect(home.lines.at(-1)).toContain("/console/chat#start=");
  expect(mode(join(box.support, "workspace"))).toBe(0o700);
  expect(box.secret("amc-vault") === box.secret("amc-vault", folder)).toBe(false);
  expect(people()).toHaveLength(1);
}, 30_000);

test.skipIf(process.platform !== "darwin")("a folder from the terminal keeps its rights, and says what to type when the app does not know its password", async () => {
  const box = sandbox(), { folder, env } = project(box);
  const server = await consoleServer(() => "a password that only the person knows");
  const records = join(folder, ".amc");
  mkdirSync(records);
  chmodSync(records, 0o755);
  writeFileSync(join(records, "vault.amcvault"), "vault");
  expect((await box.run("info", env(server.port))).lines).toContain("AMC_FOLDER_NEW=records");
  const words = /^AMC_ERROR=The app does not have the passphrase of this folder\. Did you rename or move it\? .* up --no-baseline and press Return, .* Did somebody else give you this folder\? Then do not open it here\.$/;
  const nobody = await box.run("workspace", env(server.port));
  expect(nobody.status).toBe(1);
  expect(nobody.lines.at(-1)).toMatch(words);
  expect(nobody.lines.at(-1)).toContain(`cd '${folder.replaceAll("'", "'\\''")}' && '`);
  expect(readFileSync(box.calls, "utf8")).not.toContain("security -i");
  // With people in it, AMC itself says that it found no passphrase.
  writeFileSync(join(records, "users.yaml"), "somebody");
  const people = await box.run("workspace", { ...env(server.port), UP_FAILS: "This workspace already has a vault, and no passphrase for it was found in the Keychain." });
  expect(people.lines.at(-1)).toMatch(words);
  const other = await box.run("workspace", { ...env(server.port), UP_FAILS: "something else" });
  expect(other.lines.at(-1)).toMatch(/^AMC_ERROR=AMC could not start/);

  // An owner made in the terminal signs in on the page. The app has no password for it and hands over no sign-in.
  const owner = await box.run("workspace", env(server.port));
  expect(owner.status).toBe(0);
  expect(owner.lines.at(-1)).toBe(`AMC_STUDIO_URL=http://127.0.0.1:${server.port}/console/`);
  expect(owner.lines.join("\n")).not.toContain("AMC_SESSION");
  expect(server.logins).toHaveLength(0);
  // Its records are closed for others from now on. The folder itself keeps its rights.
  expect([mode(records), mode(folder)]).toEqual([0o700, 0o755]);
}, 30_000);

/** A stand-in for a running AMC: it holds a port, and its command line names a folder. */
async function running(folder: string): Promise<{ child: ReturnType<typeof spawn>; port: string }> {
  const child = spawn(process.execPath, ["-e", "const s = require('node:http').createServer().listen(0, '127.0.0.1', () => console.log(s.address().port))", "_studio-daemon", "--workspace", folder],
    { stdio: ["ignore", "pipe", "ignore"] });
  return { child, port: await new Promise((done) => child.stdout!.once("data", (chunk) => done(String(chunk).trim()))) };
}

test.skipIf(process.platform !== "darwin")("leaving a folder stops the AMC of the app there, and leaves alone what a terminal started", async () => {
  const box = sandbox(), { folder, tools, env } = project(box);
  const server = await consoleServer(() => "unused");
  const state = join(folder, ".amc", "studio", "state.json");
  const live: ReturnType<typeof spawn>[] = [];
  try {
    await box.run("workspace", env(server.port)); // installs the runtime
    const { child: terminal, port } = await running(folder);
    live.push(terminal);
    writeFileSync(state, JSON.stringify({ pid: terminal.pid, startedTs: 5, apiPort: Number(port), by: "terminal" }));
    const opened = await box.run("workspace", { ...env(Number(port)), AMC_STUDIO_PORT: "49132" });
    expect(opened.lines).toEqual(expect.arrayContaining(["AMC_STARTED=0", "AMC_STAYS=1"]));
    expect(opened.lines.at(-1)).toContain(`http://127.0.0.1:${port}/console/`);
    expect((await box.run("leave", { ...env(Number(port)), AMC_STUDIO_PORT: "49132" })).status).toBe(0);
    expect(terminal.exitCode ?? terminal.signalCode).toBe(null);
    expect(existsSync(state)).toBe(true);
    // On the port of the app it is the app's own. Node.js can be known to the person's own shell only.
    writeFileSync(join(tools, "node"), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
    const bare = `${join(box.dir, "stubs")}:/usr/bin:/bin`;
    expect(await box.run("leave", { ...env(Number(port)), AMC_LAUNCHER_FALLBACK_PATH: "" }, bare)).toEqual({ status: 0, lines: [""] });
    expect(existsSync(state)).toBe(false);
    expect(terminal.signalCode).toBe("SIGTERM");
    // Nobody is caught in a folder that is gone.
    expect((await box.run("leave", { ...env(server.port), AMC_STUDIO_PORT: "49132", AMC_APP_FOLDER: folder + "-gone" })).status).toBe(0);
  } finally { for (const child of live) child.kill("SIGKILL"); }
}, 30_000);

test.skipIf(process.platform === "win32")("AMC stops when its folder got another name, and the AMC of another folder goes on", async () => {
  const box = sandbox(), { folder, env } = project(box);
  const live: ReturnType<typeof spawn>[] = [];
  try {
    for (const act of ["leave", "stop", "stop with its number"]) {
      const { child, port } = await running(folder);
      live.push(child);
      renameSync(folder, folder + "-2");
      for (const other of [folder.slice(0, -1), folder + " 2"]) {
        await box.run("leave", { ...env(0), AMC_STUDIO_PORT: port, AMC_APP_FOLDER: other });
        expect(child.signalCode, other).toBe(null);
      }
      const other = await box.run("stop", { ...env(0), AMC_STUDIO_PORT: port, AMC_STOP_INSTANCE: "workspace:1:5" });
      expect(other).toEqual({ status: 1, lines: [expect.stringMatching(/^AMC_ERROR=This folder is not there any more\./)] });
      const done = await box.run(act.split(" ")[0]!, { ...env(0), AMC_STUDIO_PORT: port, ...(act.includes(" ") ? { AMC_STOP_INSTANCE: `workspace:${child.pid}:5` } : {}) });
      expect(done, act).toEqual({ status: 0, lines: [""] });
      expect(child.signalCode, act).toBe("SIGTERM");
      renameSync(folder + "-2", folder);
    }
    // Nothing runs there any more: Stop says why it could not look, and the demo can still be stopped.
    renameSync(folder, folder + "-2");
    expect((await box.run("stop", { ...env(1), AMC_STUDIO_PORT: "49133" })).lines.at(-1)).toMatch(/^AMC_ERROR=This folder is not there any more\./);
    expect((await box.run("stop", { ...env(1), AMC_STUDIO_PORT: "49133", AMC_STOP_INSTANCE: "demo:7:5" })).lines.at(-1)).toMatch(/^AMC_ERROR=AMC changed while you were using it\./);
  } finally { for (const child of live) child.kill("SIGKILL"); }
}, 60_000);

test.skipIf(process.platform !== "darwin")("a folder keeps to itself: its records, its Node.js and the page that opens", async () => {
  const box = sandbox(), { folder, env } = project(box);
  const server = await consoleServer(() => "unused");
  // Links among the records.
  const other = join(box.dir, "other"), old = join(other, "old.txt"), logs = join(folder, ".amc", "studio", "logs");
  mkdirSync(other);
  writeFileSync(old, "mine");
  utimesSync(old, 1, 1);
  mkdirSync(dirname(logs), { recursive: true });
  for (const [target, link] of [[other, logs], [old, join(logs, "studio.log")]] as const) {
    if (link !== logs) mkdirSync(logs);
    symlinkSync(target, link);
    for (const act of ["info", "workspace"])
      expect(await box.run(act, env(server.port))).toEqual({ status: 1, lines: [expect.stringMatching(/^AMC_ERROR=This folder has links in its \.amc folder/)] });
    expect((await box.run("leave", { ...env(server.port), AMC_STUDIO_PORT: "49132" })).status).toBe(0);
    rmSync(link);
  }
  expect([readFileSync(old, "utf8"), readdirSync(other), existsSync(box.calls)]).toEqual(["mine", ["old.txt"], false]);
  const kept = join(folder, ".amc", "snapshots", "one");
  mkdirSync(kept, { recursive: true });
  symlinkSync("old.txt", join(kept, "link"));
  expect((await box.run("info", env(server.port))).lines).toContain("AMC_FOLDER_NEW=records");

  // A program named node that asks the current folder which one it is.
  const first = join(box.dir, "first");
  mkdirSync(first);
  writeFileSync(join(first, "node"), `#!/bin/sh\n[ ! -f .node-place ] || exec "$(cat .node-place)" "$@"\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
  writeFileSync(join(folder, "bin", "node"), `#!/bin/sh\necho called >>"${box.dir}/folder-node"\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
  writeFileSync(join(folder, ".node-place"), join(folder, "bin", "node"));
  const place = `${first}:${join(box.dir, "stubs")}:/usr/bin:/bin`;
  const opened = await box.run("workspace", env(server.port), place);
  expect(opened.lines.at(-1)).toContain("/console/chat#start=");
  expect(existsSync(join(box.dir, "folder-node"))).toBe(false);
  // This Mac made the records now.
  expect((await box.run("info", env(server.port))).lines.join("\n")).not.toContain("AMC_FOLDER_NEW");
  // One that does not say who it is: nothing starts, and the folder can still be left.
  writeFileSync(join(first, "node"), "#!/bin/sh\nexit 1\n");
  expect((await box.run("workspace", env(server.port), place)).lines).toEqual([expect.stringMatching(/^AMC_ERROR=AMC needs Node\.js 20 or newer, and the one found on this Mac does not start/)]);
  expect((await box.run("leave", { ...env(server.port), AMC_STUDIO_PORT: "49132" }, place)).status).toBe(0);

  // The state names a process that does not hold the port, or another program.
  const { child } = await running(folder);
  try {
    for (const pid of [child.pid, 1]) {
      writeFileSync(join(folder, ".amc", "studio", "state.json"), JSON.stringify({ pid, apiPort: server.port, by: "terminal" }));
      const run = await box.run("workspace", env(server.port));
      expect(run.status).toBe(1);
      expect(run.lines.at(-1)).toMatch(/^AMC_ERROR=AMC could not confirm which program/);
      expect(run.lines.join("\n")).not.toContain("AMC_STUDIO_URL");
    }
  } finally { child.kill("SIGKILL"); }
}, 60_000);

test.skipIf(process.platform === "win32")("a folder whose account is known and whose records are gone is not started anew", async () => {
  const box = sandbox(), { folder, env } = project(box);
  mkdirSync(box.support);
  writeFileSync(join(box.support, "console-user-" + box.workspaceKey(folder)), "me\n");
  for (const act of ["info", "workspace"])
    expect(await box.run(act, env(1))).toEqual({ status: 1, lines: [expect.stringMatching(/^AMC_ERROR=This folder had an account, .*Put the old \.amc folder back, or give the folder another name/)] });
  expect(existsSync(join(folder, ".amc"))).toBe(false);
  expect((await box.run("leave", env(1))).status).toBe(0);
}, 30_000);

test.skipIf(process.platform !== "darwin")("an update ends the AMC that a terminal started from the files of the app", async () => {
  const box = sandbox(), { folder, env } = project(box);
  const server = await consoleServer(() => "unused");
  await box.run("workspace", env(server.port));
  const digest = readdirSync(box.support, { recursive: true }).map(String).find((name) => name.endsWith("package.sha256"))!;
  const live: ReturnType<typeof spawn>[] = [];
  try {
    for (const [program, stays] of [[join(box.support, "runtime", "amc.js"), false], [join(box.dir, "amc.js"), true]] as const) {
      writeFileSync(program, "setInterval(() => {}, 1000)");
      const child = spawn(process.execPath, [program, "_studio-daemon", "--workspace", folder], { stdio: "ignore" });
      live.push(child);
      writeFileSync(join(folder, ".amc", "studio", "state.json"), JSON.stringify({ pid: child.pid, startedTs: 5, apiPort: 1, by: "terminal" }));
      writeFileSync(join(box.support, digest), "an older one");
      await box.run("workspace", env(server.port));
      expect(child.signalCode, program).toBe(stays ? null : "SIGTERM");
    }
  } finally { for (const child of live) child.kill("SIGKILL"); }
}, 60_000);

test.skipIf(process.platform === "win32")("the launcher refuses folders that are no project, starts nothing there and makes none again", async () => {
  const box = sandbox(), { folder } = project(box);
  const home = join(realpathSync(box.dir), "home"), own = /AMC needs a folder of its own\. Choose a project folder, not your whole home folder\./;
  mkdirSync(join(box.support, "runtime"), { recursive: true });
  mkdirSync(join(folder, ".amc", "keys"), { recursive: true });
  mkdirSync(join(home, "Library", "Application Support", "Agent Maturity Compass Preview"), { recursive: true });
  const locked = join(box.dir, "locked");
  mkdirSync(locked);
  chmodSync(locked, 0o555);
  const cases: [string, RegExp][] = [["/", own], [dirname(home), own], [home, own], [box.support, own], [join(box.support, "runtime"), own],
    [join(folder, ".amc"), own], [join(folder, ".amc", "keys"), own], [box.resources, own],
    [join(home, "Library", "Application Support", "Agent Maturity Compass Preview"), own],
    [join(folder, "gone"), /This folder is not there any more\./], [join(folder, "notes.txt"), /This folder is not there any more\./],
    ["gone", /This folder is not there any more\./], [folder + "\nAMC_STATUS=other", /without line breaks/],
    ...(process.getuid?.() === 0 ? [] : [[locked, /AMC cannot write to this folder\./] as [string, RegExp]])];
  for (const [path, words] of cases) {
    for (const act of ["info", "workspace"]) {
      const run = await box.run(act, { AMC_APP_FOLDER: path });
      expect(run.status, path).toBe(1);
      expect(run.lines, path).toEqual([expect.stringMatching(words)]);
    }
  }
  expect(existsSync(box.calls)).toBe(false);
  expect(existsSync(join(folder, "gone"))).toBe(false);
}, 30_000);

test.skipIf(process.platform !== "darwin")("a shell that does not answer holds the start up only for a moment and does not go on", async () => {
  const box = sandbox(), { env } = project(box);
  const server = await consoleServer(() => "unused");
  writeFileSync(join(box.dir, "stubs", "my-shell"), `#!/bin/sh\ntrap '' TERM\necho $$ > "${box.dir}/shell-pid"\nwhile :; do sleep 1; done\n`, { mode: 0o755 });
  const run = await box.run("workspace", { ...env(server.port), AMC_LAUNCHER_SHELL_LIMIT: "1" });
  expect(run.status).toBe(0);
  expect(run.lines.at(-1)).toContain("/console/chat#start=");
  const asked = Number(readFileSync(join(box.dir, "shell-pid"), "utf8"));
  expect(() => process.kill(asked, 0)).toThrow();
}, 30_000);

test.skipIf(process.platform === "win32")("the sign-in helper says nothing about a password that is refused, and tells it from a console that does not answer", async () => {
  const server = await consoleServer(() => "right");
  const login = (password: string, port: number) => new Promise<{ status: number | null; out: string; err: string }>((done) => {
    const child = spawn(process.execPath, [resolve("scripts/desktop/startLink.mjs"), "login", "unused", String(port), "me"], { stdio: "pipe" });
    let out = "", err = "";
    child.stdout.on("data", (chunk) => { out += String(chunk); });
    child.stderr.on("data", (chunk) => { err += String(chunk); });
    child.on("close", (status) => done({ status, out, err }));
    child.stdin.end(password + "\n");
  });
  expect(await login("right", server.port)).toEqual({ status: 0, out: "session-token-0123456789abcdef\n", err: "" });
  expect(await login("secret words", server.port)).toEqual({ status: 3, out: "", err: "Console sign-in refused: HTTP 401\n" });
  await new Promise((done) => servers.pop()!.close(done));
  expect(await login("secret words", server.port)).toEqual({ status: 1, out: "", err: "Console sign-in did not answer.\n" });
});
