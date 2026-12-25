import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { directChatPerson } from "../studio/chatDraft.js";
import { confirmFolderKey, folderKey, KEY_NOTHING } from "../studio/folderKey.js";
import { NOT_STARTED, startFolder } from "../studio/folderStart.js";
import { endFolderTrust, folderCard, folderList, NOTHING, trustThisFolder } from "../studio/folderTrust.js";
import { StepRefusal } from "../studio/localOwner.js";
import { apiSuccess } from "./apiHelpers.js";
import { answerRefusal, ownerInput, ownerOf, type OwnerRouteContext } from "./ownerRoute.js";

/**
 * The folders that this computer trusts (docs/WORKSPACE_TRUST.md). Everybody who may chat at this computer reads what the
 * open folder brings along. The list, the yes and its end are for an owner, with the password.
 */
const password = z.string().min(1).max(1_024);
const trust = z.strictObject({ digest: z.string().regex(/^[a-f0-9]{64}$/), password });
const key = z.strictObject({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/), password });
const end = z.strictObject({ id: z.string().regex(/^[a-f0-9]{16}$/), password });

export async function handleFoldersRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  res.setHeader("cache-control", "no-store");
  const { workspace } = context, current = (): boolean => context.revalidateAuthority?.() !== false;
  try {
    if (pathname === "/api/v1/folders/here" && method === "GET") {
      if (!directChatPerson(req, context.nativeTasks)) throw new StepRefusal(403, "FOLDER_PRIVATE", "Open AMC on the computer where it runs.");
      apiSuccess(res, folderCard(workspace));
      return true;
    }
    if (pathname === "/api/v1/folders" && method === "GET") {
      ownerOf(context);
      apiSuccess(res, await folderList(workspace));
      return true;
    }
    if (pathname === "/api/v1/folders/trust" && method === "POST") {
      const owner = ownerOf(context), input = await ownerInput(req, context, trust, NOTHING);
      try {
        const card = await trustThisFolder(workspace, input, owner, current);
        if (card !== null) apiSuccess(res, card);
      } finally { input.password = ""; }
      return true;
    }
    if (pathname === "/api/v1/folders/end" && method === "POST") {
      const owner = ownerOf(context), input = await ownerInput(req, context, end, NOTHING);
      try {
        const list = await endFolderTrust(workspace, input, owner, current);
        if (list !== null) apiSuccess(res, list);
      } finally { input.password = ""; }
      return true;
    }
    // At this computer only: it starts a program here, in a folder that the person of this computer trusts.
    if (pathname === "/api/v1/folders/start" && method === "POST") {
      const owner = ownerOf(context);
      if (!directChatPerson(req, context.nativeTasks)) throw new StepRefusal(403, "FOLDER_PRIVATE", `Open AMC on the computer where it runs. ${NOT_STARTED}`);
      const input = await ownerInput(req, context, end, NOT_STARTED);
      try {
        const list = await startFolder(workspace, input, owner, current);
        if (list !== null) apiSuccess(res, list);
      } finally { input.password = ""; }
      return true;
    }
    // The key that signs the records here. The word about it counts for this computer, so it is given at this computer.
    const ownerHere = (): ReturnType<typeof ownerOf> => {
      const owner = ownerOf(context);
      if (!directChatPerson(req, context.nativeTasks)) throw new StepRefusal(403, "FOLDER_PRIVATE", `Open AMC on the computer where it runs. ${KEY_NOTHING}`);
      return owner;
    };
    if (pathname === "/api/v1/folders/key" && method === "GET") {
      ownerHere();
      apiSuccess(res, folderKey(workspace));
      return true;
    }
    if (pathname === "/api/v1/folders/key" && method === "POST") {
      const owner = ownerHere();
      const input = await ownerInput(req, context, key, KEY_NOTHING);
      try {
        const confirmed = await confirmFolderKey(workspace, input, owner, current);
        if (confirmed !== null) apiSuccess(res, confirmed);
      } finally { input.password = ""; }
      return true;
    }
    return false;
  } catch (error) {
    answerRefusal(res, error);
    return true;
  }
}
