export class WorkspaceRuntimeClosingError extends Error {
  constructor() { super("Workspace routing is stopping; new runtime admission is closed."); }
}

/** Own both pending starts and ready runtimes, so concurrent requests cannot hide a second server. */
export class WorkspaceRuntimeRegistry<T extends { close(): Promise<void> }> {
  private readonly starts = new Map<string, Promise<T>>();
  private readonly writes = new Map<string, Set<Promise<unknown>>>();
  private readonly draining = new Map<string, Promise<void>>();
  private stopping = false;
  private shutdown: Promise<void> | undefined;

  get closing(): boolean { return this.stopping; }

  blocked(workspaceId: string): boolean {
    return this.stopping || this.draining.has(workspaceId);
  }

  /** Host sessions can be signed without starting the workspace API. Admission
   * closes synchronously, and pending signers settle before a move. */
  async withSessionWrite<R>(workspaceId: string, write: () => Promise<R>): Promise<R> {
    if (this.blocked(workspaceId)) throw new WorkspaceRuntimeClosingError();
    const pending = this.writes.get(workspaceId) ?? new Set<Promise<unknown>>();
    this.writes.set(workspaceId, pending);
    const operation = Promise.resolve().then(write);
    pending.add(operation);
    try { return await operation; }
    finally {
      pending.delete(operation);
      if (pending.size === 0) this.writes.delete(workspaceId);
    }
  }

  getOrCreate(workspaceId: string, factory: () => Promise<T>): Promise<T> {
    if (this.blocked(workspaceId)) return Promise.reject(new WorkspaceRuntimeClosingError());
    const existing = this.starts.get(workspaceId);
    if (existing) return existing;
    // Store the promise before invoking the factory, including reentrant/microtask callers.
    const pending = Promise.resolve().then(() => {
      if (this.stopping) throw new WorkspaceRuntimeClosingError();
      return factory();
    });
    this.starts.set(workspaceId, pending);
    void pending.catch(() => {
      if (!this.stopping && this.starts.get(workspaceId) === pending) this.starts.delete(workspaceId);
    });
    return pending;
  }

  /** Drain just this workspace and keep admission closed through a synchronous archive.
   * A failed close stays quarantined and is reported again during host shutdown. */
  async withStoppedWorkspace<R>(workspaceId: string, publish: () => R): Promise<R> {
    if (this.blocked(workspaceId)) throw new WorkspaceRuntimeClosingError();
    const pending = this.starts.get(workspaceId);
    this.starts.delete(workspaceId);
    const drained = Promise.resolve().then(async () => {
      await Promise.allSettled(this.writes.get(workspaceId) ?? []);
      if (!pending) return;
      const runtime = await pending.catch(() => undefined);
      if (runtime) await runtime.close();
    });
    this.draining.set(workspaceId, drained);
    await drained;
    try {
      if (this.stopping) throw new WorkspaceRuntimeClosingError();
      return publish();
    } finally {
      this.draining.delete(workspaceId);
    }
  }

  close(): Promise<void> {
    if (this.shutdown) return this.shutdown;
    this.stopping = true;
    this.shutdown = (async () => {
      await Promise.allSettled([...this.writes.values()].flatMap(pending => [...pending]));
      const started = await Promise.allSettled([...this.starts.values()]);
      const outcomes = await Promise.allSettled([...this.draining.values(), ...started.flatMap(result =>
        result.status === "fulfilled" ? [Promise.resolve().then(() => result.value.close())] : [])]);
      this.starts.clear();
      if (outcomes.some(result => result.status === "rejected")) {
        throw new Error("A workspace runtime did not close cleanly; inspect its process before restarting Studio.");
      }
    })();
    return this.shutdown;
  }
}
