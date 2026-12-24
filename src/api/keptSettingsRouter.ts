/** The settings that count for everybody in this workspace (docs/SETTINGS.md): every signed-in person reads them, and only an owner changes them. */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { changeKept, keptView } from "../settings/keptSettings.js";
import { SettingsError } from "../settings/settingsStore.js";
import { settingIdShape, storedValue } from "../settings/settingTypes.js";
import { apiError, apiRequestError, apiSuccess, bodyWithoutQuery } from "./apiHelpers.js";
import { signedInOwner } from "./rulesRouter.js";

export const KEPT_SETTINGS_PATH = "/api/v1/policy/settings";
const change = z.strictObject({
  values: z.record(settingIdShape, storedValue.nullable()).refine(values => Object.keys(values).length > 0),
  seen: z.string().regex(/^[a-f0-9]{64}$/),
  confirmed: z.literal(true).optional()
});

export async function handleKeptSettingsRoute(method: string, req: IncomingMessage, res: ServerResponse, workspace: string,
  revalidateAuthority?: () => boolean, browserOwnerId?: string): Promise<boolean> {
  if (method !== "GET" && method !== "POST") return false;
  res.setHeader("cache-control", "no-store");
  if (method === "GET") { apiSuccess(res, keptView(workspace)); return true; }
  const owner = signedInOwner(res, revalidateAuthority, browserOwnerId);
  if (owner === null) return true;
  try {
    await changeKept({ workspace, ...owner, ...await bodyWithoutQuery(req, change) });
    apiSuccess(res, keptView(workspace));
  } catch (error) {
    if (res.headersSent) return true; // the check of the sign-in has answered
    if (error instanceof SettingsError) apiError(res, error.statusCode, error.message, error.code, error.cause);
    else apiRequestError(res, error, "AMC could not change this. Open the page again to see what counts now.", 409);
  }
  return true;
}
