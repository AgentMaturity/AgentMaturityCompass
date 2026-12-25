import type { IncomingMessage, ServerResponse } from "node:http";
import { expect, it, vi } from "vitest";
import { handleWorkRoute } from "../../src/api/workRouter.js";
import * as budgets from "../../src/budgets/budgets.js";
import { removeWorkspace, runPlainStubSession, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";

it("uses the signed budget status and reuses its counts within a minute", async () => {
  const workspace = stubWorkspace("limits-");
  try {
    await runPlainStubSession(workspace, "one");
    const expected = budgets.evaluateBudgetStatus(workspace, "default");
    const reads = vi.spyOn(budgets, "fleetBudgetStatuses");
    const path = "/api/v1/console/limits-today";
    for (let n = 0; n < 2; n++) {
      let body = "";
      const res = { writeHead() {}, end(text: string) { body = text; } } as unknown as ServerResponse;
      expect(await handleWorkRoute(path, "GET", { url: path + "?agentId=default" } as IncomingMessage, res, workspace)).toBe(true);
      expect(JSON.parse(body)).toMatchObject({ ok: true, data: { agentId: "default", usage: { daily: expected.usage.daily } } });
    }
    expect(reads).toHaveBeenCalledTimes(1);
  } finally { vi.restoreAllMocks(); removeWorkspace(workspace); }
}, 60_000);
