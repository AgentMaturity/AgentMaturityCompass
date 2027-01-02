// One private model process. stdin is a liveness pipe, never a prompt. Never use a browser-supplied command or URL.
import { spawn } from "node:child_process";
import { lstatSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = process.cwd(), stat = lstatSync(dir);
if (!/^\/(?:private\/)?tmp\/amc-local-[a-zA-Z0-9]{6}$/.test(dir) || !stat.isDirectory() ||
    (stat.mode & 0o077) || stat.uid !== process.getuid()) process.exit(1);
const socket = join(dir, "amc.sock");
const server = spawn(join(here, "llama-server"), [
  "--offline", "--host", socket, "--alias", process.argv[2], "-m", join(here, "model.gguf"),
  "-np", "1", "-c", "8192", "-n", "1024", "--no-context-shift", "--no-ui", "--no-slots", "--no-ui-mcp-proxy"
], { stdio: "ignore", env: { HOME: dir, TMPDIR: dir, PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" } });
let closing = false;
function stop() {
  if (closing) return;
  closing = true;
  server.kill("SIGTERM");
  setTimeout(() => { if (server.exitCode === null) server.kill("SIGKILL"); }, 1500).unref();
}
server.on("error", stop);
server.once("close", () => {
  try { if (lstatSync(socket).isSocket()) unlinkSync(socket); } catch { /* The engine normally unlinks its own socket. */ }
  process.exit(closing ? 0 : 1);
});
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
process.stdin.once("end", stop);
process.stdin.once("error", stop);
process.stdin.resume();
setTimeout(stop, 110_000).unref();
