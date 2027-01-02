import { randomBytes } from "node:crypto";
import { afterEach, expect, test } from "vitest";
import { initToolsConfig } from "../../src/toolhub/toolhubValidators.js";
import { loadOriginPolicy } from "../../src/tools/builtin/nativeToolBreadth/originPolicy.js";
import { ToolPipeline } from "../../src/tools/toolPipeline.js";
import { ToolRegistry } from "../../src/tools/toolRegistry.js";
import type { ToolExecution } from "../../src/tools/toolTypes.js";
import {
  bindSearchCredential, dispatchWithSecretScope, mintSecretToken, resolveSecretToken,
  SecretsBroker, withSearchCredential,
} from "../../src/vault/secretsBroker.js";
import { cleanupGovernanceFixtures, governanceFixture } from "../governor/governanceFixture.js";

const LOADED_MS = 120_000;
const scope = { agentId: "default", ref: "INDEX_SEARCH", origin: "https://index.invalid" };
const other = "https://other.invalid";
const value = () => randomBytes(24).toString("hex");

afterEach(cleanupGovernanceFixtures);

test("deletion removes a stored value and expired references cannot be resolved again", () => {
  const broker = new SecretsBroker();
  broker.storeSecret("search", value());
  expect(broker.deleteSecret("search")).toBe(true);
  expect(broker.deleteSecret("search")).toBe(false);
  expect(broker.retrieveSecret("search", "reader")).toBeNull();
  const token = mintSecretToken("search", "test", 0);
  expect(resolveSecretToken(token.tokenId)).toBeNull();
  expect(resolveSecretToken(token.tokenId)).toBeNull();
}, LOADED_MS);

test("search grants are bound to a single agent and exact destination until revoked", async () => {
  const { workspace } = governanceFixture();
  for (const invalid of [{ agentId: "bad/id" }, { ref: "a".repeat(129) }, { ref: "bad ref" }]) {
    await expect(bindSearchCredential(workspace, { ...scope, ...invalid }, value())).rejects.toThrow("valid agent ID");
  }
  for (const [origin, reason] of [
    ["invalid", "HTTPS origin"], ["http://index.invalid", "needs HTTPS"],
    [scope.origin + "/search", "without a path"],
  ] as const) {
    await expect(bindSearchCredential(workspace, { ...scope, origin }, value())).rejects.toThrow(reason);
  }
  await expect(bindSearchCredential(workspace, scope, "short")).rejects.toThrow("opaque bearer");
  await expect(bindSearchCredential(workspace, { ...scope, origin: scope.origin + "/" }, value()))
    .resolves.toEqual({ stored: true, origin: scope.origin });
  const moved = { ...scope, origin: other };
  await expect(bindSearchCredential(workspace, moved, value())).rejects.toThrow("Revoke the earlier");
  await expect(bindSearchCredential(workspace, moved, null)).rejects.toThrow("Revoke the earlier");
  await expect(bindSearchCredential(workspace, { ...moved, agentId: "second" }, value())).resolves.toMatchObject({ stored: true });
  await expect(bindSearchCredential(workspace, scope, null)).resolves.toEqual({ removed: true, origin: scope.origin });
  await expect(bindSearchCredential(workspace, moved, value())).resolves.toEqual({ stored: true, origin: other });
}, LOADED_MS);

test("a scoped dispatch records before sending, rejects echoes and expires on return or throw", async () => {
  const { workspace, ledger, sessionId } = governanceFixture();
  const token = value();
  await bindSearchCredential(workspace, scope, token);
  initToolsConfig(workspace, { tools: { version: 1, denyByDefault: true, allowedTools: [{
    name: "web_search", actionClass: "NETWORK_EXTERNAL",
    allow: { searchCredential: scope.ref, hostAllowlist: [scope.origin, other] },
  }] } });
  const policy = loadOriginPolicy(workspace, "web_search");
  const events: string[] = [];
  const url = new URL("/search?q=one&format=json", scope.origin);
  let captured: ToolExecution | undefined;
  const destination = (mode: string) => {
    if (mode === "wrong") return new URL("/search?q=one&format=json", other);
    if (mode === "unlisted") return new URL("/search?q=one&format=json", "https://unlisted.invalid");
    return url;
  };
  const search = (execution: ToolExecution, mode: string) => withSearchCredential({
    execution,
    record: (_call, meta) => {
      events.push("record");
      if (mode === "unrecorded") return "";
      return ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "audit",
        meta: { ...meta }, payload: JSON.stringify(meta), payloadExt: "json" });
    },
  }, destination(mode), policy, async authorization => {
    events.push(authorization === "Bearer " + token ? "authorized" : "wrong credential");
    const escaped = "\\u00" + token.charCodeAt(0).toString(16) + token.slice(1);
    const body = mode === "escaped" ? '{"text":"' + escaped + '"}' : mode === "echo" ? token : '{"ok":true}';
    return { contentType: mode === "header" ? token : "application/json", body: Buffer.from(body) };
  });
  const registry = new ToolRegistry();
  registry.define({
    name: "web_search", actionClass: "NETWORK_EXTERNAL", description: "Fixture search",
    body: async execution => {
      captured = execution;
      await search(execution, String(execution.arguments.query));
      return { ok: true, output: "received" };
    },
  });
  const pipeline = new ToolPipeline({ workspace, registry });
  const run = (query: string) => pipeline.execute({ name: "web_search", agentId: scope.agentId,
    requestedMode: "EXECUTE", arguments: { query } });
  expect(await run("normal")).toMatchObject({ ok: true, output: "received" });
  expect(events).toEqual(["record", "authorized"]);
  const prior = captured!;
  await expect(search(prior, "normal")).rejects.toThrow("active grant");
  expect(() => dispatchWithSecretScope(prior, () => { throw new Error("interrupted"); }, () => true)).toThrow("interrupted");
  await expect(search(prior, "normal")).rejects.toThrow("active grant");
  for (const destination of ["unlisted", "wrong"]) {
    const denied = await run(destination);
    expect(denied.ok).toBe(false);
    expect(denied.output).toContain("active grant");
  }
  expect((await run("unrecorded")).ok).toBe(false);
  expect(events).toEqual(["record", "authorized", "record"]);
  for (const mode of ["echo", "escaped", "header"]) {
    const result = await run(mode);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result).includes(token)).toBe(false);
    expect(result.output).toContain("protected material");
  }
  expect(events.filter(event => event === "authorized")).toHaveLength(4);
  await bindSearchCredential(workspace, scope, null);
  expect((await run("revoked")).ok).toBe(false);
  expect(events).toHaveLength(9);
  expect(JSON.stringify(ledger.getAllEvents()).includes(token)).toBe(false);
}, LOADED_MS);
