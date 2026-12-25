import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { dispatchIntegrationTestWithAuthority } from "../integrations/integrationDispatcher.js";
import { integrationsStatusCli } from "../integrations/integrationsCli.js";
import { loadVerifiedIntegrationsConfig } from "../integrations/integrationStore.js";
import { getMode } from "../mode/mode.js";
import { isDirectPerson } from "./directPerson.js";
import { assertNativeBrowserAdmission } from "./nativeAdmission.js";
import type { AuthContext } from "./toolhubIntentAuthority.js";

export async function sendChannelStatus(workspace: string, res: ServerResponse,
  json: (res: ServerResponse, status: number, body: unknown) => void): Promise<void> {
  const { codingHookProviders } = await import("../watch/codingHookProviders.js");
  const { noticeWarning } = await import("../integrations/connectionNotices.js");
  let status: ReturnType<typeof integrationsStatusCli>;
  try { status = integrationsStatusCli(workspace); }
  catch {
    json(res, 503, { code: "DELIVERY_STATUS_UNAVAILABLE",
      error: "AMC could not check message delivery. Open Approvals and check the agents. Ask an owner to check the channel settings and queue." });
    return;
  }
  json(res, 200, { codingHookProviders, signature: status.signature, status, noticeWarning: noticeWarning(workspace),
    placesOpen: false, placesReason: "AMC cannot ask first for this place yet." });
}

export async function sendChannelTest(input: {
  req: IncomingMessage; res: ServerResponse; workspace: string; read: () => Promise<string>;
  current: () => AuthContext | null; authority: () => void;
  json: (res: ServerResponse, status: number, body: unknown) => void;
}): Promise<void> {
  const { req, res, workspace, json } = input;
  const check = () => {
    const actor = input.current();
    if (!actor) {
      json(res, 401, { error: "Sign in again." });
      throw new Error("signed out");
    }
    try {
      if (actor.isAdmin || actor.thisComputer || actor.roles.has("AGENT") || actor.userId === "local-demo" ||
          getMode(workspace) !== "owner" || !isDirectPerson(req, { authSource: actor.sessionAuthSource ?? "", roles: [...actor.roles] }, "OWNER"))
        throw new Error("owner required");
      assertNativeBrowserAdmission({ req, actor, allowedOrigins: ["http://" + req.headers.host] });
    } catch {
      json(res, 403, { code: "A4_LOCAL_OWNER_ONLY", error: "Sign in as the owner on this computer and open AMC again." });
      throw new Error("owner required");
    }
    input.authority();
  };
  try {
    check();
    const body = await input.read();
    check();
    const parsed = z.strictObject({ channelId: z.string().min(1) }).safeParse(JSON.parse(body || "null") as unknown);
    if (!parsed.success) return json(res, 400, { error: "Choose a channel." });
    const { channelId } = parsed.data;
    const matches = loadVerifiedIntegrationsConfig(workspace).integrations.channels.filter(row => row.id === channelId);
    if (!matches.length) return json(res, 404, { error: "This channel is not in the settings." });
    if (matches.length !== 1 || !matches[0]!.enabled) return json(res, 409, { error: "Choose a single enabled channel." });
    const out = await dispatchIntegrationTestWithAuthority({ workspace, channelId }, check);
    check();
    json(res, 200, out);
  } catch (error) {
    if (!res.headersSent) {
      if (error instanceof SyntaxError) json(res, 400, { error: "Choose a channel." });
      else json(res, 409, { error: "Check the channel and its settings before trying again." });
    }
  }
}
