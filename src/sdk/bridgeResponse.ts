import type { AMCBridgeResponse } from "./amcClient.js";

// Keep the signed bytes out of JSON logs and object inspection. A fetch
// adapter must not reserialize the parsed value under an unchanged receipt.
const bodies = new WeakMap<object, Uint8Array<ArrayBuffer>>();

export function keepBridgeBytes<T>(out: AMCBridgeResponse<T>, bytes: Uint8Array<ArrayBuffer>): AMCBridgeResponse<T> {
  bodies.set(out, out.body === bytes ? bytes.slice() : bytes);
  return out;
}

export function bridgeFetchResponse(out: AMCBridgeResponse): Response {
  const raw = bodies.get(out);
  const mime = out.contentType?.split(";", 1)[0]?.trim().toLowerCase();
  const contentType = mime && (/^audio\/[a-z0-9.+-]+$/.test(mime) || /^application\/(?:[a-z0-9.+-]+\+)?json$/.test(mime)
    || mime === "application/octet-stream") ? mime : raw ? "application/octet-stream" : "application/json";
  const empty = out.status === 204 || out.status === 205 || out.status === 304;
  const fallback = () => out.body instanceof Uint8Array ? new Uint8Array(out.body) : JSON.stringify(out.body);
  return new Response(empty ? null : raw ?? fallback(), {
    status: out.status,
    headers: {
      "content-type": contentType,
      "x-content-type-options": "nosniff",
      "x-amc-bridge-request-id": out.requestId ?? "",
      "x-amc-correlation-id": out.correlationId ?? "",
      ...(raw && out.receipt && (!empty || raw.length === 0) ? { "x-amc-receipt": out.receipt } : {}),
      ...(out.outputValidation ? { "x-amc-output-validation": out.outputValidation } : {})
    }
  });
}
