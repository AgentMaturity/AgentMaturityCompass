// The launcher writes exactly two lines to a private pipe. No secrets in URLs, process arguments or error output.
import { createHash } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = process.argv[2] ?? "";
const workspace = join(root, "workspace");
const state = join(root, "preview.dat");
const hex = /^[a-f0-9]{64}$/;
const loopback = "127.0.0.1";
const input = createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]();
const reply = data => process.stdout.write("\nAMC_UI " + JSON.stringify(data) + "\n");
let phase = "profile", studio;

function requireState(ok) {
  if (!ok) throw new Error("Cannot continue");
}

async function request() {
  const { value, done } = await input.next();
  requireState(!done && value.length < 32768);
  return JSON.parse(value);
}

function run(script, ...args) {
  const output = spawnSync(process.execPath, ["--no-global-search-paths", join(here, script), ...args], {
    cwd: workspace, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: 120_000, encoding: "utf8"
  });
  requireState(output.status === 0);
  return output.stdout;
}

function checkState(hash) {
  const info = lstatSync(state);
  requireState(info.isFile() && info.size >= 64 && info.size <= 16384 && info.nlink === 1);
  requireState(createHash("sha256").update(readFileSync(state)).digest("hex") === hash);
}

// The parent has encrypted a replacement record that binds the same passphrase and recorder to a closed enrollment.
// Publish it synchronously before writing the very first account. A crash mid-transition requires manual recovery.
function consumePermit(hash, sealed) {
  checkState(hash);
  const next = state + ".next";
  const fd = openSync(next, "wx", 0o600);
  try {
    writeFileSync(fd, sealed);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  checkState(hash);
  renameSync(next, state);
  return true;
}

async function foreground() {
  const { vault, pin, setup } = await request();
  requireState(typeof vault === "string" && hex.test(vault) && typeof setup === "boolean" && typeof pin === "string" && (hex.test(pin) || (pin === "" && setup)));
  requireState(isAbsolute(root) && lstatSync(root).isDirectory() && lstatSync(workspace).isDirectory());
  process.chdir(workspace);
  Object.assign(process.env, {
    AMC_HOME: join(root, "home"), AMC_CONTROL_CHECKPOINT_DIR: join(root, "checkpoints"),
    AMC_STUDIO_DESKTOP: "1", AMC_VAULT_REMEMBER: "0", AMC_NO_AUTO_REBUILD: "1", NODE_DISABLE_COMPILE_CACHE: "1",
    AMC_VAULT_PASSPHRASE: vault
  });
  phase = "engine";
  const supervisor = await import("./runtime/node_modules/agent-maturity-compass/dist/studio/studioSupervisor.js");
  requireState(supervisor.DESKTOP_SESSION_PROTOCOL === "amc-studio-desktop/1");
  if (!pin) {
    phase = "initialize";
    requireState(!readdirSync(workspace).length);
    run("runtime/node_modules/agent-maturity-compass/dist/amc.js", "init", "--minimal");
  } else {
    process.env.AMC_EXPECTED_MONITOR_FINGERPRINT = pin;
  }
  phase = "recorder";
  const value = run("recorder.mjs", pin ? "check" : "new");
  const fingerprint = pin || value;
  requireState(hex.test(fingerprint));
  process.env.AMC_EXPECTED_MONITOR_FINGERPRINT = fingerprint;
  reply({ kind: "recorder", fingerprint });

  phase = "profile";
  const { kind, digest, owned } = await request();
  requireState(kind === "accept" && typeof digest === "string" && hex.test(digest) && typeof owned === "string");
  const sealed = Buffer.from(owned, "base64");
  requireState(setup ? sealed.length >= 64 && sealed.length <= 16384 && sealed.toString("base64") === owned : !owned);
  checkState(digest);

  phase = "accounts";
  const auth = await import("./runtime/node_modules/agent-maturity-compass/dist/auth/authApi.js");
  if (setup) auth.assertNoUsers(workspace);
  else {
    for (const path of [auth.usersConfigPath(workspace), auth.usersConfigSigPath(workspace)]) requireState(lstatSync(path).isFile());
    requireState(auth.listVerifiedUsers(workspace).users.length > 0);
  }

  phase = "studio";
  let code, expiresAtMs;
  studio = await supervisor.runStudioForeground({
    workspace, apiHost: loopback, gatewayHost: loopback, metricsHost: loopback,
    apiPort: 33232, gatewayPort: 33230, proxyPort: 33231, dashboardPort: 34193, metricsPort: 39464, env: process.env,
    ...(setup ? {
      firstOwnerTerminal: (value, deadline) => { code = value; expiresAtMs = deadline; },
      consumeFirstOwnerPermit: () => consumePermit(digest, sealed),
      firstOwnerResult: created => reply(created ? { kind: "claimed" } : { kind: "failure", phase: "enrollment" })
    } : {})
  }).catch(error => {
    if (error instanceof supervisor.DesktopSettingsError) phase = "policy";
    throw error;
  });
  delete process.env.AMC_VAULT_PASSPHRASE;
  requireState(studio.state.host === loopback && (!studio.state.untrustedConfig || studio.state.catalogRecovery) &&
    (!setup || (/^[a-zA-Z0-9_-]{32}$/.test(code) && Number.isSafeInteger(expiresAtMs) && expiresAtMs > Date.now())));
  reply({ kind: "ready", port: studio.state.apiPort, code, expiresAtMs });
  code = undefined;
  phase = "close";
  await input.next(); // stdin EOF or stop message. The parent's Windows job also covers abrupt launcher termination.
}

let status = 0;
try {
  await foreground();
} catch {
  status = 1;
  reply({ kind: "failure", phase });
} finally {
  try { await studio?.stop(); } catch {
    status = 1;
    reply({ kind: "failure", phase: "close" });
  }
  process.stdout.write("", () => process.exit(status));
}
