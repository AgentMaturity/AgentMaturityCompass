import { spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { request } from "node:http";
import { listenerSecret } from "../studio/adminToken.js";
import { processRunning, readStudioState } from "../studio/studioState.js";
import { secretEquals } from "../utils/secretEquals.js";

/** The terminal never sends a token to an unverified listener. Bind the reply to its actual port and pid. */
export function listenerProof(token: string, nonce: string, pid: number, port: number): string {
  return createHmac("sha256",token).update(JSON.stringify(["amc/studio-listener/v1", nonce, pid, port])).digest("hex");
}

/** Where a Studio listens that answers this computer: only here, or also for a network that an owner let in. */
const ANSWERS_HERE = ["127.0.0.1", "0.0.0.0"];

export async function verifiedStudio(workspace: string): Promise<{ base: string; links: boolean } | null> {
  try {
    const state = readStudioState(workspace);
    if (!state || !Number.isSafeInteger(state.pid) || state.pid <= 0 || !processRunning(state.pid) || state.untrustedConfig ||
        state.localDemoDigest || state.catalogRecovery || !ANSWERS_HERE.includes(state.host) ||
        !Number.isInteger(state.apiPort) || state.apiPort <= 0 || state.apiPort > 65535) return null;
    const port = state.apiPort, nonce = randomBytes(24).toString("hex");
    const secret = listenerSecret(workspace);
    if (!secret) return null;
    const expected = listenerProof(secret, nonce, state.pid, port);
    const answer = await new Promise<{ links: boolean } | null>(done => {
      const probe = request({ host:"127.0.0.1", port, path:"/healthz", agent:false,
        signal: AbortSignal.timeout(5000), headers: {"x-amc-challenge":nonce} }, res => {
        done(res.statusCode === 200 && secretEquals(res.headers["x-amc-listener"], expected) ? { links: res.headers["x-amc-links"] === "1" } : null);
        res.destroy();
      });
      probe.on("error", () => done(null));
      probe.end();
    });
    return answer && processRunning(state.pid) ? { base: "http://127.0.0.1:" + port, links: answer.links } : null;
  } catch { return null; }
}

/** No shell interpolation. Only the Linux opener needs the address in argv. */
export async function openPrivately(url: string, env = process.env, platform = process.platform): Promise<boolean> {
  if (env.SSH_CONNECTION || env.SSH_TTY || env.SSH_CLIENT ||
    !/^http:\/\/127\.0\.0\.1:\d+\/console\/(?:chat|login)(?:#(?:start|owner)=[\w-]{32})?$/.test(url)) return false;
  const mac = platform === "darwin", windows = platform === "win32";
  try {
    return await new Promise<boolean>(done => {
      const child = spawn(mac ? "osascript" : windows ? "powershell.exe" : "xdg-open",
        mac ? ["-"] : windows ? ["-NoProfile", "-NonInteractive", "-Command", "-"] : [url],
        { stdio: [mac || windows ? "pipe" : "ignore","ignore","ignore"], env: Object.fromEntries(Object.entries(env).filter(([name]) =>
          /^(PATH|HOME|USER|LOGNAME|LANG|DISPLAY|XAUTHORITY|WAYLAND_DISPLAY|XDG_[A-Z_]+|DBUS_SESSION_BUS_ADDRESS|SystemRoot|USERPROFILE|TEMP|TMPDIR)$/.test(name))) });
      child.on("error", () => done(false));
      child.on("exit", code => done(code === 0));
      child.stdin?.on("error", () => done(false));
      child.stdin?.end(mac ? 'open location "' + url + '"\n' : "Start-Process '" + url + "'\n");
    });
  } catch { return false; }
}
