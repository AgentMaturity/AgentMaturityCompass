import { A4BlobError, getPrivate } from "./a4Blobs.js";
import type { A4Route } from "./a4Router.js";

/** The verified snapshot lists side rows in transition order, including simultaneous notes.
 * The caller checks visibility before opening any private text. Never skip an unreadable decision. */
export function projectComments(route: A4Route, projectId: string, cards?: readonly string[]) {
  const snapshot = route.store.snapshot(projectId);
  const rows = snapshot.rows.a4_comments.filter((row) => !cards || cards.includes(String(row.card_id)));
  // `via` lives in the signed COMMENT body; a comment recorded before it existed answers null (not recorded).
  const via = new Map(snapshot.links.filter((link) => link.kind === "COMMENT").map((link) => [link.body.commentId, link.body.via ?? null]));
  return rows.map((row) => {
    let body: string | null = null;
    let reasonCode: string | null = null;
    try {
      body = getPrivate(route.workspace, projectId, String(row.blob_ref), String(row.body_sha256)).toString("utf8");
    } catch (error) {
      reasonCode = error instanceof A4BlobError ? error.code : "BLOB_UNREADABLE";
    }
    return { commentId: row.comment_id, cardId: row.card_id, revisionNo: row.revision_no, stage: row.stage, authorKey: row.author_key,
      inReplyTo: row.in_reply_to, via: via.get(row.comment_id) ?? null, body, reasonCode, ts: row.ts };
  });
}
