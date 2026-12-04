import { withTrialDispatchAuthority } from "../experiments/trialDispatchAuthority.js";
import { realpathSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { sessionFromRequest } from "../auth/authApi.js";
import { verifyTrustConfigSignature } from "../trust/trustConfig.js";
import {
  experimentRunCliAsync,
  trialBudgetSpec,
} from "../experiments/experimentCli.js";
import { ExperimentInputError } from "../experiments/experimentRunner.js";
import { TrialResumeConflict } from "../experiments/trialResume.js";
import { ControlFileLockError } from "../lifecycle/controlFileLock.js";
import { planRequiresPrincipal } from "../tools/guards/compiledPolicyGuard.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import {
  assertNativeBrowserAdmission,
  nativeCsrfTokenForSession,
  NativeAdmissionError,
} from "./nativeAdmission.js";

export const coordinatedTrialRequest = z.strictObject({
  agentId: z.string().min(1).max(128).optional(),
  mode: z.enum(["supervise", "sandbox"]).optional(),
  executeTrials: z.strictObject({
    resumeKey: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/),
    providerId: z.string().min(1).max(128),
    model: z.string().min(1).max(256).optional(),
    maxSteps: z.number().int().positive().optional(),
    limits: z
      .strictObject({
        maxExecutions: z.number().int().positive().optional(),
        concurrency: z.number().int().min(1).max(8).optional(),
        trialTimeoutMs: z.number().int().positive().optional(),
      })
      .optional(),
    budget: trialBudgetSpec.optional(),
  }),
});

function coordinatorBinding(workspace: string, operator: string) {
  const state = realpathSync(join(workspace, ".amc"));
  const node = statSync(state, { bigint: true });
  return sha256Hex(
    canonicalize([
      "studio-trial-coordinator/v1",
      operator,
      hostname(),
      state,
      node.dev.toString(),
      node.ino.toString(),
    ])
  );
}

export async function runCoordinatedStudioTrial(input: {
  req: IncomingMessage;
  res: ServerResponse;
  workspace: string;
  origins: readonly string[];
  experimentId: string;
  body: unknown;
}) {
  const { req, res, workspace } = input;
  function send(status: number, value: unknown) {
    if (res.destroyed) return;
    res.writeHead(status, {
      "content-type": "application/json",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(JSON.stringify(value));
  }
  function admit() {
    const { ok, payload, authSource } = sessionFromRequest({ workspace, req });
    if (
      !ok ||
      !payload ||
      authSource !== "LOCAL_USER" ||
      payload.userId === "local-demo" ||
      payload.roles.includes("AGENT") ||
      !payload.roles.some((role) => role === "OWNER" || role === "OPERATOR") ||
      !verifyTrustConfigSignature(workspace).valid
    )
      throw new NativeAdmissionError(
        403,
        "TRIAL_ACTOR_REQUIRED",
        "An active local workspace owner or operator and signed policy are required."
      );
    assertNativeBrowserAdmission({
      req,
      allowedOrigins: input.origins,
      actor: {
        isAdmin: false,
        userId: payload.userId,
        nativeCsrfToken: nativeCsrfTokenForSession(payload),
      },
    });
    // runLease issues a fresh bearer for each request on this profile. A resumed plan pins its exact bearer.
    if (planRequiresPrincipal(workspace))
      throw new TrialResumeConflict(
        "This Studio profile issues a fresh delegated tool lease per request. Replay requires the original bound lease."
      );
    return payload.userId;
  }
  try {
    const operator = admit();
    const parsed = coordinatedTrialRequest.safeParse(input.body);
    if (
      !parsed.success ||
      req.headers["content-type"]?.split(";")[0]?.toLowerCase().trim() !==
        "application/json"
    ) {
      send(400, { error: "Invalid coordinated trial request." });
      return;
    }
    const binding = coordinatorBinding(workspace, operator);
    const assertCurrent = () => {
      if (
        admit() !== operator ||
        coordinatorBinding(workspace, operator) !== binding
      )
        throw new NativeAdmissionError(
          403,
          "TRIAL_AUTHORITY_CHANGED",
          "Trial authority changed."
        );
    };
    const { executeTrials, agentId, mode } = parsed.data;
    const result = await withTrialDispatchAuthority(assertCurrent, () =>
      experimentRunCliAsync(
        {
          workspace,
          agentId,
          experimentId: input.experimentId,
          mode: mode ?? "sandbox",
          executeTrials,
        },
        {
          beforePublish: assertCurrent,
          coordination: { binding, assertCurrent },
        }
      )
    );
    assertCurrent();
    send(200, {
      report: result.report,
      ...(result.nativeBudget ? { nativeBudget: result.nativeBudget } : {}),
    });
  } catch (error) {
    if (error instanceof NativeAdmissionError)
      send(403, { error: error.message });
    else if (error instanceof ControlFileLockError) {
      res.setHeader("Retry-After", "1");
      send(409, {
        error: "Trial coordinator busy. Retry with the same request and key.",
      });
    } else if (error instanceof TrialResumeConflict)
      send(409, { error: error.message });
    else if (error instanceof ExperimentInputError)
      send(400, {
        error:
          "The experiment or requested trial settings could not be admitted.",
      });
    else
      send(503, {
        error:
          "The requested trial could not be verified or completed. Reconcile its signed receipts before retrying.",
      });
  }
}
