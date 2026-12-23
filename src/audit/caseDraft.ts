import { mkdirSync, realpathSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { captureOrgFiles, orgPairBytes, assertOrgPairsCurrent } from "../org/preparedOrgPairs.js";
import { confirmationSchema, selectionSchema, type Confirmation } from "./caseSchema.js";
import { binderJsonSchema } from "./binderSchema.js";

export class CaseChanged extends Error {
  readonly code = "BINDER_CHANGED";
  constructor() {
    super("It changed while you were reading. Open it again.");
  }
}
const draftSchema = z.strictObject({
  reviewId: confirmationSchema.shape.reviewId,
  expiresTs: z.number().int(),
  selection: selectionSchema,
  outFile: z.string(),
  binder: binderJsonSchema,
  files: z.array(
    z.strictObject({
      path: z.string(),
      bytes: z.number().int(),
      sha256: z.string(),
      contentBase64: z.string()
    })
  )
});
export type CaseDraft = z.infer<typeof draftSchema>;

export function digestOf(workspace: string, draft: CaseDraft): string {
  const { binder, files, outFile, selection, reviewId, expiresTs } = draft;
  return sha256Hex(
    canonicalize({
      workspaceId: workspaceIdFromDirectory(workspace),
      binder,
      files: files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })),
      outFile,
      externalShare: selection.externalShare,
      selection,
      reviewId,
      expiresTs
    })
  );
}

export function draftFolder(workspace: string, id: string, create = false): string {
  let root = realpathSync(workspace);
  for (const part of [".amc", "audit", "reviews", confirmationSchema.shape.reviewId.parse(id)]) {
    root = join(root, part);
    if (create && (!existsSync(root) || part === id)) mkdirSync(root, { mode: 0o700 });
    if (realpathSync(root) !== root) throw new CaseChanged();
  }
  return root;
}

export function readDraft(
  workspace: string,
  confirmation: Confirmation,
  approved = false
): { draft: CaseDraft; check(): void; claim(): void } {
  try {
    const root = draftFolder(workspace, confirmation.reviewId);
    const file = join(root, "draft.json");
    const snapshot = captureOrgFiles([file], workspace);
    const draft = draftSchema.parse(parseCanonicalJson(orgPairBytes(snapshot, file)!));
    if (
      !draft.binder.caseFile ||
      draft.reviewId !== confirmation.reviewId ||
      digestOf(workspace, draft) !== confirmation.digest ||
      draft.selection.externalShare !== confirmation.externalShare
    )
      throw new CaseChanged();
    for (const f of draft.files) {
      const bytes = Buffer.from(f.contentBase64, "base64");
      if (bytes.length !== f.bytes || sha256Hex(bytes) !== f.sha256) throw new CaseChanged();
    }
    const check = () => {
      if (!approved && Date.now() >= draft.expiresTs) throw new CaseChanged();
      try {
        assertOrgPairsCurrent(snapshot);
      } catch {
        throw new CaseChanged();
      }
    };
    check();
    return {
      draft,
      check,
      claim() {
        try {
          check();
          writeFileSync(join(root, "used"), confirmation.digest, { flag: "wx", mode: 0o600 });
        } catch {
          throw new CaseChanged();
        }
      }
    };
  } catch {
    throw new CaseChanged();
  }
}
