import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { ensureFirstPerson } from "../../src/auth/firstPerson.js";
import { chatAtTerminal } from "../../src/cli-account-commands.js";
import { listenerProof, openPrivately, verifiedStudio } from "../../src/setup/openPrivately.js";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";
import { initWorkspace } from "../../src/workspace.js";
import { ensureAdminToken, readAdminToken, writeStudioState } from "../../src/studio/studioState.js";
import { folderState } from "../../src/workspaces/knownFolders.js";
import { studio } from "./studio.js";

test("the Mac opener receives a link only on stdin, and never over SSH", async () => {
  const dir = mkdtempSync(join(tmpdir(), "open-"));
  const url = "http://127.0.0.1:1/console/chat#start=" + randomBytes(24).toString("base64url");
  writeFileSync(join(dir,"osascript"),'#!/bin/sh\nprintf "%s" "$*" > "$PATH/args"\n/bin/cat > "$PATH/input"\n',{mode:0o700});
  expect(await openPrivately(url, {PATH:dir,SSH_TTY:"tty"}, "darwin")).toBe(false);
  expect(await openPrivately(url, {PATH:dir}, "darwin")).toBe(true);
  expect(readFileSync(join(dir,"args"),"utf8").includes(url)).toBe(false);
  expect(readFileSync(join(dir,"input"),"utf8").includes(url)).toBe(true);
  expect(await openPrivately(url, {PATH:dir}, "linux")).toBe(false);
  writeFileSync(join(dir, "xdg-open"), `#!/bin/sh
[ /dev/stdin -ef /dev/null ] || exit 1
printf "%s" "$1" > "$PATH/link"
printf "%s" "$XAUTHORITY $XDG_CURRENT_DESKTOP $SECRET" > "$PATH/display"
`, { mode: 0o700 });
  expect(await openPrivately(url, {PATH:dir,XAUTHORITY:"cookie",XDG_CURRENT_DESKTOP:"GNOME",SECRET:"kept back"}, "linux")).toBe(true);
  expect(readFileSync(join(dir,"link"),"utf8")).toBe(url);
  expect(readFileSync(join(dir,"display"),"utf8")).toBe("cookie GNOME ");
});

const hour = 3_600_000;
function datePass(workspace: string, issuedTs: number): void {
  const path = join(workspace, ".amc/studio/admin.token.meta.json");
  const meta = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...meta, issuedTs, expiresTs: issuedTs + hour }));
}

test.each([0, 2])("another listener gets neither the link nor the admin credential after %i hours", async hours => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(),"port-")));
  const token = ensureAdminToken(workspace);
  datePass(workspace, Date.now() - hours * hour);
  let received = "";
  const server = createServer((req,res) => { received += JSON.stringify([req.url, req.headers]); res.end('{"ok":true}'); });
  await new Promise<void>(done => server.listen(0,"127.0.0.1",done));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    writeStudioState(workspace, { pid:process.pid, apiPort:address.port, host:"127.0.0.1", gatewayPort:0, proxyPort:0,
      dashboardPort:0, startedTs:Date.now(), vaultUnlocked:true, untrustedConfig:false, currentAgent:"default", logFile:"" });
    expect(await verifiedStudio(workspace)).toBeNull();
    expect(received.includes("healthz")).toBe(true);
    expect(received.includes(token) || received.includes("#start")).toBe(false);
  } finally { server.close(); }
});

test("the terminal recognizes Studio after two hours and the start pass lasts one hour", async () => {
  const f = await studio();
  const { workspace, base } = f, port = Number(new URL(base).port);
  const status = async (path: string, token: string) => (await fetch(base + path, { headers: { "x-amc-admin-token": token } })).status;
  try {
    writeStudioState(workspace, { pid: process.pid, apiPort: port, host: "127.0.0.1", gatewayPort: 0, proxyPort: 0,
      dashboardPort: 0, startedTs: Date.now(), vaultUnlocked: true, untrustedConfig: false, currentAgent: "default", logFile: "" });
    const token = ensureAdminToken(workspace);
    const paths = ["/auth/me", "/users"];
    for (const path of paths) expect(await status(path, token)).toBe(200);
    expect(await verifiedStudio(workspace)).toEqual({ base, links: true });
    const issuedTs = Date.now() - 2 * hour;
    datePass(workspace, issuedTs);
    expect(() => readAdminToken(workspace)).toThrow(/expired/);
    for (const path of paths) for (const value of [token, ""]) expect(await status(path, value)).toBe(401);
    expect(await verifiedStudio(workspace)).toEqual({ base, links: true });
    expect(await folderState(workspace)).toEqual({ state: "running", address: base + "/console/home", command: null });

    const noProof = async () => {
      const response = await fetch(base + "/healthz", { headers: { "x-amc-challenge": "a".repeat(48) } });
      expect(response.status).toBe(200);
      expect(response.headers.has("x-amc-listener")).toBe(false);
      expect(response.headers.has("x-amc-links")).toBe(false);
      expect(await verifiedStudio(workspace)).toBeNull();
    };
    datePass(workspace, Date.now() + hour);
    await noProof();
    datePass(workspace, issuedTs);
    const file = join(workspace, ".amc/studio/admin.token");
    if (process.platform !== "win32") {
      chmodSync(file, 0o644);
      try { await noProof(); } finally { chmodSync(file, 0o600); }
      const other = vi.spyOn(process, "geteuid").mockReturnValue(process.geteuid!() + 1);
      try { await noProof(); } finally { other.mockRestore(); }
    }
    writeFileSync(file, randomBytes(32).toString("hex"));
    await noProof();
    renameSync(file, file + ".old");
    renameSync(file + ".meta.json", file + ".old.meta.json");
    await noProof();
    expect(await status("/auth/me", f.token)).toBe(401);
  } finally { await f.close(); }
}, 120000);

test("embedded Studio keeps its listener identity after its start pass expires", async () => {
  const f = await studio();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2 * hour);
  try {
    const nonce = "b".repeat(48);
    const response = await fetch(f.base + "/healthz", { headers: { "x-amc-challenge": nonce } });
    expect(response.headers.get("x-amc-listener") === listenerProof(f.token, nonce, process.pid, Number(new URL(f.base).port))).toBe(true);
    expect((await fetch(f.base + "/auth/me", { headers: { "x-amc-admin-token": f.token } })).status).toBe(401);
  } finally { clock.mockRestore(); await f.close(); }
}, 120000);

test("a Studio that takes no links gets none, and the person reads what to type", async () => {
  for (const key of [...AGENT_ENV_MARKERS, "CI", "GITHUB_ACTIONS", "AMC_BIND"]) vi.stubEnv(key, undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomBytes(24).toString("hex"));
  const workspace = mkdtempSync(join(tmpdir(),"links-"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  await ensureFirstPerson(workspace);
  const token = ensureAdminToken(workspace);
  const server = createServer((req,res) => {
    const nonce = String(req.headers["x-amc-challenge"]);
    res.setHeader("x-amc-listener", listenerProof(token, nonce, process.pid, req.socket.localPort!)).end("{}");
  });
  await new Promise<void>(done => server.listen(0,"127.0.0.1",done));
  const tty = [process.stdin, process.stdout].map(stream => [stream, stream.isTTY] as const);
  let said = "";
  const write = vi.spyOn(process.stdout, "write").mockImplementation(text => { said += String(text); return true; });
  try {
    for (const [stream] of tty) stream.isTTY = true;
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    writeStudioState(workspace, { pid:process.pid, apiPort:address.port, host:"127.0.0.1", gatewayPort:0, proxyPort:0,
      dashboardPort:0, startedTs:Date.now(), vaultUnlocked:true, untrustedConfig:false, currentAgent:"default", logFile:"" });
    expect(await chatAtTerminal(workspace)).toBe(false);
  } finally {
    write.mockRestore();
    for (const [stream, was] of tty) stream.isTTY = was;
    server.close();
    vi.unstubAllEnvs();
  }
  expect(said).toContain("The running AMC takes no link. An agent or a build may have started it. Type amc down, then amc up.");
  expect(existsSync(join(workspace, ".amc/studio/start-codes/chat.json"))).toBe(false);
}, 120000);
