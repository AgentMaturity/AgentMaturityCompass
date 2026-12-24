// Loaded from the app's resources. Resolve only the runtime selected by the launcher.
// Only stdout reaches its private pipe. Never print a thrown value or a credential there.
import { createHmac } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Lets a first sign-in pair a phone without the setup code. Only this person's own closed file counts. */
function deviceProof(workspace, username, password) {
  try {
    const fd = openSync(join(workspace, ".amc/studio/admin.token"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid() || st.mode & 0o077 || st.size > 128) return undefined;
      const bootstrap = readFileSync(fd, "utf8").trim();
      return /^[a-f0-9]{64}$/.test(bootstrap) ? createHmac("sha256", bootstrap)
        .update(JSON.stringify(["amc-device-enrollment/v1", username, password])).digest("hex") : undefined;
    } finally { closeSync(fd); }
  } catch { return undefined; } // The owner may still use a separate setup code.
}

/** The owner's password comes on a pipe. Only a pairing cookie or a signed session goes back. Exit 3: the password was refused. */
async function login(workspace, port, username) {
  let password = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) password += chunk;
  password = password.trim();
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${port}/auth/login`, { method: "POST", redirect: "error", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password, deviceProof: deviceProof(workspace, username, password) }), signal: AbortSignal.timeout(15000) });
  } catch {
    process.stderr.write("Console sign-in did not answer.\n");
    process.exitCode = 1;
    return;
  }
  const pattern = response.status === 202 ? /^amc_owner_check=(mfa1_[A-Za-z0-9_-]{43});/ : /^amc_session=([A-Za-z0-9%._~-]+);/;
  const cookie = response.ok && response.headers.getSetCookie().map(line => pattern.exec(line)?.[1]).find(Boolean);
  await response.body?.cancel();
  if (cookie) { process.stdout.write(cookie + "\n"); return; }
  process.stderr.write(`Console sign-in refused: HTTP ${response.status}\n`);
  process.exitCode = [401, 403].includes(response.status) ? 3 : 1;
}

async function run() {
  const [, , action, runtime, port, username] = process.argv;
  const workspace = process.cwd();
  if (action === "login") return login(workspace, port, username);
  const load = name => import(pathToFileURL(join(runtime, "node_modules/agent-maturity-compass/dist", name + ".js")).href);
  if (action === "verify" || action === "chat") {
    const { verifiedStudio } = await load("setup/openPrivately");
    const base = "http://127.0.0.1:" + port;
    const studio = await verifiedStudio(workspace);
    if (studio?.base !== base) throw new Error();
    if (action === "verify") return;
    const { issueStartCode } = await load("auth/startCodes");
    const { mayStartHere } = await load("studio/startLink");
    const { resolveListenPolicy } = await load("studio/listenPolicy");
    const policy = resolveListenPolicy({env:process.env, hostMode:false});
    const allowed = () => policy.apiHost === "127.0.0.1" && mayStartHere({ workspace, host:policy.apiHost,
      trustedProxyHops:Number(process.env.AMC_TRUSTED_PROXY_HOPS || 0), trustedProxyCidrs:policy.trustedProxyCidrs });
    if (!studio.links || !allowed()) throw new Error();
    const code = await issueStartCode(workspace,"chat");
    const current = await verifiedStudio(workspace);
    if (!allowed() || current?.base !== base || !current.links) throw new Error();
    process.stdout.write(code);
    return;
  }
  const { ensureFirstPerson, peopleState } = await load("auth/firstPerson");
  if (action === "state") process.stdout.write(peopleState(workspace));
  else if (action === "first" && peopleState(workspace) === "nobody") {
    const { unlockVault } = await load("vault/vault");
    unlockVault(workspace);
    await ensureFirstPerson(workspace);
    if (peopleState(workspace) !== "first") throw new Error();
  } else throw new Error();
}
run().catch(() => {
  process.stderr.write("AMC could not open this workspace. Quit AMC and open it again on this Mac.\n");
  process.exitCode = 1;
});
