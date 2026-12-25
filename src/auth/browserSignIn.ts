/**
 * The sign-in cookie of a folder. Every folder runs its own AMC on its own port, and a browser does not keep cookies apart
 * by port. So the name of the cookie carries the folder, and two open projects do not end each other's sign-in.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { SessionStoreRecord } from "./sessionRecords.js";
import { ofThisFolder, OLD_SESSION_COOKIE, parseCookieHeader, sessionCookie, SESSION_COOKIE_OF_A_FOLDER } from "./sessionTokens.js";

/** A browser sends the cookies of all folders to each of them, and the head of a request may have 16 KB. */
const MOST_FOLDERS = 8;

function cookieNames(header: string | undefined): string[] {
  return (header ?? "").split(";").map(part => part.split("=", 1)[0]!.trim());
}

/** Two cookies of one name cannot be told apart, so a new sign-in refuses them. */
export function doubledSignIn(workspace: string, header: string | undefined): boolean {
  const names = cookieNames(header);
  return [sessionCookie(workspace), OLD_SESSION_COOKIE].some(name => names.filter(one => one === name).length > 1);
}

function cookieLine(name: string, value: string, maxAgeSeconds: number, secure: boolean): string {
  return `${name}=${encodeURIComponent(value)}; HttpOnly${secure ? "; Secure" : ""}; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}`;
}

/** The cookie of an older version goes with the sign-in it belongs to. One of another folder stays. */
function oldToForget(workspace: string, header: string | undefined): string[] {
  const names = cookieNames(header).filter(name => name === OLD_SESSION_COOKIE);
  const old = names.length === 1 ? parseCookieHeader(header, OLD_SESSION_COOKIE) : null;
  return names.length > 1 || (old && ofThisFolder(workspace, old)) ? [OLD_SESSION_COOKIE] : [];
}

export function giveSignIn(workspace: string, req: IncomingMessage, res: ServerResponse, token: string, maxAgeSeconds: number, secure = false): void {
  const own = sessionCookie(workspace), header = req.headers.cookie;
  const others = [...new Set(cookieNames(header))].filter(name => SESSION_COOKIE_OF_A_FOLDER.test(name) && name !== own);
  const forget = [...oldToForget(workspace, header), ...(others.length >= MOST_FOLDERS ? others : [])];
  res.setHeader("set-cookie", [cookieLine(own, token, Math.max(60, maxAgeSeconds), secure), ...forget.map(name => cookieLine(name, "", 0, secure))]);
}

export function clearSignIn(workspace: string, req: IncomingMessage, res: ServerResponse, secure = false): void {
  res.setHeader("set-cookie", [sessionCookie(workspace), ...oldToForget(workspace, req.headers.cookie)].map(name => cookieLine(name, "", 0, secure)));
}

const BROWSERS: readonly [RegExp, string][] = [[/\bEdg(e|A|iOS)?\//, "Edge"], [/\b(Firefox|FxiOS)\//, "Firefox"],
  [/\b(Chrome|CriOS)\//, "Chrome"], [/\bSafari\//, "Safari"]];
const SYSTEMS: readonly [RegExp, string][] = [[/iPhone|iPad|Android|Mobile/, "a phone"], [/Macintosh/, "a Mac"], [/Windows/, "Windows"], [/Linux/, "Linux"]];
const LOOPBACK = new Set(["::1", "127.0.0.1", "::ffff:127.0.0.1"]);

/** Two words that tell sign-ins apart, and whether the browser runs beside AMC. They are for reading and allow nothing. */
export function seenFrom(req: IncomingMessage): Required<Pick<SessionStoreRecord, "seenAs" | "here">> {
  const agent = req.headers["user-agent"] ?? "";
  const word = (list: typeof BROWSERS, other: string) => list.find(([pattern]) => pattern.test(agent))?.[1] ?? other;
  const passedOn = Object.keys(req.headers).some(name => name === "forwarded" || name.startsWith("x-forwarded-"));
  return { seenAs: { browser: word(BROWSERS, "A browser"), system: word(SYSTEMS, "a computer") },
    here: !passedOn && LOOPBACK.has(req.socket.remoteAddress ?? "") };
}
