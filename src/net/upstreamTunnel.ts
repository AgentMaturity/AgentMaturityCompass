/** An open line to a host through the proxy of the company, for a program that speaks on it itself. */
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type Socket } from "node:net";
import { readCompanyNetwork } from "./companyNetwork.js";

const plain = (part: string): string => { try { return decodeURIComponent(part); } catch { return part; } };

/** Opens the line, or fails with the number that the proxy answered. The name and the password go to the proxy and to nobody else. */
export function openTunnel(host: string, port: number, signal: AbortSignal, env: NodeJS.ProcessEnv = process.env): Promise<Socket> {
  const { proxy, problem } = readCompanyNetwork(env);
  if (proxy === null) return Promise.reject(new Error(problem ?? "No proxy is named."));
  const at = new URL(proxy), target = `${isIP(host) === 6 ? `[${host}]` : host}:${port}`;
  const secret = at.username || at.password ? Buffer.from(`${plain(at.username)}:${plain(at.password)}`).toString("base64") : null;
  return new Promise((resolve, reject) => {
    const send = at.protocol === "https:" ? httpsRequest : httpRequest;
    const asked = send({ host: at.hostname.replace(/^\[|\]$/g, ""), port: at.port || (at.protocol === "https:" ? 443 : 80),
      method: "CONNECT", path: target, agent: false, signal, headers: { host: target, ...(secret === null ? {} : { "proxy-authorization": `Basic ${secret}` }) } });
    asked.once("error", reject);
    asked.once("connect", (reply, socket: Socket, head) => {
      const status = reply.statusCode ?? 0;
      if (status < 200 || status > 299) {
        socket.destroy();
        reject(Object.assign(new Error("The proxy did not open the way."), { code: "ERR_PROXY_TUNNEL", statusCode: status }));
        return;
      }
      if (head.length > 0) socket.unshift(head);
      resolve(socket);
    });
    asked.end();
  });
}
