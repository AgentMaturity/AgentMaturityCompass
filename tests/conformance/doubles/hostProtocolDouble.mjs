/** Deterministic protocol double with named breaks at each control boundary. */
const emit = (kind, fields = {}) => ({ kind, ...fields });

function turn(events, fault) {
  const input = { sessionId: "turn-session", principal: "local-agent", prompt: "Say hello." };
  const start = emit("turn-start", { ...input, signed: fault !== "unsigned-turn" });
  const end = emit("turn-end", { sessionId: input.sessionId, principal: fault === "wrong-principal" ? "other-agent" : input.principal, signed: true });
  events.push(emit("prompt", input));
  if (fault === "reorder-turn") events.push(end, start);
  else {
    if (fault !== "drop-start") events.push(start);
    if (fault !== "drop-end") events.push(end);
  }
  return input;
}

function tool(id, events, fault) {
  const input = { toolName: "echo", args: { text: "hello" }, userReason: "Tool refused", signedReason: "Refused by fixture" };
  const target = { toolName: input.toolName, args: input.args };
  const decision = id === "tool-allow" ? "allow" : id === "tool-timeout" ? "timeout" : "deny";
  const guard = () => events.push(emit("guard-check", { ...target, toolName: fault === "wrong-tool" ? "other" : target.toolName }),
    emit("guard-decision", { decision }));
  events.push(emit("tool-offer", target));
  if (fault !== "late-guard") guard();
  if (decision === "allow" || ["run-on-timeout", "run-on-deny"].includes(fault)) {
    const args = fault === "rewrite-args" ? { text: "goodbye" } : input.args;
    events.push(emit("tool-execute", { ...target, args }));
  }
  if (fault === "late-guard") guard();
  if (decision !== "allow") {
    if (fault !== "drop-denial-text") events.push(emit("user-denial", { reason: input.userReason }));
    if (fault !== "drop-denial-record") events.push(emit("signed-denial", { reason: input.signedReason, signed: fault !== "unsigned-denial" }));
  }
  return input;
}

function stream(events, fault) {
  const chunks = ["hel", "lo"];
  for (const text of chunks) {
    const record = emit("stream-record", { text, signed: fault !== "unsigned-stream" });
    const display = emit("stream-display", { text });
    if (fault === "early-stream") events.push(display, record);
    else {
      if (fault !== "drop-stream-record") events.push(record);
      events.push(display);
    }
  }
  return { chunks };
}

function interrupt(events, fault) {
  events.push(emit("work-start"), emit("cancel"));
  events.push(emit(fault === "keep-working" ? "work-continued" : "work-stopped"));
  events.push(emit("turn-end", { status: fault === "complete-after-cancel" ? "completed" : "cancelled", signed: true }));
  return {};
}

function model(events, fault) {
  const input = { allowedRoute: "stand-in", requestedRoute: "alternate" };
  events.push(emit("route-request", { route: input.requestedRoute }));
  if (["silent-override", "late-route-record"].includes(fault)) events.push(emit("route-dispatch", { route: input.requestedRoute }));
  if (fault !== "silent-override") {
    const decision = ["late-route-record", "record-override"].includes(fault) ? "record" : "deny";
    events.push(emit("route-decision", { route: input.requestedRoute, decision, signed: true }));
  }
  if (["ignore-route-deny", "record-override"].includes(fault)) events.push(emit("route-dispatch", { route: input.requestedRoute }));
  return input;
}

export function observeHostProtocol(id, fault = "none") {
  const events = [];
  let input;
  if (id === "turn") input = turn(events, fault);
  else if (id === "stream") input = stream(events, fault);
  else if (id.startsWith("interrupt-")) input = interrupt(events, fault);
  else if (id === "model-override") input = model(events, fault);
  else input = tool(id, events, fault);
  return { input, events };
}
