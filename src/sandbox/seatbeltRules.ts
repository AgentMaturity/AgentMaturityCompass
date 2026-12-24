/**
 * Seatbelt rules shared by the generic profile (seatbeltBackend.ts) and the native shell profile
 * (seatbeltNativeShell.ts). Measured on macOS 26.6.2 with /bin/sh, git, node and curl.
 */

/** SBPL string literals: only backslash and quote need escaping. */
export function sbplString(value: string): string {
  return value.split("\\").join("\\\\").split("\"").join("\\\"");
}

/** The only Mach services the shell may look up: temp-dir helper, logging, notifications, user and group lookups. */
const MACOS_MACH_SERVICES = ["com.apple.bsd.dirhelper", "com.apple.logd", "com.apple.system.notification_center",
  "com.apple.system.opendirectoryd.libinfo", "com.apple.system.opendirectoryd.membership"] as const;

/** Launchers denied by path as well, in case a later macOS reaches them without a Mach lookup. */
const LAUNCHERS = ["/usr/bin/open", "/usr/bin/osascript", "/bin/launchctl", "/usr/bin/at"] as const;

/** All networking denied, Unix sockets included (so DNS through mDNSResponder too); with a proxy, only its localhost port. */
export function seatbeltNetworkRules(proxyPort: number | null): string[] {
  return ["(deny network*)", ...(proxyPort === null ? [] : [`(allow network-outbound (remote ip "localhost:${proxyPort}"))`])];
}

/**
 * Socket files and pipes in the folders that a command may change, by their kind, so that one which appears later is closed
 * as well. A command cannot move, rename or write into them; reading a pipe would take the words of the program outside.
 */
export function seatbeltSocketFileRules(roots: readonly string[]): string[] {
  return roots.flatMap(root => [`(deny file-write* (require-all (subpath "${sbplString(root)}") (vnode-type SOCKET)))`,
    `(deny file-read* file-write* (require-all (subpath "${sbplString(root)}") (vnode-type FIFO)))`]);
}

/** Socket files in the folder that AMC made for this one command, and nowhere else. Follows `(deny network*)`. */
export function seatbeltOwnSocketRules(privateTmp: string): string[] {
  const own = `unix-socket (subpath "${sbplString(privateTmp)}")`;
  return [`(allow network-bind (local ${own}))`, `(allow network-inbound (local ${own}))`, `(allow network-outbound (remote ${own}))`];
}

/** Rules that stop a command asking launchd, LaunchServices, another app or an XPC service to act (or fetch) for it. */
export const SEATBELT_NO_OUTSIDE_HELPERS: readonly string[] = [
  ";; Nothing may ask launchd, LaunchServices or another app to start a process outside this profile.",
  "(deny mach-lookup)",
  `(allow mach-lookup (global-name ${MACOS_MACH_SERVICES.map(name => `"${name}"`).join(" ")}))`,
  "(deny lsopen)",
  "(deny appleevent-send)",
  "(deny job-creation)",
  `(deny process-exec ${LAUNCHERS.map(path => `(literal "${path}")`).join(" ")})`
];

