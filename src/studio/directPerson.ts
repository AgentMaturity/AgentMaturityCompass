import type { IncomingMessage } from "node:http";

/** Lane 6 changes eligibility here when a local person may chat before account setup.
 * Keep host, socket, forwarding and same-origin checks for every local identity.
 * Only a read may omit Origin. The caller still checks the session, demo and write authority. */
export function isDirectPerson(req: IncomingMessage, principal: { authSource: string; roles: readonly string[] },
  role: "OWNER" | "APPROVER"): boolean {
  const { host, origin } = req.headers;
  const socket = req.socket;
  const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];
  return principal.authSource === "LOCAL_USER" && principal.roles.includes(role)
    && local.includes(socket?.remoteAddress ?? "") && local.includes(socket?.localAddress ?? "")
    && ["127.0.0.1", "localhost", "[::1]"].some(name => host === name + ":" + socket.localPort)
    && ((req.method === "GET" && origin === undefined) || origin === "http://" + host)
    && !Object.keys(req.headers).some(key => key === "forwarded" || key.startsWith("x-forwarded-"));
}
