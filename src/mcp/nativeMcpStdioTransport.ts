import { spawn, type ChildProcess } from "node:child_process";
import { serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ErrorCode, JSONRPCMessageSchema, type JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { terminateTree, waitForTreeExit } from "../exec/processTree.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";
import { McpExecutableRefused, withVerifiedMcpExecutable, type McpExecutablePin } from "./mcpExecutablePin.js";
import { NATIVE_MCP_SAMPLING_WIRE_BYTES, nativeMcpSamplingId, NativeMcpServerSampling, type NativeMcpSamplingHandler } from "./nativeMcpServerSampling.js";

/** Orderly-exit wait after stdin closes, then the SIGTERM-to-SIGKILL grace for the whole group. */
const CLOSE_GRACE_MS = 2_000;

export interface NativeMcpStdioLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly maxBufferSize: number;
  readonly onStderr: (chunk: Buffer) => void;
  readonly sampling?: NativeMcpSamplingHandler;
  readonly executablePin?: McpExecutablePin;
  readonly onExecutableRefusal?: (error: McpExecutableRefused) => void;
}

/**
 * PXB-03: the server leads its own process group (POSIX only; callers keep the
 * SDK transport on Windows), so close() reaches what a wrapper such as npx, uvx
 * or a shell script started. A tree that survives SIGKILL is a close failure.
 */
export class NativeMcpStdioTransport implements Transport {
  onclose?: Transport["onclose"];
  onerror?: Transport["onerror"];
  onmessage?: Transport["onmessage"];
  private child?: ChildProcess;
  private readonly sampling: NativeMcpServerSampling;
  private readonly parts: Buffer[] = [];
  private bufferedBytes = 0;
  private closing?: Promise<void>;
  // An orderly close keeps reading until the child closes, so a result the server already sent is still
  // received (and reported as executed and discarded); only a stream failure stops reading at once.
  private failed = false;
  private entryKept?: () => boolean;

  constructor(private readonly launch: NativeMcpStdioLaunch) {
    this.sampling = new NativeMcpServerSampling(launch.sampling, message => this.sendSampling(message));
  }

  get samplingConfigured(): boolean { return this.sampling.configured; }
  activateSampling(): void { this.sampling.activate(); }

  start(): Promise<void> {
    if (this.child) return Promise.reject(new Error("MCP stdio transport already started"));
    return new Promise((resolve, reject) => {
      const child = withVerifiedMcpExecutable(this.launch, this.launch.executablePin, ({ command, args, fd, entryKept }) => {
        this.entryKept = entryKept;
        return spawn(fd === undefined ? command : "/proc/self/fd/3", [...args], { cwd: this.launch.cwd, env: { ...this.launch.env },
          argv0: this.launch.command, stdio: ["pipe", "pipe", "pipe", ...(fd === undefined ? [] : [fd])],
          shell: false, detached: true, windowsHide: true });
      }, this.launch.onExecutableRefusal);
      this.child = child;
      child.once("error", error => { reject(error); this.onerror?.(error); });
      child.once("spawn", () => resolve());
      child.once("exit", () => this.sampling.close());
      child.once("close", () => { this.sampling.close(); this.onclose?.(); });
      child.stdin?.on("error", error => this.onerror?.(error));
      child.stdout?.on("error", error => this.onerror?.(error));
      child.stderr?.on("data", (chunk: Buffer) => this.launch.onStderr(chunk));
      child.stdout?.on("data", (chunk: Buffer) => this.receiveChunk(chunk));
    });
  }

  private receiveChunk(chunk: Buffer): void {
    if (this.failed) return;
    if (this.bufferedBytes + chunk.length > this.launch.maxBufferSize) {
      this.fail(new Error(`MCP stdio buffer exceeds ${this.launch.maxBufferSize} bytes`));
      return;
    }
    for (let start = 0; start < chunk.length && !this.failed;) {
      const end = chunk.indexOf(0x0a, start);
      const part = chunk.subarray(start, end < 0 ? chunk.length : end);
      if (end < 0) { this.parts.push(part); this.bufferedBytes += part.length; return; }
      const frame = this.parts.length ? Buffer.concat([...this.parts, part], this.bufferedBytes + part.length) : part;
      this.clearFrame();
      this.receiveFrame(frame);
      start = end + 1;
    }
  }

  /** Asked at the first answer: the program has read its entry file by then, and that must be the file that AMC checked. */
  private entrySwapped(): boolean {
    const kept = this.entryKept;
    this.entryKept = undefined;
    if (kept === undefined || kept()) return false;
    const refusal = new McpExecutableRefused("mcp-executable-mismatch", "script-path");
    this.launch.onExecutableRefusal?.(refusal);
    this.fail(refusal);
    return true;
  }

  private receiveFrame(frame: Buffer): void {
    if (this.entrySwapped()) return;
    const text = frame.toString("utf8");
    let raw: unknown;
    try { raw = JSON.parse(text); }
    catch { this.onerror?.(new Error("MCP stdio returned invalid JSON")); return; }
    let sampling = false;
    let id: ReturnType<typeof nativeMcpSamplingId>;
    if (raw && typeof raw === "object" && "method" in raw && "id" in raw) {
      sampling = raw.method === "sampling/createMessage";
      if (sampling) id = nativeMcpSamplingId(raw.id);
      if (sampling && frame.length > NATIVE_MCP_SAMPLING_WIRE_BYTES) {
        this.sampling.reject(id, ErrorCode.InvalidParams, "MCP sampling request exceeds its wire size limit");
        return;
      }
      try {
        if (!frame.equals(Buffer.from(text, "utf8"))) throw new Error("Invalid UTF-8");
        assertNoDuplicateJsonKeys(text);
        JSON.parse(text, (key, value: unknown) => {
          if (key === "__proto__") throw new Error("Prototype field is not allowed");
          return value;
        });
      } catch {
        this.sampling.reject(undefined, ErrorCode.InvalidRequest, "MCP stdio request contains invalid or ambiguous JSON");
        return;
      }
    }
    const message = JSONRPCMessageSchema.safeParse(raw);
    if (!message.success) {
      if (sampling) this.sampling.reject(id, ErrorCode.InvalidRequest, id === undefined ? "Invalid MCP sampling request ID" : "Invalid MCP sampling request");
      else this.onerror?.(new Error("MCP stdio returned an invalid JSON-RPC message"));
      return;
    }
    if (!this.sampling.receive(message.data)) this.onmessage?.(message.data);
  }

  private clearFrame(): void { this.parts.length = 0; this.bufferedBytes = 0; }

  private fail(error: Error): void {
    this.failed = true;
    this.clearFrame();
    this.onerror?.(error);
    void this.close().catch(closeError => this.onerror?.(closeError as Error));
  }

  private sendSampling(message: JSONRPCMessage): void {
    if (this.child?.stdin?.writableNeedDrain) {
      this.fail(new Error("MCP stdio server is not reading sampling replies"));
      return;
    }
    void this.send(message).catch(() => {
      if (!this.closing && this.child?.exitCode === null) this.fail(new Error("Could not send MCP sampling reply"));
    });
  }

  send(message: JSONRPCMessage): Promise<void> {
    const stdin = this.child?.stdin;
    if (!stdin || this.closing) return Promise.reject(new Error("Not connected"));
    return new Promise((resolve, reject) => stdin.write(serializeMessage(message), error => error ? reject(error) : resolve()));
  }

  close(): Promise<void> {
    this.sampling.close();
    this.closing ??= (async () => {
      const child = this.child;
      if (!child) return;
      try { child.stdin?.end(); } catch { /* Already closed. */ }
      if (child.exitCode === null && child.signalCode === null) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, CLOSE_GRACE_MS);
          child.once("exit", () => { clearTimeout(timer); resolve(); });
        });
      }
      // The direct child may have exited on EOF while a grandchild keeps the group alive.
      const cancel = terminateTree(child, CLOSE_GRACE_MS);
      try {
        if (!await waitForTreeExit(child, 2 * CLOSE_GRACE_MS)) throw new Error("MCP stdio server process tree did not exit after SIGTERM and SIGKILL");
      } finally { cancel(); }
    })();
    return this.closing;
  }
}
