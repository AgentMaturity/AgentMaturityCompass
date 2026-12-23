import type { IncomingMessage } from "node:http";

/** Host, socket, forwarding and same-origin checks for every local identity: an owner, a reviewer, or the person of this computer (OPERATOR).
 * Only a read may omit Origin. `socket`: the address kept while the connection was open, for work that goes on after the person left the page. The caller still checks the session, the mark of this computer, demo and write authority. */
export function isDirectPerson(req: IncomingMessage, principal: { authSource: string; roles: readonly string[] },
  role: "OWNER" | "APPROVER" | "OPERATOR",
  socket: Pick<IncomingMessage["socket"], "remoteAddress" | "localAddress" | "localPort"> = req.socket): boolean {
  const { host, origin } = req.headers;
  const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];
  return principal.authSource === "LOCAL_USER" && principal.roles.includes(role)
    && local.includes(socket?.remoteAddress ?? "") && local.includes(socket?.localAddress ?? "")
    && ["127.0.0.1", "localhost", "[::1]"].some(name => host === name + ":" + socket.localPort)
    && ((req.method === "GET" && origin === undefined) || origin === "http://" + host)
    && !Object.keys(req.headers).some(key => key === "forwarded" || key.startsWith("x-forwarded-"));
}
