import type { GatewayConfig } from "./config.js";

export function joinPath(basePathname: string, forwardedPathname: string): string {
  const left = basePathname.endsWith("/") ? basePathname.slice(0, -1) : basePathname;
  const right = forwardedPathname.startsWith("/") ? forwardedPathname : `/${forwardedPathname}`;
  if (!left) {
    return right;
  }
  if (right === "/") {
    return left || "/";
  }
  return `${left}${right}`;
}

export function routePath(pathname: string, route: GatewayConfig["routes"][number]): string {
  if (!route.stripPrefix) {
    return pathname;
  }
  const stripped = pathname.slice(route.prefix.length);
  if (!stripped) {
    return "/";
  }
  return stripped.startsWith("/") ? stripped : `/${stripped}`;
}
