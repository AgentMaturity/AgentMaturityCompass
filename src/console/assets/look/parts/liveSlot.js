// Visible windows also share a browser's six HTTP connections. Keep room for ordinary requests
// and one supervised helper. A window without a slot still reads the same state on its timer.
export function liveSlot(connect, unavailable, helper = false) {
  let closed = false, release, stream;
  const open = () => {
    if (closed) return;
    try { stream = connect(); } catch { unavailable(); }
  };
  const locks = globalThis.navigator?.locks;
  if (!locks) open();
  else {
    const trySlot = index => locks.request("amc-live-" + index, { ifAvailable: true }, lock => {
      if (closed) return;
      if (!lock) return index > 0 ? trySlot(index - 1) : unavailable();
      open();
      if (stream && !closed) return new Promise(done => { release = done; });
    });
    void trySlot(helper ? 4 : 3).catch(() => { if (!closed) unavailable(); });
  }
  return () => { closed = true; stream?.close(); release?.(); };
}
