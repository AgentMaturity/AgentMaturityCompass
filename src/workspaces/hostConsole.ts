import type { ServerResponse } from "node:http";
import { serveConsolePath } from "../console/consoleServer.js";

/**
 * The host console (LIVE-RUNTIME-15): its page and the host event hub, kept out of the router. A company signs in on the
 * same page as everybody else (login.js), which then lists the workspaces. Their names are host-admin input: the page
 * escapes them and carries the console's CSP (no inline script), so a crafted name cannot script another person's browser.
 */
interface HostEventPayload {
  type: string;
  ts: number;
  workspaceId?: string;
  summaryHash?: string;
  version?: number;
}

export class HostSseHub {
  private readonly clients = new Set<ServerResponse>();

  add(res: ServerResponse): void {
    this.clients.add(res);
  }

  remove(res: ServerResponse): void {
    this.clients.delete(res);
  }

  emit(event: HostEventPayload): void {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of this.clients) {
      try {
        res.write(payload);
      } catch {
        this.clients.delete(res);
      }
    }
  }

  closeAll(): void {
    for (const res of this.clients) {
      try {
        res.end();
      } catch {
        // noop
      }
    }
    this.clients.clear();
  }
}

/** Serves /host/console (redirect), the sign-in page of the console and its files; false for any other path. */
export function serveHostConsole(pathname: string, res: ServerResponse): boolean {
  if (pathname === "/host/console") {
    res.writeHead(302, { location: "/host/console/host.html" }).end();
    return true;
  }
  if (pathname === "/host/console/host.html") return serveConsolePath("/console/login", res);
  if (pathname.startsWith("/host/console/assets/")) return serveConsolePath(pathname.slice("/host".length), res, "/host/console");
  return false;
}
