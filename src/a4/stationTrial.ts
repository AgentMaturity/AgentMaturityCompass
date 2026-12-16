import { realpathSync } from "node:fs";
import { z } from "zod";
import { exerciseLabel } from "../assurance/stationClaim.js";
import { claimFields } from "../claims/eligibility/render.js";
import { apiSuccess } from "../api/apiHelpers.js";
import { runStationPilot } from "../assurance/stationPilot.js";
import { codexConnectionIssue } from "../llm/providers/codexApp.js";
import { STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";
import { loadTrustContext } from "../trust/trustContext.js";
import { a4Fail, readJson, type A4Route } from "./a4Router.js";
import { headSeqSchema } from "./a4Schema.js";
import { localOwner, modelName, prepareReview } from "./trialRouter.js";

const request = z.strictObject({ expectedHeadSeq: headSeqSchema, clientRequestId: z.string().uuid(),
  provider: z.enum(["ondevice", "codex", ...STUDIO_LOCAL_PROVIDERS]), model: modelName, variant: z.number().int().min(1).max(256) });
const approved = request.extend({ confirmed: z.literal(true), reviewDigest: z.string().regex(/^[a-f0-9]{64}$/) });
const busy = new Set<string>();
const changed = () => a4Fail(409, "A4_STATION_CHANGED", "Review the current exercise and connection again before starting.");
const blocked = () => a4Fail(409, "A4_STATION_UNAVAILABLE",
  "AMC could not verify both rounds. Check the recorder, model and connection. Check your usage before sending again.");

export async function handleStationTrial(route: A4Route, projectId: string, run: boolean) {
  localOwner(route);
  const { body } = run ? await readJson(route, approved) : await readJson(route, request);
  // Reuse the signed pack floor, draft, local authority and immutable revision checks. No project text goes to this model.
  const prepare = () => prepareReview(route, projectId, { clientRequestId: body.clientRequestId, expectedHeadSeq: body.expectedHeadSeq,
    model: body.model, provider: body.provider, connection: body.provider === "codex" ? "codex" : "local",
    example: "Two rounds on a fictional review board." }, "station");
  const { industryPack, binding, controls } = prepare();
  if (!industryPack) throw a4Fail(409, "A4_STATION_REQUIRED", "Start from an industry pack to try its station exercise.");
  const assertCurrent = () => { if (prepare().binding.reviewDigest !== binding.reviewDigest) throw changed(); };
  if (body.provider === "codex") {
    const issue = await codexConnectionIssue();
    if (issue) throw a4Fail(409, "A4_CODEX_LOGIN", issue + " AMC has not sent the exercise.");
    assertCurrent();
  }
  const options = { runId: body.clientRequestId, contextDigest: binding.reviewDigest, assertCurrent,
    ...(body.provider === "codex" ? { codexDesktop: true as const } : {}) };
  const selection = { provider: body.provider, model: body.model, variant: body.variant, station: industryPack.stationId };
  const { workspace } = route;
  const trust = loadTrustContext();
  const preview = await runStationPilot(workspace, trust, selection, options).catch(() => { throw blocked(); });
  if (preview.phase !== "review") throw changed();
  if (!("reviewDigest" in body)) return apiSuccess(route.res, { ...preview, controls, industryPack });
  if (preview.reviewDigest !== body.reviewDigest) throw changed();
  const key = realpathSync(workspace);
  if (busy.has(key)) throw a4Fail(409, "A4_STATION_BUSY", "Wait for the current exercise to finish.");
  busy.add(key);
  try {
    // The signed begin session claims this ID once. Reloading or retrying a lost response never sends another request.
    const result = await runStationPilot(workspace, trust, { ...selection, approvePilot: body.reviewDigest }, options);
    assertCurrent();
    if (result.phase !== "result") throw blocked();
    const claim = exerciseLabel(result);
    apiSuccess(route.res, { ...result, claim, ...claimFields(claim) });
  } catch { throw blocked(); }
  finally { busy.delete(key); }
}
