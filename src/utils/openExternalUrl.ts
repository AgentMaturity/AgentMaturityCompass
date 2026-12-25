import { spawn } from "node:child_process";

/** Opens an address in the browser of this computer. False when that cannot be started. */
export function openExternalUrl(url: string): boolean {
  const platform = process.platform;
  const command = platform === "darwin" ? "open" : platform === "win32" ? "cmd" : "xdg-open";
  const args = platform === "win32" ? ["/c", "start", "", url.replaceAll("&", "^&")] : [url]; // cmd ends a line at a bare &
  try {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    // A computer without that program answers later. The address stands on the screen, so AMC goes on.
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}
