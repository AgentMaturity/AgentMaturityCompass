import { isIP } from "node:net";

/** Somebody works on this computer from another one, over SSH. */
export const overSsh = (env: NodeJS.ProcessEnv): boolean => Boolean(env.SSH_TTY || env.SSH_CONNECTION || env.SSH_CLIENT);

/** The line for the computer in front of the person. A start link names its own port, so the port is the same on both sides. */
export function sshCommand(port: number, env: NodeJS.ProcessEnv): string {
  const server = env.SSH_CONNECTION?.trim().split(/\s+/)[2] ?? "";
  return `ssh -L ${port}:127.0.0.1:${port} ${/^\w[\w.-]{0,63}$/.test(env.USER ?? "") ? env.USER : "you"}@${isIP(server) === 0 ? "server" : server}`;
}

/** What to do with a link of this AMC on the computer in front of the person. Nothing when they sit at this computer. */
export function openFromAnother(base: string, env: NodeJS.ProcessEnv = process.env): string[] {
  if (!overSsh(env)) return [];
  const port = Number(new URL(base).port);
  return [`On the computer in front of you, type: ${sshCommand(port, env)}`,
    "Then open the link above there. Instead of the address after the @ you can use the name that you typed to get here.",
    `Is port ${port} in use on that computer? Start AMC on another port: amc down, then AMC_STUDIO_PORT=${port === 3300 ? 3301 : 3300} amc.`];
}
