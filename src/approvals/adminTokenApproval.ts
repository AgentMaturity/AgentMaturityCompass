/**
 * The Studio admin token is one shared secret in a file on the Studio machine, not a person. An approval is a named
 * person's decision and dual control needs two people, so the token never records an approving decision. It may still
 * deny, because a denial can only stop an action.
 */
export const ADMIN_TOKEN_APPROVAL_REFUSED = "The admin token cannot approve, because an approval must be a named person's decision. "
  + "Sign in as a user with the needed role. If this workspace has no user yet, create the owner account in a terminal with "
  + "amc user init --username <you>. The admin token can still deny. Nothing was recorded.";

/** A signed review, attestation or kill switch release names the person who stands behind it, so the token cannot make one. */
export const ADMIN_TOKEN_STATEMENT_REFUSED = "The admin token cannot sign a review, an attestation or a release, because it must name the person who "
  + "makes it. Sign in as a user with the needed role. If this workspace has no user yet, create the owner account in a terminal with "
  + "amc user init --username <you>. Nothing was recorded.";

/** The one `code` every admin-token refusal answers with, so a client can tell it apart without matching text. */
export const ADMIN_TOKEN_REFUSED_CODE = "ADMIN_TOKEN_REFUSED";

/** Thrown where a route has no refusal of its own; Studio answers it 403 (studioInputErrors.ts). */
export class AdminTokenApprovalRefusedError extends Error {
  readonly code = ADMIN_TOKEN_REFUSED_CODE;
  constructor(message = ADMIN_TOKEN_APPROVAL_REFUSED) {
    super(message);
    this.name = "AdminTokenApprovalRefusedError";
  }
}
