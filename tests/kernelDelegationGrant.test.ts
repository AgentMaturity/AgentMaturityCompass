import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { initWorkspace } from "../src/workspace.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { runComposedTurn, type ComposedTurnOptions } from "../src/kernel/agentLoopRunner.js";
import {
  STUB_PROVIDER_ID,
  STUB_PROVIDER_MODEL,
  stubProviderRoute,
  stubProviderTransport
} from "../src/agent/stubProvider.js";
import { echoToolSeam } from "../src/agent/echoTool.js";
import type { SubagentCapability } from "../src/agent/delegateTool.js";
import { readSessionStoreMarker } from "../src/persistence/openSessionEventStore.js";

/**
 * The kernel builds the delegation capability, because only it can (P6.1a).
 *
 * The capability needs three things that do not exist when a caller builds its
 * toolset: the parent's `SessionService`, so the delegation rows land in the
 * parent's own log; a way to build an `LlmRuntime` bound to a CHILD's session,
 * since `LlmRuntime` captures its session at construction; and the rendered
 * system prompt. So composition is inverted — the kernel builds it, the caller
 * says where it goes.
 */
const PASS = "kernel-delegation-test-passphrase";
const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function setup(): { workspace: string; home: string; credentialsHome: string } {
  process.env["AMC_VAULT_PASSPHRASE"] = PASS;
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-kernel-deleg-")));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-kernel-home-")));
  const credentialsHome = realpathSync(mkdtempSync(join(tmpdir(), "amc-kernel-creds-")));
  dirs.push(workspace, home, credentialsHome);
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  initBudgets(workspace, "default");
  return { workspace, home, credentialsHome };
}

function turnOptions(
  s: ReturnType<typeof setup>,
  extra: Partial<ComposedTurnOptions> = {}
): ComposedTurnOptions {
  return {
    workspace: s.workspace,
    agentId: "default",
    promptProfile: { persona: "You delegate carefully.", amcHome: s.home },
    prompt: "say hello",
    route: {
      providerId: STUB_PROVIDER_ID,
      model: STUB_PROVIDER_MODEL,
      params: { max_tokens: 256, stream: true }
    },
    routes: [stubProviderRoute()],
    transport: stubProviderTransport(),
    tools: echoToolSeam(),
    credentials: { homeDir: s.credentialsHome, env: {}, watch: false, projectDir: null, workspace: null },
    ...extra
  };
}

describe("the kernel hands over what only it has", () => {
  // NOTE: there is deliberately no "grants nothing when the caller did not ask"
  // test here. The first draft had one, and it was vacuous: with no `delegation`
  // option there is no callback to count, so its counter could never move and the
  // assertion could never fail. The absence is structural, not behavioural —
  // `options.delegation === undefined` means the block does not run — and a test
  // that cannot fail is worse than no test.

  it("grants a capability governed as the run's own agent", async () => {
    const s = setup();
    const grants: SubagentCapability[] = [];

    const outcome = await runComposedTurn(
      turnOptions(s, { delegation: { grant: (capability) => { grants.push(capability); } } })
    );

    expect(grants).toHaveLength(1);
    const capability = grants[0]!;
    expect(capability.identity.governedAs, "the run's own id governs its children").toBe("default");
    expect(capability.identity.depth, "a top-level run is the root").toBe(0);
    expect(capability.identity.parent).toBeNull();
    expect(outcome.sessionId.length).toBeGreaterThan(0);
  });

  it("grants before the first turn, so the tool is offered on it", async () => {
    // Granting after the turn would produce a capability nothing could use.
    const s = setup();
    let grantedDuringComposition = false;
    let sawTurn = false;

    await runComposedTurn(
      turnOptions(s, {
        delegation: { grant: () => { grantedDuringComposition = !sawTurn; } },
        onReady: () => { sawTurn = true; }
      })
    );

    expect(grantedDuringComposition, "granted while composing, not after running").toBe(true);
  });

  it("writes the delegation rows into the PARENT's session", async () => {
    // The reason the kernel builds this at all: the rows belong in the log of
    // the run that delegated, and only this function has that session.
    const s = setup();

    // Recorded DURING the run, from inside the grant. The capability's session
    // is the parent's live one, so it is usable exactly while the parent is —
    // a delegation after the parent's turn ended would have nowhere honest to
    // record, and the next test pins that.
    const outcome = await runComposedTurn(
      turnOptions(s, {
        delegation: {
          grant: (capability) => {
            capability.session.recordLoopEvent({
              kind: "delegation-started",
              childRunAs: "researcher",
              childSessionId: "child-x",
              governedAs: "default",
              depth: 1,
              packetId: "packet-x"
            });
          }
        }
      })
    );

    const db = new Database(join(s.workspace, ".amc", "evidence.sqlite"), { readonly: true });
    const rows = db
      .prepare("SELECT session_id FROM evidence_events WHERE event_type = 'agent_delegation_started'")
      .all() as Array<{ session_id: string }>;
    db.close();

    expect(rows.map((r) => r.session_id), "the parent's session, not a new one")
      .toEqual([outcome.sessionId]);
  });

  it("hands over a session that is live only while the run is", async () => {
    // Not a defect: a delegation announced after the parent's turn ended would
    // have nowhere honest to record. The capability's lifetime is the run's.
    const s = setup();
    const grants: SubagentCapability[] = [];
    await runComposedTurn(
      turnOptions(s, { delegation: { grant: (capability) => { grants.push(capability); } } })
    );

    expect(() =>
      grants[0]!.session.recordLoopEvent({
        kind: "delegation-started",
        childRunAs: "late",
        childSessionId: "child-late",
        governedAs: "default",
        depth: 1,
        packetId: "packet-late"
      })
    ).toThrow(/after close/i);
  });

  it("passes a maxDepth the caller chose", async () => {
    const s = setup();
    const grants: SubagentCapability[] = [];

    await runComposedTurn(
      turnOptions(s, {
        delegation: { maxDepth: 1, grant: (capability) => { grants.push(capability); } }
      })
    );

    expect(grants[0]!.maxDepth).toBe(1);
  });
});

describe("the operator's delegation scope reaches the capability", () => {
  it("pins stop conditions before caller mutation during composition", async () => {
    const s = setup(), grants: SubagentCapability[] = [];
    const stops = ["max-turns:2", "timeout-ms:30000"];
    await runComposedTurn(turnOptions(s, { delegation: { stopConditions: stops, grant: capability => {
      stops.splice(0, stops.length, "max-turns:999");
      grants.push(capability);
    } } }));
    expect(grants).toHaveLength(1);
    expect(grants[0]!.stopConditions).toEqual(["max-turns:2", "timeout-ms:30000"]);
    expect(Object.isFrozen(grants[0]!.stopConditions)).toBe(true);
  });

  it("refuses unsupported stops before a session or provider request is created", async () => {
    const s = setup();
    let grants = 0, requests = 0;
    const sessionId = "unsupported-delegation-stops";
    const transport = stubProviderTransport();
    await expect(runComposedTurn(turnOptions(s, { sessionId,
      transport: async request => { requests += 1; return transport(request); },
      delegation: { stopConditions: ["until done"], grant: () => { grants += 1; } }
    }))).rejects.toThrow(/Delegation stop conditions/);
    expect(grants).toBe(0);
    expect(requests).toBe(0);
    const db = new Database(join(s.workspace, ".amc", "evidence.sqlite"), { readonly: true });
    try {
      expect((db.prepare("SELECT COUNT(*) n FROM evidence_events WHERE session_id = ?").get(sessionId) as { n: number }).n).toBe(0);
    } finally { db.close(); }
  });

  it("passes a declared scope through to the grant", async () => {
    // Without this the whole scope chain is unreachable: `delegationScope` is
    // honoured by spawnSubagent, enforced by createDriverRunner and projected as
    // evidence for AMC-2.15 -- and nothing ever set it, because the kernel's
    // grant is the only call site in the codebase and it passed identity,
    // session, runner and maxDepth only. Three layers of enforcement gated on a
    // field no caller could populate.
    const s = setup();
    const grants: SubagentCapability[] = [];

    await runComposedTurn(
      turnOptions(s, {
        delegation: {
          scope: ["READ_ONLY"],
          grant: (capability) => { grants.push(capability); }
        }
      })
    );

    expect(grants[0]!.delegationScope).toEqual(["READ_ONLY"]);
  });

  it("leaves it undefined when the caller declares none", async () => {
    const s = setup();
    const grants: SubagentCapability[] = [];
    await runComposedTurn(
      turnOptions(s, { delegation: { grant: (capability) => { grants.push(capability); } } })
    );
    expect(grants[0]!.delegationScope).toBeUndefined();
  });
});

describe("a caller can supply its own executor", () => {
  it("uses a supplied runner instead of the in-process driver", async () => {
    // The kernel builds `createDriverRunner` because only it can -- that runner
    // needs the parent's session and a child-session-bound LLM factory. A
    // FOREIGN runner needs neither: it spawns a separate process. So the kernel
    // keeps building the in-process one by default, and a caller holding a
    // self-contained executor hands it over.
    const s = setup();
    const grants: SubagentCapability[] = [];
    const marker = async () => ({ ok: true, text: "from the supplied runner" });

    await runComposedTurn(
      turnOptions(s, {
        delegation: { runner: marker, grant: (capability) => { grants.push(capability); } }
      })
    );

    expect(grants[0]!.runner, "the caller's executor, not the driver").toBe(marker);
  });

  it("still builds the in-process driver when none is supplied", async () => {
    const s = setup();
    const grants: SubagentCapability[] = [];
    await runComposedTurn(
      turnOptions(s, { delegation: { grant: (capability) => { grants.push(capability); } } })
    );
    expect(typeof grants[0]!.runner, "a runner is still provided").toBe("function");
  });
});

describe("a JSONL workspace admits one session writer (P0-58)", () => {
  it("refuses an in-process delegation up front, before the parent opens a session", async () => {
    const s = setup();
    const prior = process.env["AMC_SESSION_STORE"];
    process.env["AMC_SESSION_STORE"] = "jsonl";
    try {
      const grants: SubagentCapability[] = [];
      await expect(runComposedTurn(turnOptions(s, { delegation: { grant: (capability) => { grants.push(capability); } } })))
        .rejects.toMatchObject({ name: "SessionStoreSingleWriterError", code: "SESSION_STORE_SINGLE_WRITER",
          message: expect.stringMatching(/delegation.*JSONL.*one session writer/) });
      expect(grants, "no capability was granted").toEqual([]);
      expect(readSessionStoreMarker(s.workspace), "no session store was opened or pinned").toBeNull();
      // A foreign runner spawns its own process and opens no AMC session writer here.
      const marker = async () => ({ ok: true, text: "from the supplied runner" });
      const outcome = await runComposedTurn(turnOptions(s, { delegation: { runner: marker, grant: (capability) => { grants.push(capability); } } }));
      expect(grants).toHaveLength(1);
      expect(readSessionStoreMarker(s.workspace)).toBe("jsonl");
      expect(outcome.sessionId.length).toBeGreaterThan(0);
    } finally {
      if (prior === undefined) delete process.env["AMC_SESSION_STORE"]; else process.env["AMC_SESSION_STORE"] = prior;
    }
  });
});
