/** Plain http is loopback only: literal 127.x or [::1]; `localhost` can resolve elsewhere and is not accepted. */
export function isLoopbackHttp(url: URL): boolean {
  return url.protocol === "http:" && (url.hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(url.hostname));
}
