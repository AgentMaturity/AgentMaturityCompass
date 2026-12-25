/** Connector credentials and backup keys cannot double as generic secrets. */
export function reservedConnectionKey(key: string): boolean {
  try {
    const normalized = decodeURIComponent(key).trim().replaceAll("\\", "/").replace(/^\/+/, "");
    return /^(?:connection-history\/|integrations\/[^/]+\/)/i.test(normalized);
  } catch { return true; }
}
