import { ErrorCode, type JSONRPCMessage, type JSONRPCRequest } from "@modelcontextprotocol/sdk/types.js";

const METHOD = "sampling/createMessage";
const MAX_IDS = 128;
const MAX_ID_BYTES = 128;
export const NATIVE_MCP_SAMPLING_WIRE_BYTES = 64 * 1024;

export interface NativeMcpSamplingHandler {
  readonly enabled: boolean;
  noteDisabled(): void;
  handle(params: unknown, signal: AbortSignal, redactServer?: (text: string) => string): Promise<Record<string, unknown>>;
}

/** Only use fixed local refusal messages. Other errors are hidden from the server. */
export class NativeMcpSamplingRefused extends Error {
  constructor(message: string, readonly code: -32601 | -32602 | -32003 = -32003) { super(message); }
}

type RequestId = JSONRPCRequest["id"];

export function nativeMcpSamplingId(value: unknown): RequestId | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && Buffer.byteLength(value) <= MAX_ID_BYTES) return value;
  return undefined;
}

/** Unsupported transports keep the SDK's existing method-not-found response and record disabled sampling. */
export function refuseNativeMcpServerRequest(method: string, noteDisabled: () => void): never {
  if (method === METHOD) {
    try { noteDisabled(); }
    catch { throw Object.assign(new Error("MCP sampling refusal could not be recorded"), { code: ErrorCode.InternalError }); }
  }
  throw Object.assign(new Error("Method not found"), { code: ErrorCode.MethodNotFound });
}

/** One stdio connection. Sampling never reaches the SDK's request handlers or task machinery. */
export class NativeMcpServerSampling {
  private readonly seen = new Set<RequestId>();
  private readonly running = new Map<RequestId, AbortController>();
  private active = false;
  private closed = false;
  private disabledNoted = false;

  constructor(private readonly handler: NativeMcpSamplingHandler | undefined, private readonly send: (message: JSONRPCMessage) => void) {}

  get configured(): boolean { return this.handler?.enabled === true; }
  activate(): void { this.active = this.configured && !this.closed; }

  close(): void {
    this.closed = true;
    for (const controller of this.running.values()) controller.abort();
    this.running.clear();
  }

  reject(id: RequestId | undefined, code: number, message: string): void {
    if (!this.closed) this.send({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), error: { code, message } });
  }

  receive(message: JSONRPCMessage): boolean {
    if (!("method" in message)) return false;
    if (message.method === "notifications/cancelled" && !("id" in message)) {
      const id = nativeMcpSamplingId(message.params?.requestId);
      if (id === undefined || !this.seen.has(id)) return false;
      this.running.get(id)?.abort();
      return true;
    }
    if (message.method !== METHOD) return false;
    if ("id" in message && !this.closed) this.request(message);
    return true;
  }

  private request(request: JSONRPCRequest): void {
    const id = nativeMcpSamplingId(request.id);
    if (id === undefined) { this.reject(undefined, ErrorCode.InvalidRequest, "Invalid MCP sampling request ID"); return; }
    if (!this.handler || !this.active) {
      if (this.configured && this.seen.size < MAX_IDS) this.seen.add(id);
      try {
        if (!this.disabledNoted) { this.disabledNoted = true; this.handler?.noteDisabled(); }
      } catch {
        this.reject(id, ErrorCode.InternalError, "MCP sampling refusal could not be recorded");
        return;
      }
      this.reject(id, ErrorCode.MethodNotFound, "Method not found");
      return;
    }
    if (this.seen.has(id)) {
      this.running.get(id)?.abort();
      this.reject(id, ErrorCode.InvalidRequest, "MCP sampling request ID was already used");
      return;
    }
    if (this.seen.size >= MAX_IDS) { this.reject(id, -32003, "MCP sampling request limit reached"); return; }
    this.seen.add(id);
    const controller = new AbortController();
    this.running.set(id, controller);
    void this.run(this.handler, id, request.params, controller.signal);
  }

  private async run(handler: NativeMcpSamplingHandler, id: RequestId, params: unknown, signal: AbortSignal): Promise<void> {
    try {
      const result = await handler.handle(params, signal);
      if (!signal.aborted && !this.closed) this.send({ jsonrpc: "2.0", id, result });
    } catch (error) {
      if (!signal.aborted && !this.closed) {
        if (error instanceof NativeMcpSamplingRefused) this.reject(id, error.code, error.message);
        else this.reject(id, ErrorCode.InternalError, "MCP sampling failed");
      }
    } finally {
      this.running.delete(id);
    }
  }
}
